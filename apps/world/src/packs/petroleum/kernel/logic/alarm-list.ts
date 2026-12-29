// A platform's alarms at F2: the records of op01-alarms (all slices) that the equipment in F2 can raise, on the engine F1
// runs (alarms.ts: AS-1 phases, AS-2 acknowledgement, AS-3 return). Five kinds, all read from what the operator's side
// reads: a high or low warning and a trip's alarm on their transmitter's indication, a shutdown level's alarm (FO-6) on
// its LB, with the level's first-out causes, and an alarm on a status: a cause of the cause and effect matrix that acts, the
// first gas detector, a failed one; and a valve's conflicts (valve-conflict.ts). A trip's record states no `hysteresis_si`, so none is applied (AP-8: absent,
// not zero): it returns where the value comes back past the limit. A warning whose record is `suppressed` while a level
// or a low-low trip status stands is taken off the list for that time (TR-4, TR-5). Not built: `grouped` and `expected`
// (they change how an alarm is shown, not when it comes in), shelving, out of service, and the alarms on the state of the
// ICSS itself but the pairs of trip readings (inhibits, a pair's 72 h, both its levels beyond the range).
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { one } from '../../blocks/reader.ts'
import { silviaOnOffTags } from '../equipment/on-off-valve.ts'
import { bindingOf, type Indication, type TagBinding, type VariableId } from '../measurement/measurement.ts'
import { tripBindable, tripBindingOf } from '../measurement/injection.ts'
import { referenceValue } from '../network/subsystem-f2-silvia-held.ts'
import type { AlarmTruth } from '../network/subsystem.ts'
import { quantityOf, volumeOf } from '../network/variables.ts'
import { unsupported } from '../unsupported.ts'
import { acknowledgeAlarm, maAlarm, stepAlarm, transitionOf, type AcknowledgeRefusalId, type AlarmPhase, type AlarmRecord, type AlarmTransition, type StatefulAlarmPoint } from './alarms.ts'
import { ceRowOf, conditionMet, rowInService, type TripCondition } from './ce.ts'
import type { GivenSignals } from './given-signals.ts'
import { liveAlarmsAtPin } from './inputs.ts'
import type { LatchRecord, PlatformTemplate } from './levels.ts'
import { expand } from './safety-node.ts'
import { tripPairOf, tripPairs } from './trip-pairs.ts'
import type { ValveConflict } from './valve-conflict.ts'

/** What an alarm list reads at a scan: the platform's indications and its shutdown levels. */
export interface AlarmReads {
  readonly indication: (tag: string) => Indication
  readonly latch: (lbTag: string) => LatchRecord | undefined
  /** Whether a cause of the matrix is acting; absent, none is. */
  readonly cause?: ((causeId: string) => boolean) | undefined
  readonly given?: GivenSignals | undefined
  /** The conflicts of an on/off valve that stand, not yet reset. */
  readonly conflict?: ((tag: string) => ReadonlyArray<ValveConflict>) | undefined
}
/** A value the logic compares a variable with, in the variable's unit. */
export interface LogicLimit { readonly variableId: VariableId; readonly limit: number }
export type SavedAlarms = ReadonlyArray<{ readonly alarmId: string; readonly phase: AlarmPhase; readonly since_s?: number | undefined; readonly value?: number | undefined; readonly past_s?: number | undefined; readonly firstOut?: ReadonlyArray<string> | undefined }>
export interface AlarmList {
  /** The transmitters the list reads (the platform binds them on its one measurement). */
  readonly bindings: ReadonlyArray<TagBinding>
  /** One scan at `t_s`, after the platform's logic. `causes`: the command applied at this scan per variable (LB-13). */
  readonly scan: (t_s: number, reads: AlarmReads, causes: ReadonlyMap<string, string>) => ReadonlyArray<AlarmTransition>
  /** TRIAL (the integrator's `trialLongStep`): every value at which an entry comes in or returns. */
  readonly limits: () => ReadonlyArray<LogicLimit>
  /** Why an alarm can't be acknowledged now; undefined where it can. */
  readonly refusal: (alarmId: string) => { readonly reasonId: AcknowledgeRefusalId; readonly message: string } | undefined
  readonly acknowledge: (alarmId: string, t_s: number, commandId?: string) => AlarmTransition | undefined
  readonly truth: () => ReadonlyArray<AlarmTruth>
  readonly saveState: () => SavedAlarms
  /** An alarm the saved state doesn't name stays as it is (a state saved before the list had it). */
  readonly loadState: (saved: SavedAlarms) => void
}

/** The vessels, lines, coolers and pumps whose values the platform computes; an alarm on any other isn't in its list. */
const volumes: Readonly<Record<PlatformTemplate, ReadonlyArray<string>>> = {
  silvia: ['OP01.S.20VA005', 'OP01.S.20VA002'],
  'carl-gustaf': ['OP01.CG.production-manifold', 'OP01.C.rf1-multiphase-pipeline'], // the line's transmitter is Carl-Gustaf's 13PT0011
}
/** The transmitter in the pumps' common discharge: the flow of the pump that runs, whichever it is. */
// spec: control/master-alarm-database.md#selected-values
export const pumpFlowTag = one(op01LoopsSeparation.get('loops') as ReadonlyArray<{ readonly loopTag: string; readonly controlledVariableTag: string }>, l => l.loopTag === '20FIC4001', 'the loop on the pumps\' least flow').controlledVariableTag
/** With the separation as joined parts (network/silvia/separation.ts), those it computes besides. */
const separationVolumes = ['20VA001', '20VA003', '20VA004', pumpFlowTag]
const warnings: ReadonlySet<string> = new Set(['LAH', 'LAL', 'PAH', 'PAL', 'FAL', 'TAL'])
const trips: ReadonlySet<string> = new Set(['PAHH', 'PALL', 'LAHH', 'LALL'])
const levelLb = /\.LB\.(PSD|ESD|APS)$/
const onPlatform = (template: PlatformTemplate, tag: string) => (template === 'carl-gustaf') === tag.startsWith('OP01.CG.')

/** The F2 variable an alarm's limit is on; undefined where its limit is of another kind or volume. 20VA002's pressure
 * stack carries the vessel's S1 id, its F2 volume the instance id. */
const variableOf = (tag: string, limit: string): VariableId | undefined => {
  // A cooler's outlet temperature, or the pumps' flow: `<block>#<items>[tag=<item>].<key>`, the quantity by the key's unit.
  const [, item, unit] = /#\w+\[tag=([^\]]+)\]\.\w+?_(K|m3_per_s)$/.exec(limit) ?? []
  if (item !== undefined) return unit === 'K' ? `temperature.${item}` : `volumeFlow.${pumpFlowTag}`
  try {
    const { variableId } = tripBindable(limit, true) ? tripBindingOf(tag, limit, true) : bindingOf(tag, limit, true)
    return variableId === `pressure.${op01SMpSeparator.get('vesselTag')}` ? `pressure.OP01.S.${op01SMpSeparator.get('vesselTag')}` : variableId
  } catch { return undefined }
}

/** `bindings`, `tripLimit`: for a pair of trip readings, what they read and the limit of their trip. */
interface Status { readonly tag: string; readonly on: (reads: AlarmReads) => boolean; readonly delay_s?: number; readonly bindings?: ReadonlyArray<TagBinding>; readonly tripLimit?: string }
/** A pair of trip readings (op01-ce-s6b#votedPairs): one out (`oneOut`), or both with a signal and too far apart for the page's
 * time (`apart`). A level reading beyond its range comes in as apart, for the page lets it wait for the other in the same way. */
const pairStatusOf = (tag = ''): Status | undefined => {
  const [, pairId, bit] = /\.VP\.(.+)\.(oneOut|apart)$/.exec(tag) ?? [], pair = tripPairs().find(p => p.pairId === pairId)
  const causeId = pair?.causeRefs.map(ref => /^op01-ce(?:-s2)?#causes\[causeId=(.+)\]$/.exec(ref)?.[1]).find(id => id !== undefined)
  const tripLimit = causeId === undefined ? undefined : ceRowOf(causeId).limit, variableId = tripLimit === undefined || !tripBindable(tripLimit, true) ? undefined : variableOf(pair!.firstTag, tripLimit)
  if (pair === undefined || tripLimit === undefined || variableId === undefined) return undefined
  const both = [pair.firstTag, pair.secondTag], out = (reads: AlarmReads) => both.map(reads.indication).filter(at => at.quality === 'unavailable' || (at.quality !== undefined && variableId.startsWith('pressure.'))).length > 0
  const apart = (reads: AlarmReads) => { const [a, b] = both.map(reads.indication); return !out(reads) && Math.abs(a!.value - b!.value) > pair.deviationLimit_si }
  return { tag, bindings: both.map(at => ({ tag: at, variableId })), tripLimit, ...(bit === 'oneOut' ? { on: out } : { on: apart, delay_s: pair.deviationDelay_s }) }
}
/** The other reading of the trip whose alarm this is: the alarm comes on either. */
const otherTagOf = ({ tag, condition = '', candidateFrom }: AlarmRecord): string | undefined => {
  const pair = trips.has(condition) ? tripPairOf(/causeId=([^\]]+)\]/.exec(String(candidateFrom))?.[1] ?? '') : undefined
  return pair === undefined ? undefined : pair.firstTag === tag ? pair.secondTag : pair.firstTag
}
const conflictConditions = { travel: 'faultTravelConflict', feedback: 'faultFeedbackConflict' } as const
/** Every on/off valve with a stroke, by its tag. */
const onOffTags = new Set([...silviaOnOffTags(), ...op01CgTreesChokes.get('valves').flatMap(v => expand(`OP01.CG.${v.tag}`))])
/** The conflict a record tells of, on a valve that the platforms have; it may tell of the valve's other faults too, which aren't built. */
const conflictOf = ({ tag, condition = '', conditions = [] }: AlarmRecord): ValveConflict | undefined =>
  (tag === undefined || !onOffTags.has(tag) ? undefined : (['travel', 'feedback'] as const).find(kind => [condition, ...conditions].includes(conflictConditions[kind])))
/** A record per well for a tag `…-P{nn}` of a conflict. */
const perWell = (record: AlarmRecord): ReadonlyArray<AlarmRecord> => {
  const tags = record.tag === undefined ? [] : expand(record.tag)
  if (tags.length < 2 || conflictOf({ ...record, tag: tags[0] }) === undefined) return [record]
  return tags.map((tag, k) => ({ ...record, tag, alarmId: expand(record.alarmId)[k]! }))
}
/** What an alarm on a status reads: the first detector (`.A`) or a failed one (`.W`) of a fire and gas group, or a cause that
 * acts; undefined where the platform's nodes don't run the cause. A failed detector is not told of once the vote stands. */
const statusOf = (record: AlarmRecord): Status | undefined => {
  const { alarmId, tag, condition, candidateFrom } = record, kind = conflictOf(record), pair = pairStatusOf(tag)
  if (pair !== undefined) return pair
  if (kind !== undefined) return { tag: `${tag}.${conflictConditions[kind]}`, on: ({ conflict }) => conflict?.(tag!).includes(kind) === true }
  if (!statuses.has(condition ?? '')) return undefined
  const [, group, bit] = /\.FG\.(.+)\.([AW])$/.exec(tag ?? '') ?? [], confirmed = `fg-${group}-confirmed`
  if (group !== undefined) return !rowInService(confirmed) ? undefined : { tag: tag!, on: bit === 'A' ? ({ given }) => given !== undefined && given.votes(group, 'alarm') > 0 : ({ given, cause }) => given !== undefined && given.failed(group) > 0 && cause?.(confirmed) !== true }
  const causeId = [candidateFrom ?? []].flat().map(from => /^op01-ce(?:-s2|-s5)?#causes\[causeId=([^\]]+)\]$/.exec(from)?.[1]).find(id => id !== undefined && rowInService(id))
  return causeId === undefined ? undefined : { tag: tag ?? alarmId, on: reads => reads.cause?.(causeId) === true }
}
const statuses: ReadonlySet<string> = new Set(['status-true', 'equipment-fault', 'cause'])

/** The alarm records of a platform's F2 equipment. A trip's alarm counts only where the safety nodes can run its cause
 * (its row in op01-ce or op01-ce-s2, its limit bound), so that no alarm tells of an action that no node takes: 20VA002's
 * PAHH is left out while its row is not evaluated (`MP p held (W2-23)`). `separation`: with the separation as parts. */
// spec: control/master-alarm-database.md#selected-values
export const f2AlarmRecords = (template: PlatformTemplate, separation = false): ReadonlyArray<AlarmRecord> => liveAlarmsAtPin().flatMap(perWell).filter(record => {
  const { tag, condition = '', limit, candidateFrom = '' } = record
  const status = statuses.has(condition) || conflictOf(record) !== undefined ? statusOf(record) : undefined
  const computed = (variableId: VariableId) => [...volumes[template], ...(separation && template === 'silvia' ? separationVolumes : [])].includes(volumeOf(variableId))
  if (statuses.has(condition) || status !== undefined) return onPlatform(template, record.alarmId) && status !== undefined && (status.tripLimit === undefined || ((separation || !status.tripLimit.startsWith('op01-design-basis#')) && computed(status.bindings![0]!.variableId)))
  if (tag === undefined || !onPlatform(template, tag)) return false
  if (condition === 'shutdown') return levelLb.test(tag)
  if (limit === undefined || !(warnings.has(condition) || trips.has(condition) && (separation || !limit.startsWith('op01-design-basis#')) && /^op01-ce(-s2)?#causes\[/.test(String(candidateFrom)) && tripBindable(limit, separation))) return false
  const variableId = variableOf(tag, limit)
  return variableId !== undefined && computed(variableId)
})
/** Every alarm id a connected field at F2 can carry, Carl-Gustaf's first. */
// spec: control/master-alarm-database.md#selected-values
export const f2AlarmIds = (separation = false): ReadonlyArray<string> => (['carl-gustaf', 'silvia'] as const).flatMap(template => f2AlarmRecords(template, separation).map(record => record.alarmId))
/** A platform's records among the chosen `alarmIds`; an id that no F2 platform can raise is refused. */
// spec: control/master-alarm-database.md#selected-values
export const f2AlarmsOf = (alarmIds: ReadonlyArray<string>, template: PlatformTemplate, separation = false): ReadonlyArray<AlarmRecord> => {
  const strange = alarmIds.filter(id => !f2AlarmIds(separation).includes(id))
  if (strange.length > 0) return unsupported('a later case', `alarms ${strange.join(', ')} at F2 (not on equipment in F2, or not evaluated there)`)
  return f2AlarmRecords(template, separation).filter(record => alarmIds.includes(record.alarmId))
}

const pointOf = (record: AlarmRecord): StatefulAlarmPoint => {
  const { alarmId, tag, condition, limit } = record
  const told = statusOf(record), status = told?.tag ?? (condition === 'shutdown' ? tag : undefined)
  if (status !== undefined) return { alarmId, tag: status, variableId: `status.${status}`, direction: 'high', limit: 1, hysteresis: 0, delay_s: told?.delay_s, phase: 'normal', since_s: undefined }
  const resolve = (ref: string) => ({ value: referenceValue(ref), variableId: variableOf(tag!, ref)! })
  if (warnings.has(condition!)) return maAlarm(record, resolve)
  const at = resolve(limit!)
  return { alarmId, tag: tag!, variableId: at.variableId, direction: condition!.endsWith('HH') ? 'high' : 'low', limit: at.value, hysteresis: 0, phase: 'normal', since_s: undefined }
}

/** When a trigger of a designed suppression holds: a level's C&E row while its LB is latched, or a transmitter's low-low
 * status (`<tag>.BBLL`) while its indication is past the trip limit. */
const triggerOf = (reference: string): { readonly bindings: ReadonlyArray<TagBinding>; readonly holds: (reads: AlarmReads) => boolean } => {
  const causeId = /#causes\[causeId=([^\]]+)\]$/.exec(reference)?.[1], tag = /#signals\[tagId=(.+)\.BBLL\]$/.exec(reference)?.[1]
  if (causeId !== undefined && ceRowOf(causeId).initiatorType === 'shutdown-level') { const lb = ceRowOf(causeId).initiatorTag; return { bindings: [], holds: reads => reads.latch(lb)?.latched === true } }
  const trip = liveAlarmsAtPin().find(record => record.tag === tag && tag !== undefined && record.condition?.endsWith('LL') === true)
  if (trip === undefined) return unsupported('a later case', `the suppression trigger ${reference}`)
  const limit = referenceValue(trip.limit!)
  return { bindings: [{ tag: tag!, variableId: variableOf(tag!, trip.limit!)! }], holds: reads => conditionMet(trip.condition as TripCondition, reads.indication(tag!).value, limit) }
}

/** The list of a platform's `records` (`f2AlarmRecords`, or a choice of them). */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const createAlarmList = (records: ReadonlyArray<AlarmRecord>): AlarmList => {
  const entries = records.map(record => {
    const { expectedAfter: after } = record, triggers = after?.treatment === 'suppressed' ? [after.trigger].flat().map(triggerOf) : []
    return { point: pointOf(record), other: otherTagOf(record), level: record.condition === 'shutdown', status: statusOf(record), priority: record.priority ?? unsupported('a contract change', `alarm ${record.alarmId} without a priority`), triggers, firstOut: undefined as ReadonlyArray<string> | undefined }
  })
  const find = (alarmId: string) => entries.find(e => e.point.alarmId === alarmId)
  /** Of a trip's two readings the one with a signal that is nearest to tripping. */
  const ofPair = ({ point: { tag, direction }, other }: typeof entries[number], reads: AlarmReads): Indication => {
    const at = reads.indication(tag), second = other === undefined ? undefined : reads.indication(other)
    return second === undefined || second.quality === 'unavailable' || (at.quality !== 'unavailable' && !(direction === 'high' ? second.value > at.value : second.value < at.value)) ? at : second
  }
  const told = (e: typeof entries[number], transition: AlarmTransition): AlarmTransition => (e.firstOut === undefined ? transition : { ...transition, firstOutCauseIds: e.firstOut })
  return {
    bindings: entries.flatMap(e => [...(e.level || e.status !== undefined ? e.status?.bindings ?? [] : [e.point.tag, ...(e.other === undefined ? [] : [e.other])].map(tag => ({ tag, variableId: e.point.variableId }))), ...e.triggers.flatMap(t => t.bindings)]),
    scan: (t_s, reads, causes) => entries.flatMap(e => {
      const { point } = e, latch = e.level ? reads.latch(point.tag) : undefined
      if (latch?.latched === true) e.firstOut = latch.firstOut
      const at: Indication = e.level || e.status !== undefined ? { tag: point.tag, variableId: point.variableId, value: Number(e.status?.on(reads) ?? latch?.latched === true), sampled_s: t_s } : ofPair(e, reads)
      if (e.triggers.some(t => t.holds(reads))) {
        if (point.phase === 'suppressed' || !(point.phase.startsWith('active') || (point.direction === 'high' ? at.value >= point.limit : at.value <= point.limit))) return []
        Object.assign(point, { phase: 'suppressed', since_s: undefined, past_s: undefined, value: at.value })
        return [transitionOf(point, 'suppressed', t_s)]
      }
      // The treatment has ended: an alarm that still stands comes in on its own (TR-5).
      if (point.phase === 'suppressed') point.phase = 'normal'
      const transition = stepAlarm(point, at), causationId = causes.get(point.variableId)
      if (transition === undefined) return []
      const out = told(e, causationId === undefined ? transition : { ...transition, causationId })
      if (e.level && !transition.active) e.firstOut = undefined
      return [out]
    }),
    limits: () => entries.filter(e => !e.level && e.status === undefined).flatMap(({ point: { variableId, limit, hysteresis, direction } }) => [{ variableId, limit }, ...(hysteresis === 0 ? [] : [{ variableId, limit: direction === 'high' ? limit - hysteresis : limit + hysteresis }])]),
    refusal: alarmId => {
      const phase = find(alarmId)?.point.phase
      if (phase === undefined) return { reasonId: 'unknown-alarm', message: `no alarm ${alarmId} on this platform` }
      return phase.endsWith('Unacknowledged') ? undefined : { reasonId: 'not-unacknowledged', message: `${alarmId} is ${phase}` }
    },
    acknowledge: (alarmId, t_s, commandId) => {
      const e = find(alarmId), done = e === undefined ? undefined : acknowledgeAlarm(e.point, t_s, commandId)
      return done !== undefined && 'alarmId' in done ? told(e!, done) : undefined // the alarm moved on between the command and this scan
    },
    truth: () => entries.map(({ point, priority, firstOut }) => ({ alarmId: point.alarmId, tag: point.tag, variableId: point.variableId, volumeId: volumeOf(point.variableId), unit: quantityOf(point.variableId).unit, direction: point.direction, active: point.phase.startsWith('active'), since_s: point.since_s, limit: point.limit, priority, phase: point.phase, ...(firstOut === undefined ? {} : { firstOutCauseIds: firstOut }) })),
    saveState: () => entries.map(({ point: { alarmId, phase, since_s, value, past_s }, firstOut }) => ({ alarmId, phase, since_s, value, past_s, firstOut })),
    loadState: saved => { for (const s of saved) { const e = find(s.alarmId); if (e !== undefined) { Object.assign(e.point, { phase: s.phase, since_s: s.since_s, value: s.value, past_s: s.past_s }); e.firstOut = s.firstOut } } },
  }
}
