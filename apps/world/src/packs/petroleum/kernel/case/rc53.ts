// RC-53 cfg-2, inlet-train gas blowby, primary layer (NUM with IC; interface by SE, xbuild 2026-12-12-s2, unit
// `interfaces-rc53`; plan-RC-53 with owner Q-PLAN53-1..8 (a), D2-57, D2-59; REL plan-rc53-rc13-rc14). The connected RF-1
// field is started at rf1 by init-f2 with 20VA002's p held (D2-40), inflow live (D2-59). At t = 0⁺ the field is armed:
// OP01.S.NODE.PSD-1 compiled, 20LT5001 failed high (Q-PLAN53-3 (a)). The run lasts `rc53RunLength_s` (Q-PLAN53-7 (a)).
// Keys: the SIF response exceedance (first scan with truth total level ≤ levelTripLow_m by ce.ts `conditionMet`, SL-08,
// to 20XV5001's travel 0, minus the LALL process safety time, floored at 0; no closure in the run counts as the run
// length), the check count (validity events plus each unmet end-state item, levels.ts `endStateErrors`; the 20VA002 PAHH
// item is reported `MP p held (W2-23)`, boundary-limited, never counted passed, D2-63), and the MP key absent naming
// CR-43 (Q-PLAN53-1 (a)). A HY-4 crossing or a validity event stops the run (D2-15, D2-54) with Rc52Stop's shape. The
// standpipe-mouth guard has no page key (W2-48, D2-62): not built, the level at closure is logged against the reference.
// Logged: MP rise to closure against the reference (flagged below half, Q-PLAN53-6 (a)), level at closure, 20LV5001
// flow against liquidOutletCapacity_m3_per_s (Q-PLAN53-5 (a)), level-fall times against the PST, HY-4 ranges, XGL time,
// HIPPS not tripped (Q-LOGIC), T90, the logged states (D2-51). D2-66 (Q-RC53-HOLD): the armed run holds MP p
// direction-only (subsystem-f2-silvia.ts), so it runs on past 20XV5001's closure to the run length; the check count,
// which falls after the closure, carries the hold's label (boundary-limited), the SIF key is fixed at the closure (at
// or before the first switch) and does not; the hold's switches are logged. A key a stop leaves unreached keeps (b)'s
// rule: measured if fixed at or before the stop, absent otherwise. The check count after a stop is measured only when
// every one of its items is fixed before it (`rc53CheckUndetermined`; fix-rc53-f0), else absent with the stop reason.
import { op01RcReferenceOutputsS2 } from '../../blocks/op01-rc-reference-outputs-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { one } from '../../blocks/reader.ts'
import { conditionMet } from '../logic/ce.ts'
import { endStateErrors, expectedEndState, type EndStateError, type ExpectedEndState } from '../logic/levels.ts'
import { boundaryLimitedItems, type SafetyArming, type SafetyNodeRecord } from '../logic/safety-node.ts'
import type { OnOffValveRecord } from '../equipment/on-off-valve.ts'
import { failHigh } from '../measurement/injection.ts'
import type { ConnectedField, FieldWarning } from '../network/field.ts'
import type { F2AdvanceReport } from '../network/integrator-f2.ts'
import type { StartResidual } from '../network/init-f2.ts'
import type { LoggedStateEntry } from '../properties/uv.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import type { CaseKeyResult } from './keys.ts'
import { connectedFieldAt, rc47PreRun_s, type Rc47PointInput } from './rc47.ts'
import type { Rc52Stop } from './rc52.ts'
import { directionOnlyHoldLabel } from '../network/subsystem-f2-silvia-held.ts'

/** The labels RC-53's measured keys carry (D2-59's wording verbatim). */
export const rc53Labels = [
  'on-off without C (Q-PLAN53-4)',
  'held-drop (W-17)',
  'fail-high at rangeHigh_si (Q-PLAN53-3)',
  'rf1 start with inflow (Q-PLAN53-2; departs from the case text "line shut in"; conservative for the MP rise)',
  'T90 not modelled (logged)',
] as const
export type Rc53Label = typeof rc53Labels[number]
export type Rc53Key = CaseKeyResult & { readonly boundaryLimited?: true; readonly labels?: ReadonlyArray<Rc53Label | 'MP p held (W2-23)' | typeof directionOnlyHoldLabel> }

/** Q-PLAN53-1 (a): the MP key's absent reason until CR-43 lands. */
export const rc53MpAbsentReason = 'absent: the MP gas link waits on CR-43 (owner Q-PLAN53-1 (a), D2-57); the run holds MP p (W2-23)'

/** A stop of the run: Rc52Stop's shape (a validity event at its instant; an unsupported at the line-search floor). */
export type Rc53Stop = Rc52Stop

export interface Rc53Run {
  readonly keys: ReadonlyArray<Rc53Key>
  readonly start: StartResidual
  readonly reports: ReadonlyArray<F2AdvanceReport>
  readonly simulated_s: number
  readonly phases: ReadonlyArray<{ readonly phase: 'start' | 'run'; readonly simulated_s: number; readonly cpu_s: number }>
  readonly safety: { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }
  readonly log: Readonly<Record<string, unknown>>
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  /** The edges the run went on over (simplified settings); empty with the fine ones. */
  readonly warnings?: ReadonlyArray<FieldWarning> | undefined
  readonly tableSha256: string
  readonly stopped?: Rc53Stop | undefined
}

const lall = () => one(op01SHubInlet.get('processSafetyTimes') as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.initiator === 'LALL', 'op01-s-hub-inlet#processSafetyTimes[initiator=LALL]')
const seconds = (row: Readonly<Record<string, unknown>>, key: string): number => (typeof row[key] === 'number' ? row[key] : unsupported('a CR on op01-s-hub-inlet', `#processSafetyTimes[initiator=LALL].${key} absent`))

/** Q-PLAN53-7 (a): normalToAlarm_s + alarmToTrip_s + processSafetyTime_s of
 * op01-s-hub-inlet#processSafetyTimes[initiator=LALL] (349 s at the pin), block keys only. */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
export const rc53RunLength_s = (): number => { const row = lall(); return seconds(row, 'normalToAlarm_s') + seconds(row, 'alarmToTrip_s') + seconds(row, 'processSafetyTime_s') }

/** The arming at t = 0⁺: OP01.S.NODE.PSD-1 (and ESD-1 as data); `failHigh('OP01.S.20LT5001', 0)`; no command. */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
// spec: connections/hub-inlet-and-slug-catcher.md#protection
export const rc53Arming = (): SafetyArming => ({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1'], failures: [failHigh('OP01.S.20LT5001', 0)], received: [], commands: [] })

/** The SIF key's value: (closure − detection) − processSafetyTime_s, floored at 0; `closed_s` undefined (no closure in
 * the run) counts as `runLength_s`; `detected_s` undefined (LALL never reached) is refused as a check failure. */
// spec: model/reference-cases.md#gate-keys-per-case
export const rc53SifExceedance = (detected_s: number | undefined, closed_s: number | undefined, runLength_s: number, processSafetyTime_s: number): number =>
  detected_s === undefined ? unsupported('code-rc53', 'the SIF response with LALL never reached (a check failure)') : Math.max(0, (closed_s ?? runLength_s) - detected_s - processSafetyTime_s)

/** Owner D2-66 fallback (b) for rc53CheckError_count after a stop (fix-rc53-f0): the items not yet fixed at the stop.
 * A must item (final element, SB or LB latch, first-out) is fixed once met; a must-not item (LB must not latch, must not
 * act) only once violated, since the rest of the run could still violate it; the LALL detection once detected. The key
 * is measured only where this is empty, otherwise absent with the stop reason. */
// spec: model/reference-cases.md#gate-keys-per-case
export const rc53CheckUndetermined = (errors: ReadonlyArray<EndStateError>, expected: ExpectedEndState, detected_s: number | undefined): ReadonlyArray<string> => {
  const mustNot = new Set<EndStateError['item']>(['lbMustNotLatch', 'mustNotAct'])
  const unmet = errors.filter(e => !mustNot.has(e.item)).map(e => `${e.item} ${e.tag} (${e.detail})`)
  const open = ([...expected.lbMustNotLatch.map(tag => ['lbMustNotLatch', tag]), ...expected.mustNotAct.map(tag => ['mustNotAct', tag])] as const)
    .filter(([item, tag]) => !errors.some(e => e.item === item && e.tag === tag)).map(([item, tag]) => `${item} ${tag} (not violated yet)`)
  return [...(detected_s === undefined ? ['LALL detection (not reached)'] : []), ...new Set(unmet), ...open]
}

/** The gated and logged reference items of `key` in op01-rc-reference-outputs-s2 `#<stem>` (the gate's places). */
// spec: model/reference-cases.md#s2-reference-outputs
export const referenceItems = (stem: 'rc53' | 'rc14', key: string): ReadonlyArray<Readonly<Record<string, unknown>>> =>
  (op01RcReferenceOutputsS2.get(stem) as { references: ReadonlyArray<{ measuredKey: string; role: string; items: ReadonlyArray<Readonly<Record<string, unknown>>> }> }).references
    .filter(r => r.role !== 'context' && r.measuredKey.endsWith(`#${key}`)).flatMap(r => r.items.map(i => ({ ...i, role: r.role })))

/** A closed-form closure instant, kept only if the run reached it (a valve still stroking at the run's end is not closed). */
// spec: model/reference-cases.md#gate-keys-per-case
export const reached = (closed_s: number | undefined, simulated_s: number): number | undefined => (closed_s !== undefined && closed_s <= simulated_s ? closed_s : undefined)

/** Advance to each target `next` gives (undefined: done), sampling the logged states at window ends (D2-51); a validity
 * event or an unsupported escaping `advance` ends the run with Rc52Stop's shape (D2-54), any other error propagates.
 * `simulated_s` is the time reached: the field's time, or the last completed scan when a stop came mid-window. */
// spec: model/reference-cases.md#gate-keys-per-case
export const transientRun = (field: Pick<ConnectedField, 'advance' | 'sampleLoggedStates' | 'subscribe' | 'watch' | 'time_s'>, next: (t_s: number) => { readonly to_s: number; readonly window: boolean } | undefined) => {
  const reports: F2AdvanceReport[] = []
  let stopped: Rc52Stop | undefined, eventAt_s = Number.NaN, accepted_s = field.time_s(), scanned_s = field.time_s()
  const unsubscribe = field.subscribe(e => { if (e.kind === 'validity') eventAt_s = e.t_s }), unwatch = field.watch({ accepted: t_s => { accepted_s = t_s }, scan: t_s => { scanned_s = t_s } })
  try {
    for (let target = next(field.time_s()); target !== undefined; target = next(field.time_s())) {
      try { reports.push(field.advance(target.to_s)) } catch (error) {
        if (error instanceof ValidityEvent) stopped = { kind: 'validity', event: error, message: error.message, t_s: eventAt_s }
        else if (error instanceof UnsupportedError) stopped = { kind: 'unsupported', unit: error.unit, message: error.message, t_s: accepted_s }
        else throw error
        break
      }
      if (target.window) field.sampleLoggedStates(target.to_s)
    }
  } finally { unwatch(); unsubscribe() }
  return { reports, stopped, simulated_s: Math.max(field.time_s(), scanned_s) }
}

/** RC-53 at rf1 (the case's only point), run for `rc53RunLength_s()`; a stop keeps every record up to it (D2-54). */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
// spec: model/reference-cases.md#s2-reference-outputs
// spec: model/reference-cases.md#gate-keys-per-case
export const runRc53 = (input: Omit<Rc47PointInput, 'pointId'>, cpu_s: () => number): Rc53Run => {
  const cpu0 = cpu_s(), runLength_s = rc53RunLength_s()
  const { field, options } = connectedFieldAt({ ...input, pointId: 'rf1' }, { connections: input.connections, mpPressureHeld: true })
  const startCpu = cpu_s() - cpu0, scan_s = options.integrator.scanPeriod_s
  const part = field.parts.find(p => p.steady.valveRecords !== undefined)!, silvia = field.get(part.id)
  const [slug, mp, xv] = ['OP01.S.20VA005', 'OP01.S.20VA002', 'OP01.S.20XV5001'] as const
  const trip = op01SHubInlet.get('levelTripLow_m'), alarmLow = op01SHubInlet.get('levelAlarmLow_m'), pst = seconds(lall(), 'processSafetyTime_s')
  field.arm(rc53Arming())
  const closedAt = () => part.steady.safety!().valves.find(v => v.tag === xv)?.closed_s
  const mp0 = silvia.values.read(`pressure.${mp}`)
  let detected: number | undefined, alarmed: number | undefined, levelAtClosure: number | undefined, mpMax = mp0
  const mpUntilClosure = (t_s: number) => { const c = closedAt(); if (c === undefined || t_s <= c) mpMax = Math.max(mpMax, silvia.values.read(`pressure.${mp}`)) }
  const unwatch = field.watch({
    accepted: mpUntilClosure,
    scan: t_s => {
      const level = silvia.values.read(`level.${slug}`), c = closedAt()
      if (alarmed === undefined && conditionMet('LALL', level, alarmLow)) alarmed = t_s
      if (detected === undefined && conditionMet('LALL', level, trip)) detected = t_s
      if (c !== undefined && levelAtClosure === undefined && Math.abs(t_s - c) < scan_s / 2) levelAtClosure = level
      mpUntilClosure(t_s)
    },
  })
  const cpu1 = cpu_s()
  let run: ReturnType<typeof transientRun>
  try { run = transientRun(field, t => (t >= runLength_s ? undefined : { to_s: Math.min(runLength_s, (Math.floor(t / rc47PreRun_s) + 1) * rc47PreRun_s), window: true })) } finally { unwatch() }
  const { reports, stopped, simulated_s } = run
  if (stopped !== undefined) field.sampleLoggedStates(simulated_s) // the run end (D2-51) is the stop
  const runCpu = cpu_s() - cpu1, safety = part.steady.safety!(), closed = reached(closedAt(), simulated_s)
  const expected = expectedEndState('RC-53'), nodes = safety.nodes.filter(n => n.nodeId.startsWith('OP01.S.'))
  const errors = endStateErrors(nodes.flatMap(n => n.latches), nodes.flatMap(n => n.finalElements.map(e => ({ ...e, closed_s: reached(e.closed_s, simulated_s) }))), expected)
  const labels = [...rc53Labels]
  const cut = stopped === undefined ? undefined : `stopped at t = ${stopped.t_s} s: ${stopped.kind === 'unsupported' ? `${stopped.unit}: ` : ''}${stopped.message}`
  const sifWhy = cut !== undefined && closed === undefined ? cut : detected === undefined ? 'LALL never reached in the run (counted in rc53CheckError_count)' : undefined
  const undetermined = stopped === undefined ? [] : rc53CheckUndetermined(errors, expected, detected)
  const checkWhy = stopped?.kind === 'unsupported' ? cut : undetermined.length > 0 ? `${cut} (owner D2-66 (b): not determined at the stop: ${undetermined.join('; ')})` : undefined
  const count = errors.length + (stopped?.kind === 'validity' ? 1 : 0) + (detected === undefined && stopped === undefined ? 1 : 0)
  const sif = sifWhy === undefined ? rc53SifExceedance(detected, closed, runLength_s, pst) : Number.NaN
  const keys: ReadonlyArray<Rc53Key> = [
    { key: 'rc53ReceivingPressureExceedanceError_Pa', status: 'absent', reason: rc53MpAbsentReason },
    sifWhy !== undefined ? { key: 'rc53SifResponseExceedanceError_s', status: 'absent', reason: sifWhy }
      : { key: 'rc53SifResponseExceedanceError_s', status: 'measured', value: sif, elements: [{ element: String(referenceItems('rc53', 'rc53SifResponseExceedanceError_s')[0]!.element), error: sif }], labels },
    checkWhy !== undefined ? { key: 'rc53CheckError_count', status: 'absent', reason: checkWhy }
      : { key: 'rc53CheckError_count', status: 'measured', value: count, elements: [{ error: count }], boundaryLimited: true, labels: [...labels, 'MP p held (W2-23)', directionOnlyHoldLabel] },
  ]
  const logged = referenceItems('rc53', 'rc53CheckError_count').filter(i => i.role === 'logged')
  const mpReference = Number(one(logged, i => i.element === '20VA002' && String(i.basis).endsWith('.mpRiseBeforeLiquidOutletValveClosedSelected_Pa'), '#rc53 logged MP rise (selected)').reference_Pa), levelReference = Number(one(logged, i => i.element === slug, `#rc53 logged item ${slug}`).reference_m)
  const half = mpReference / 2 // xbuild:literal owner Q-PLAN53-6 (a): "flag a rise below half of it" (quoted)
  const t90 = one(op01SignalsS2.get('signals') as ReadonlyArray<{ tagId: string; responseTime_s?: number }>, s => s.tagId === 'OP01.S.20LT5004', 'op01-signals-s2 row OP01.S.20LT5004').responseTime_s
  return {
    keys, start: field.start.residual, reports, simulated_s, safety, loggedStates: field.loggedStates(), warnings: field.warnings(), tableSha256: options.propertyTable.sha256, ...(stopped === undefined ? {} : { stopped }),
    phases: [{ phase: 'start', simulated_s: options.start.preIntegration_s, cpu_s: startCpu }, { phase: 'run', simulated_s, cpu_s: runCpu }],
    log: {
      runLength_s, sif: { detected_s: detected, closed_s: closed, closedRecorded_s: closedAt(), xgl_s: safety.valves.find(v => v.tag === xv)?.xgl_s, processSafetyTime_s: pst, t90_s: t90, label: 'T90 not modelled (logged)' },
      endStateErrors: errors, boundaryLimitedItems: boundaryLimitedItems(nodes, expected).map(i => ({ ...i, counted: false })),
      mpRise: { rise_Pa: mpMax - mp0, reference_Pa: mpReference, belowHalf: mpMax - mp0 < half, label: 'MP p held (W2-23)' },
      levelAtClosure: { level_m: levelAtClosure, reference_m: levelReference, standpipeGuard: 'not built: the standpipe mouth has no page key (W2-48, D2-62)' },
      levelFall: { toAlarmLow_s: alarmed, pstNormalToAlarm_s: seconds(lall(), 'normalToAlarm_s'), alarmToTrip_s: detected === undefined || alarmed === undefined ? undefined : detected - alarmed, pstAlarmToTrip_s: seconds(lall(), 'alarmToTrip_s') },
      condensateOutlet: part.steady.valveRecords!().condensateOutlet, mpHold: part.steady.valveRecords!().mpHold, hipps: nodes.flatMap(n => n.warnings), lawRecords: field.parts.flatMap(p => p.steady.lawRecords()),
    },
  }
}
