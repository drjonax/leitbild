// Process alarms as persistent current state plus transition events (IC). The skeleton carries the alarms whose
// limit is a pressure-stack key and whose variable is that stack's volume pressure (PAH, PAHH). F1 (plan-RC-03, body
// in code-alarms-f1) adds MA state: AS-1 phases, AS-3 return by `hysteresis_si`, AS-2 acknowledgement; no priority
// (REL plan-rc03), no shelving, suppression or out-of-service (parked).
import type { Indication, VariableId } from '../measurement/measurement.ts'
import { quantityOf } from '../network/variables.ts'

export interface AlarmRecord {
  readonly alarmId: string
  readonly tag?: string | undefined
  readonly condition?: string | undefined
  /** A record of several conditions; `condition` is its first. */
  readonly conditions?: ReadonlyArray<string> | undefined
  readonly limit?: string | undefined
  readonly priority?: string | undefined
  /** AS-3 return band in the limit's unit; an MA record without it is refused at F1. */
  readonly hysteresis_si?: number | undefined
  /** AP-8: how long the value must have stood past the limit before the alarm comes in, in simulated time. */
  readonly onDelay_s?: number | undefined
  /** The element the alarm was made from; a trip's alarm names its C&E cause here. */
  readonly candidateFrom?: string | undefined
  /** How the alarm is treated while a trip or a level it follows from stands (TR rules). */
  readonly expectedAfter?: { readonly trigger: string | ReadonlyArray<string>; readonly treatment: string } | undefined
}

export interface AlarmPoint {
  readonly alarmId: string
  readonly tag: string
  readonly volumeId: string
  /** `pressure.<volumeId>`: the skeleton's alarms watch a stack's volume pressure. */
  readonly variableId: VariableId
  readonly direction: 'high' | 'low'
  readonly limit: number
  readonly priority: string
  active: boolean
  since_s: number | undefined
}

export interface AlarmTransition {
  readonly alarmId: string
  /** The watched variable and its unit (`quantityOf`, HF-14); `value` and `limit` are in that unit. */
  readonly variableId: VariableId
  readonly unit: string
  /** What changed, stated by the function that made the transition (LB-22); consumers infer nothing. */
  readonly change: AlarmChange
  readonly at_s: number
  readonly active: boolean
  readonly value: number
  readonly limit: number
  /** The command applied at this scan that changed the watched variable's loop (LB-13), or the acknowledging command.
   * Same scan only (IC-17): later consequences of a write carry none. */
  readonly causationId?: string | undefined
  /** The phase after the transition; F1 only (the F0 skeleton has no acknowledgement). */
  readonly phase?: AlarmPhase | undefined
  /** A level's alarm: the causes that latched its LB first (FO-6). */
  readonly firstOutCauseIds?: ReadonlyArray<string> | undefined
}

/** AS-1 phases; `clearedAcknowledged` is folded into `normal` (REL plan-rc03). `suppressed`: standing, and removed from
 * annunciation by design while a trigger of its record holds (F2). */
export type AlarmPhase = 'normal' | 'activeUnacknowledged' | 'activeAcknowledged' | 'clearedUnacknowledged' | 'suppressed'
export type AlarmChange = 'annunciated' | 'returned' | 'acknowledged' | 'suppressed'
export type AcknowledgeRefusalId = 'unknown-alarm' | 'not-unacknowledged'

/** An MA alarm at F1: activates at its limit, returns when past it by `hysteresis` (AS-3). */
export interface StatefulAlarmPoint {
  readonly alarmId: string
  readonly tag: string
  readonly variableId: VariableId
  readonly direction: 'high' | 'low'
  readonly limit: number
  readonly hysteresis: number
  readonly delay_s?: number | undefined
  /** The scan from which the value has stood past the limit, while its delay runs. */
  past_s?: number | undefined
  phase: AlarmPhase
  since_s: number | undefined
  /** The indication value at the last scan (an acknowledgement transition reports it). */
  value?: number | undefined
}

const stackLimit = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.([A-Za-z]+_Pa)$/
// Pressure-low conditions (PAL, PALL) are parked to RC-03/RC-05: no pressure-low alarm is in scope.
const directions: Readonly<Record<string, 'high' | 'low'>> = { PAH: 'high', PAHH: 'high' }

/** An alarm record whose limit references a pressure stack, resolved to its number and volume. */
// spec: control/master-alarm-database.md#selected-values
export const pressureAlarm = (record: AlarmRecord, stackValue: (volumeId: string, key: string) => number): AlarmPoint => {
  const ref = stackLimit.exec(record.limit ?? '')
  const direction = directions[record.condition ?? '']
  if (ref === null || direction === undefined || record.tag === undefined || record.priority === undefined) throw new Error(`unsupported: alarm ${record.alarmId} is not a pressure-stack alarm`)
  return { alarmId: record.alarmId, tag: record.tag, volumeId: ref[1]!, variableId: `pressure.${ref[1]!}`, direction, limit: stackValue(ref[1]!, ref[2]!), priority: record.priority, active: false, since_s: undefined }
}

/** Evaluated each scan on the alarm's input; a record states no deadband or delay, so none is applied. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const evaluateAlarm = (point: AlarmPoint, value: number, at_s: number): AlarmTransition | undefined => {
  const active = point.direction === 'high' ? value >= point.limit : value <= point.limit
  if (active === point.active) return undefined
  point.active = active
  point.since_s = active ? at_s : undefined
  return { alarmId: point.alarmId, variableId: point.variableId, unit: quantityOf(point.variableId).unit, change: active ? 'annunciated' : 'returned', at_s, active, value, limit: point.limit }
}

/** RC-52 (REL plan-rc52): a limit-only point on a vessel's level alarm key `<kind>Alarm<High|Low>_m` (level, interface or
 * oil bay of `volumeId`), for `evaluateAlarm` on truth at each scan; no record, priority, acknowledgement or shelving. */
// spec: control/master-alarm-database.md#selected-values
export const levelLimitPoint = (volumeId: string, key: string, limit: number): AlarmPoint => {
  const [, kind, side] = /^(level|interfaceLevel|oilBayLevel)Alarm(High|Low)_m$/.exec(key) ?? []
  if (side === undefined || !Number.isFinite(limit)) throw new Error(`unsupported: ${key} (${limit}) is not a level alarm limit of ${volumeId}`)
  return { alarmId: `${volumeId}#${key}`, tag: key, volumeId, variableId: `${kind}.${volumeId}` as VariableId, direction: side === 'High' ? 'high' : 'low', limit, priority: 'none (limit only, REL plan-rc52)', active: false, since_s: undefined }
}

const maDirections: Readonly<Record<string, 'high' | 'low'>> = { LAH: 'high', LAL: 'low', PAH: 'high', PAL: 'low', FAL: 'low', TAL: 'low' }
const isActive = (phase: AlarmPhase): boolean => phase === 'activeUnacknowledged' || phase === 'activeAcknowledged'

/** An MA record (LAH, LAL, PAH, PAL, FAL, TAL) resolved: its limit through `resolveLimit`, its variable from
 * the same key. Refused: another condition, or no `hysteresis_si`. */
// spec: control/master-alarm-database.md#selected-values
export const maAlarm = (record: AlarmRecord, resolveLimit: (reference: string) => { readonly value: number; readonly variableId: VariableId }): StatefulAlarmPoint => {
  const direction = maDirections[record.condition ?? '']
  if (direction === undefined || record.tag === undefined || record.limit === undefined) throw new Error(`unsupported at F1: alarm ${record.alarmId} (${record.condition ?? 'no condition'}) is not an LAH, LAL, PAH, PAL, FAL or TAL with a tag and a limit`)
  const hysteresis = record.hysteresis_si
  if (hysteresis === undefined || !(hysteresis >= 0)) throw new Error(`unsupported: op01-alarms#alarms[alarmId=${record.alarmId}].hysteresis_si is absent; needed for its AS-3 return`)
  const limit = resolveLimit(record.limit)
  return { alarmId: record.alarmId, tag: record.tag, variableId: limit.variableId, direction, limit: limit.value, hysteresis, delay_s: record.onDelay_s, phase: 'normal', since_s: undefined }
}

/** Whether `delay_s` has gone since `from_s`, both on the scan grid. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const delayOver = (from_s: number, now_s: number, delay_s: number): boolean => now_s - from_s >= delay_s - 1e-6 // xbuild:literal numerical: far below a scan, above the rounding of two instants

/** One scan on the alarm's indication: AS-1 phase change with AS-3 hysteresis; a transition only on a change of active. A
 * delay counts from the scan the value passed the limit, and starts anew when it goes back. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const stepAlarm = (point: StatefulAlarmPoint, indication: Indication): AlarmTransition | undefined => {
  if (indication.variableId !== point.variableId) throw new Error(`unsupported: ${point.alarmId} watches ${point.variableId}, not ${indication.variableId}`)
  const { value, sampled_s: at_s } = indication
  point.value = value
  const high = point.direction === 'high'
  if (!isActive(point.phase)) {
    if (high ? value < point.limit : value > point.limit) { point.past_s = undefined; return undefined }
    point.past_s ??= at_s
    if (!delayOver(point.past_s, at_s, point.delay_s ?? 0)) return undefined
    Object.assign(point, { phase: 'activeUnacknowledged', since_s: at_s, past_s: undefined })
  } else {
    // Past the limit it stands, also with no band (a trip's alarm, whose record states none).
    if (high ? value >= point.limit || value > point.limit - point.hysteresis : value <= point.limit || value < point.limit + point.hysteresis) return undefined
    const acknowledged = point.phase === 'activeAcknowledged'
    Object.assign(point, { phase: acknowledged ? 'normal' : 'clearedUnacknowledged', since_s: undefined })
  }
  const active = isActive(point.phase)
  return transitionOf(point, active ? 'annunciated' : 'returned', at_s)
}
/** What a change of `point` tells, with the value it was last scanned at. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const transitionOf = (point: StatefulAlarmPoint, change: AlarmChange, at_s: number): AlarmTransition =>
  ({ alarmId: point.alarmId, variableId: point.variableId, unit: quantityOf(point.variableId).unit, change, at_s, active: isActive(point.phase), value: point.value!, limit: point.limit, phase: point.phase })

/** AS-2: acknowledges an unacknowledged alarm (`causationId` = the command); refused `not-unacknowledged` otherwise.
 * Where the command may come from (the location in command) is checked by the runtime (D-10, unit 6). */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const acknowledgeAlarm = (point: StatefulAlarmPoint, at_s: number, commandId?: string): AlarmTransition | { readonly ok: false; readonly reasonId: AcknowledgeRefusalId; readonly message: string } => {
  if (point.phase !== 'activeUnacknowledged' && point.phase !== 'clearedUnacknowledged') return { ok: false, reasonId: 'not-unacknowledged', message: `${point.alarmId} is ${point.phase}` }
  const active = point.phase === 'activeUnacknowledged'
  point.phase = active ? 'activeAcknowledged' : 'normal'
  return { ...transitionOf(point, 'acknowledged', at_s), ...(commandId === undefined ? {} : { causationId: commandId }) }
}
