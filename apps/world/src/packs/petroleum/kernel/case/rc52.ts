// RC-52 cfg-1 at one rate end (NUM with IC and PRC; plan-RC-52 as narrowed by REL plan-rc52; owner D2-40 to D2-42).
// The connected RF-1 field is started at rf1 by init-f2 with `max(rf1, end)` producer slots (RC-49: 8, P05 to P08 off
// line, each resolved by `wellAtPoint` at rf1), 20VA002's p held with the gas draw the unknown (D2-40). At t = 0⁺ the
// producers go on or off line (D2-42) on the solved state and a fresh integrator takes over (BDF1, a new Jacobian). The
// run is cut into consecutive D2-07 (ii) windows up to the cap (D2-41): steady when 20VA002's relative change against
// the window's first state (N, U and the bay row, SR-05) stays within the limit at every accepted step and every live
// loop with a `controlBand_si` keeps its CV in band at every scan (D2-47: the MP loops publish none, W2-36, so the
// relative change alone judges them). The keys are sampled at the end of the first steady window: each MP level's
// |CV − SP|, and the 20VA002 level alarms reached (distinct alarms active at a scan from the step on, SR-07). No steady
// window by the cap: both absent. A validity event stops the end with its records kept (SR-06); so does an unsupported
// that stands at the line-search floor (D2-33, D2-54), named by its unit at the last accepted step. Each window boundary
// samples every face's state into the logged states (D2-48). An end the owner ruled not to run is in rc52EndsNotRun.
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01RcReferenceOutputsS2 } from '../../blocks/op01-rc-reference-outputs-s2.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { one } from '../../blocks/reader.ts'
import { evaluateAlarm, levelLimitPoint, type AlarmTransition } from '../logic/alarms.ts'
import { loopRow, rc47LoopTags } from '../logic/controllers.ts'
import { leadCriterionLabel, type StartResidual, type WindowRecord } from '../network/init-f2.ts'
import type { ConnectedField, FieldWarning } from '../network/field.ts'
import { createBdf2Integrator, type F2AdvanceReport } from '../network/integrator-f2.ts'
import { referenceValue } from '../network/subsystem-f2-silvia-held.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import type { LoggedStateEntry } from '../properties/uv.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import type { CaseKeyResult } from './keys.ts'
import { connectedFieldAt, heldAtPoint, rc47PreRun_s, type Rc47PointInput } from './rc47.ts'

export const rc52Ends = ['RC-48', 'RC-49'] as const
export type Rc52End = typeof rc52Ends[number]
/** An end the owner ruled not to run: the receipt still lists it, its keys absent with `reason` (D2-56). */
export interface Rc52NotRun { readonly reason: string; readonly ruling: 'D2-56' }
/** The ends not run, by owner ruling (D2-56: no aqueous inflow to 20VA002 at RC-49, as Q-BOOT49; CR-46). */
export const rc52EndsNotRun: Readonly<Partial<Record<Rc52End, Rc52NotRun>>> = {
  'RC-49': { reason: 'not run (owner D2-56): no aqueous inflow to 20VA002 at RC-49 (as Q-BOOT49); CR-46', ruling: 'D2-56' },
}
/** D2-41 (OQ-52-2 (a)): the run's length after the step when no window is steady before it. */
export const rc52Cap_s = 3600 // xbuild:literal owner D2-41: cap after the step (3 600 s)
/** D2-07 (ii) (owner Q1, CR-36): a conserved quantity's largest relative change over a steady window. */
export const rc52RelativeChangeLimit = 1e-6 // xbuild:literal owner D2-07 (ii): relative change limit of the window
const mp = 'OP01.S.20VA002'
/** The six level alarm keys of the receiving separator (W2-38: all six counted). */
export const rc52AlarmKeys = ['oilBayLevelAlarmLow_m', 'oilBayLevelAlarmHigh_m', 'interfaceLevelAlarmLow_m', 'interfaceLevelAlarmHigh_m', 'levelAlarmLow_m', 'levelAlarmHigh_m'] as const
/** The labels both keys carry (SE-R01): the MP levels pass through the held p, the held-drop 20LV5001 and 20LV2001 and the reference-referenced 20LV2002. */
export const rc52Labels = ['MP p held (W2-23)', 'held-drop (W-17)', 'reference-referenced (W-17, W2-26)'] as const
export type Rc52Key = CaseKeyResult & { readonly label?: typeof leadCriterionLabel; readonly boundaryLimited?: true; readonly labels?: ReadonlyArray<string> }

/** Producer slots on line at the start (RF-1's count) and after the step (the end's, op01-template-parameters-s2). */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
export const rc52Producers = (end: Rc52End, connections: Rc47PointInput['connections']) => {
  const rf1 = op01Rf1S2.get('carlGustafInstance').parameters.producers_count, n = heldAtPoint(end, connections).producers
  if (n === undefined) return unsupported('a later case', `${end} holds no producer count`)
  const slots = Math.max(rf1, n)
  return { slots, start: Array.from({ length: slots }, (_, k) => k < rf1), after: Array.from({ length: slots }, (_, k) => k < n) }
}
/** The live loops with their set points (D2-41) and, for a loop that publishes one, its `controlBand_si` (D2-07 (ii));
 * an MP loop has none (W2-36), and D2-47 judges it by the relative change alone. `gated`: the key reads its level. */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
// spec: model/reference-cases.md#s2-reference-outputs
export const rc52Loops = () => rc47LoopTags.map(loopTag => {
  const hub = op01LoopsHubInlet.get('loops') as ReadonlyArray<Readonly<Record<string, unknown>>>
  const row = one([...hub, ...op01LoopsSeparation.get('loops')] as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.loopTag === loopTag, `loop row ${loopTag}`)
  const items = (op01RcReferenceOutputsS2.get('rc52') as { references: ReadonlyArray<{ role: string; quantity: string; items: ReadonlyArray<{ element?: string }> }> }).references
    .filter(r => r.role === 'gated' && r.quantity === 'levelAtSetPoint').flatMap(r => r.items)
  const band = typeof row.controlBand_si === 'number' ? { value: row.controlBand_si, source: `${hub.includes(row) ? 'op01-loops-hub-inlet' : 'op01-loops-separation'}#loops[loopTag=${loopTag}].controlBand_si` } : undefined
  return { loopTag, variableId: loopRow(loopTag).variableId, setPoint: referenceValue(String(row.setPointRef)), band, gated: items.some(i => i.element === loopTag) }
})
/** D2-41: the window's scope as the receipt names it. */
export const rc52Scope = 'OP01.S.20VA002 (N, U, bay) and the live loops with a controlBand_si (D2-41, D2-47)'

type Inventory = { readonly volumeId: string; readonly n: ReadonlyArray<number>; readonly u: number; readonly bay?: number }
/** The field's inventories by their rows (`rowOwner`: `<part id>:<volumeId>.N[i]`, `.U` and `.bay`; a part id may hold colons). */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
export const inventoriesOf = (size: number, rowOwner: (row: number) => string): ReadonlyArray<Inventory> => {
  const by = new Map<string, { n: number[]; u: number; bay?: number }>()
  for (let row = 0; row < size; row++) {
    const m = /:([^:]+)\.(N\[\d+\]|U|bay)$/.exec(rowOwner(row))
    if (m === null) continue
    const inv = by.get(m[1]!) ?? by.set(m[1]!, { n: [], u: -1 }).get(m[1]!)!
    if (m[2] === 'U') inv.u = row; else if (m[2] === 'bay') inv.bay = row; else inv.n.push(row)
  }
  return [...by].map(([volumeId, v]) => ({ volumeId, ...v }))
}
/** D2-07 (ii), SR-05: an inventory's change from `first`, max(‖ΔN‖₁/ΣN, |ΔU|/(N R T), |Δbay|/bay) (the plan-RC-47 UV
 * scale, T at `first`; the aggregate norm is the lead's reading of "relative change"). */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
export const relativeChange = (inv: Inventory, first: Float64Array, now: Float64Array, temperature_K: number, R: number): number => {
  let dn = 0, n = 0
  for (const i of inv.n) { dn += Math.abs(now[i]! - first[i]!); n += first[i]! }
  const bay = inv.bay === undefined ? 0 : first[inv.bay]! > 0 ? Math.abs(now[inv.bay]! - first[inv.bay]!) / first[inv.bay]! : unsupported('a later case', `${inv.volumeId} bay empty at a window start`)
  return Math.max(dn / n, Math.abs(now[inv.u]! - first[inv.u]!) / (n * R * temperature_K), bay)
}

export interface Rc52Window { readonly start_s: number; readonly end_s: number; readonly maxRelativeChange: number; readonly fieldMaxRelativeChange: number; readonly fieldArgMax: string; readonly loops: ReadonlyArray<{ readonly loopTag: string; readonly inBand: boolean }> }
export interface Rc52EndRun {
  readonly end: Rc52End; readonly keys: ReadonlyArray<Rc52Key>; readonly steadiness: WindowRecord; readonly start: StartResidual; readonly windows: ReadonlyArray<Rc52Window>
  readonly alarms: ReadonlyArray<AlarmTransition>; readonly reports: ReadonlyArray<F2AdvanceReport>; readonly simulated_s: number
  readonly phases: ReadonlyArray<{ readonly phase: 'start' | 'run'; readonly simulated_s: number; readonly cpu_s: number }>
  readonly log: Readonly<Record<string, unknown>>; readonly tableSha256: string
  /** D2-39, D2-48: the accepted states the gate re-flashes (the last accepted step is the run's end). */
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  /** The edges the run went on over (simplified settings); empty with the fine ones. */
  readonly warnings?: ReadonlyArray<FieldWarning> | undefined
  /** SR-06, D2-54: what stopped the end after the step, at `t_s`; the records run to the last completed scan. */
  readonly stopped?: Rc52Stop
}
/** SR-06: a validity event at its instant `t_s`; D2-54: an unsupported at the line-search floor (D2-33), named by its
 * unit, `t_s` the last accepted step (the trial that raised it is not a state of the run). */
export type Rc52Stop =
  | { readonly kind: 'validity'; readonly event: ValidityEvent; readonly message: string; readonly t_s: number }
  | { readonly kind: 'unsupported'; readonly unit: string; readonly message: string; readonly t_s: number }

/** The window loop of an end (D2-07 (ii), D2-41): advance window by window up to `cap_s`, each completed window
 * sampled into the logged states (D2-48) and closed by `close` (its record; the next window starts fresh), until one
 * is steady. A validity event (SR-06) or an unsupported (D2-54) escaping `advance` stops the loop with the windows
 * before it kept and no sample at the stop; any other error propagates. */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
export const rc52WindowLoop = (field: Pick<ConnectedField, 'advance' | 'sampleLoggedStates' | 'subscribe' | 'watch' | 'time_s'>, cap_s: number, close: (start_s: number, end_s: number) => Rc52Window) => {
  const windows: Rc52Window[] = [], reports: F2AdvanceReport[] = []
  let stopped: Rc52Stop | undefined, steady: Rc52Window | undefined, eventAt_s = Number.NaN, accepted_s = field.time_s()
  const unsubscribe = field.subscribe(e => { if (e.kind === 'validity') eventAt_s = e.t_s })
  const unwatch = field.watch({ accepted: t_s => { accepted_s = t_s } })
  try {
    for (let k = 1; k * rc47PreRun_s <= cap_s && steady === undefined; k++) {
      try { reports.push(field.advance(k * rc47PreRun_s)) } catch (error) {
        if (error instanceof ValidityEvent) stopped = { kind: 'validity', event: error, message: error.message, t_s: eventAt_s }
        else if (error instanceof UnsupportedError) stopped = { kind: 'unsupported', unit: error.unit, message: error.message, t_s: accepted_s }
        else throw error
        break
      }
      field.sampleLoggedStates(k * rc47PreRun_s)
      const done = close((k - 1) * rc47PreRun_s, k * rc47PreRun_s)
      windows.push(done)
      if (done.maxRelativeChange <= rc52RelativeChangeLimit && done.loops.every(l => l.inBand)) steady = done
    }
  } finally { unwatch(); unsubscribe() }
  return { windows, reports, steady, stopped }
}

/** RC-52 at `end`, up to `cap_s` after the step (D2-41's cap; a shorter cap is a smoke or a test). */
// spec: model/reference-cases.md#rc-52-cfg-1-separator-level-control-at-both-mixed-inflow-rate-ends
// spec: model/reference-cases.md#gate-keys-per-case
export const runRc52End = (input: Omit<Rc47PointInput, 'pointId'>, end: Rc52End, cpu_s: () => number, cap_s = rc52Cap_s): Rc52EndRun => {
  const notRun = rc52EndsNotRun[end]
  if (notRun !== undefined) throw new Error(`refused: RC-52 at ${end} is ${notRun.reason}`)
  const flags = rc52Producers(end, input.connections), loops = rc52Loops(), banded = loops.filter(l => l.band !== undefined)
  const cpu0 = cpu_s()
  const { field, options } = connectedFieldAt({ ...input, pointId: 'rf1' }, { connections: input.connections, producers: flags.slots, online: flags.start, mpPressureHeld: true })
  const startCpu = cpu_s() - cpu0
  const silvia = field.get(field.parts.find(p => p.steady.valveRecords !== undefined)!.id), cg = field.parts.find(p => p.steady.wells !== undefined)!.steady
  const points = rc52AlarmKeys.map(key => levelLimitPoint(mp, key, op01SMpSeparator.get(key)))
  const R = loadPropertyTable().layout.gasConstant_J_per_mol_K as number
  if (!(Number.isFinite(R) && R > 0)) unsupported('a CR on the table', 'gasConstant_J_per_mol_K absent (D-21)')
  field.restart({ kind: 'producers', online: flags.after }, createBdf2Integrator(options.integrator))
  const inventories = inventoriesOf(field.system.size, field.system.rowOwner)
  if (!inventories.some(i => i.volumeId === mp)) unsupported('a later case', `no ${mp} inventory in the field's rows`)
  const temperatures = () => { const T = new Map(field.parts.flatMap(p => p.steady.phaseState()).map(v => [v.volumeId, v.temperature_K])); for (const i of inventories) if (!(T.get(i.volumeId)! > 0)) unsupported('a later case', `no temperature of ${i.volumeId} for the window scale`); return T as Map<string, number> }
  const fresh = () => ({ first: field.system.state(), T: temperatures(), scope: 0, field: 0, argMax: mp, inBand: banded.map(() => true) })
  let w = fresh()
  const alarms: AlarmTransition[] = []
  const stop = field.watch({
    accepted: (_, y) => inventories.forEach(inv => { const c = relativeChange(inv, w.first, y, w.T.get(inv.volumeId)!, R); if (c > w.field) { w.field = c; w.argMax = inv.volumeId } if (inv.volumeId === mp) w.scope = Math.max(w.scope, c) }),
    scan: t_s => {
      banded.forEach((l, k) => { if (!(Math.abs(silvia.values.read(l.variableId) - l.setPoint) <= l.band!.value)) w.inBand[k] = false })
      for (const p of points) { const tr = evaluateAlarm(p, silvia.values.read(p.variableId), t_s); if (tr !== undefined) alarms.push(tr) }
    },
  })
  const cpu1 = cpu_s()
  const close = (start_s: number, end_s: number): Rc52Window => {
    const done = { start_s, end_s, maxRelativeChange: w.scope, fieldMaxRelativeChange: w.field, fieldArgMax: w.argMax, loops: banded.map((l, j) => ({ loopTag: l.loopTag, inBand: w.inBand[j]! })) }
    w = fresh()
    return done
  }
  let loop: ReturnType<typeof rc52WindowLoop>
  try { loop = rc52WindowLoop(field, cap_s, close) } finally { stop() }
  const { windows, reports, steady, stopped } = loop
  const runCpu = cpu_s() - cpu1, simulated_s = field.time_s()
  const last = steady ?? windows.at(-1) ?? { start_s: 0, end_s: 0, maxRelativeChange: Number.NaN, loops: [] }
  const steadiness: WindowRecord = {
    label: leadCriterionLabel, method: 'window', scope: rc52Scope, window_s: rc47PreRun_s, start_s: last.start_s, end_s: last.end_s, cap_s, relativeChangeLimit: rc52RelativeChangeLimit, maxRelativeChange: last.maxRelativeChange,
    loops: last.loops.map(l => { const b = banded.find(x => x.loopTag === l.loopTag)!.band!; return { ...l, band: b.value, source: b.source } }), steady: steady !== undefined,
  }
  const tagged = { label: leadCriterionLabel as typeof leadCriterionLabel, boundaryLimited: true as const, labels: [...rc52Labels] }
  const why = stopped === undefined ? `steadiness not reached in ${cap_s} s (D2-41; the window trend is in the receipt)` : `stopped at t = ${stopped.t_s} s after the step: ${stopped.message}`
  const absent = (key: string): Rc52Key => ({ key, status: 'absent', reason: why })
  const levels = loops.filter(l => l.gated).map(l => ({ element: l.loopTag, fieldLifePoint: end, error: Math.abs(silvia.values.read(l.variableId) - l.setPoint) }))
  const count = new Set(alarms.filter(a => a.active).map(a => a.alarmId)).size
  const keys: ReadonlyArray<Rc52Key> = steady === undefined ? [absent('rc52LevelDeviationError_m'), absent('rc52AlarmLimitExcursionError_count')] : [
    { key: 'rc52LevelDeviationError_m', status: 'measured', value: Math.max(...levels.map(e => e.error)), elements: levels, ...tagged },
    { key: 'rc52AlarmLimitExcursionError_count', status: 'measured', value: count, elements: [{ fieldLifePoint: end, error: count }], ...tagged },
  ]
  const records = field.parts.find(p => p.steady.valveRecords !== undefined)!.steady.valveRecords!()
  const wells = cg.wells!()
  return {
    end, keys, steadiness, start: field.start.residual, windows, loggedStates: field.loggedStates(), warnings: field.warnings(), alarms, reports, simulated_s, tableSha256: options.propertyTable.sha256, ...(stopped === undefined ? {} : { stopped }),
    phases: [{ phase: 'start', simulated_s: options.start.preIntegration_s, cpu_s: startCpu }, { phase: 'run', simulated_s, cpu_s: runCpu }],
    log: {
      producers: { slots: flags.slots, onLineAfter: flags.after.filter(Boolean).length, wells, total_Sm3_per_s: wells.reduce((s, x) => s + x.rate_Sm3_per_s, 0), target_Sm3_per_s: wells.reduce((s, x) => s + x.target_Sm3_per_s, 0) },
      pv5001: { runMin: records.opening.runMin, runMax: records.opening.runMax, now: records.opening.now },
      mp: { pressure_Pa: silvia.values.read(`pressure.${mp}`), setPoint_Pa: referenceValue('op01-design-basis#pressureStacks[volumeId=20VA002].operatingPressure_Pa'), temperature_K: temperatures().get(mp), gas_mol_per_s: records.mpGas_mol_per_s },
      levels: loops.map(l => ({ loopTag: l.loopTag, value: silvia.values.read(l.variableId), setPoint: l.setPoint, ...(l.band === undefined ? {} : { band: l.band.value }) })),
      alarmsReached: [...new Set(alarms.filter(a => a.active).map(a => a.alarmId))],
      lawRecords: field.parts.flatMap(p => p.steady.lawRecords()), directionOnly: records.directionOnly,
    },
  }
}
