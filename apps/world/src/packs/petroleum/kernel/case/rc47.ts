// RC-47 at one point (NUM, case-RC-47 join): the connected RF-1 field at F2 (fieldFromConnectedPlatforms) with the
// point's held parameters (rf1; RC-48 to RC-50 from op01-template-parameters-s2#templateCases), started by init-f2, a
// 60 s run with the scan and loops live, the D2-07 (i) steady solve, and the closure keys at the steady state: per
// segment (cg-topsides, interfield-line, hub-inlet-train, silvia-train) and for the field, mass |out − in|/in (NaCl
// left out) and energy (H_out − H_in − Q)/Σ_in ṁ c_p as an equivalent K. Labels: `lead criterion (W2-01)`;
// boundary-limited per D2-08/D2-12 (every key here reads a crossing at 20VA002 or 27VG001); per key, the interim forms
// its elements' balances read (SE-R01, `elementLabels`). Each phase's CPU is timed alone on the caller's clock `cpu_s`
// (process CPU seconds; SE-R07).
// The γ states are listed for the case's NeqSim step (D2-13), which runs outside the kernel.
import { lineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { one } from '../../blocks/reader.ts'
import { op01S2Gates } from '../../blocks/op01-s2-gates.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01TemplateParametersS2 } from '../../blocks/op01-template-parameters-s2.ts'
import { hy4GasMassFractionSwitch, type StartBranchRecord } from '../equipment/choke.ts'
import { setTrialLowDropLimit } from '../equipment/low-drop.ts'
import type { DirectionOnlySetting } from '../equipment/valve.ts'
import type { F0BoundaryVolumeId } from '../inventory/f2-types.ts'
import { controlNodeScanPeriodAtPin } from '../logic/inputs.ts'
import { steadySolve, type DampedNewtonSettings, type SteadinessRecord, type StartResidual } from '../network/init-f2.ts'
import type { ConnectedField, FieldWarning } from '../network/field.ts'
import { trialLongStepDefaults, type F2AdvanceReport } from '../network/integrator-f2.ts'
import type { SeparationChoice } from '../network/silvia/separation.ts'
import { massOf, type Segment, type SegmentBalance } from '../network/subsystem-f2.ts'
import type { HeldHeatEntry } from '../network/train/boundary.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import type { LoggedStateEntry, PresenceMismatch } from '../properties/uv.ts'
import type { ValidityEvent } from '../properties/validity.ts'
import { connectionInstanceOf, fieldFromConnectedPlatforms, type ConnectedFieldOptions, type PlatformInstance } from './field.ts'
import { unsupported } from '../unsupported.ts'
import type { CaseKeyResult } from './keys.ts'

type Item = { readonly itemId: string; readonly connectionKind: string; readonly from: { readonly plantId: string; readonly portId: string | readonly [string, string] }; readonly to: { readonly plantId: string; readonly portId: string | readonly [string, string] }; readonly parameters: Readonly<Record<string, unknown>> }
export interface Rc47PointInput { readonly platforms: ReadonlyArray<PlatformInstance>; readonly connections: ReadonlyArray<Item>; readonly alarmIds: ReadonlyArray<string>; readonly pointId: string }
export type Rc47Label = 'derived γ (W2-05)' | 'held-drop (W-17)' | 'direction-only (W2-16)'
export type Rc47Key = CaseKeyResult & { readonly label?: 'lead criterion (W2-01)'; readonly boundaryLimited?: true; readonly labels?: ReadonlyArray<Rc47Label> }
/** SE-R07: CPU of one phase of the point, timed alone. */
export interface Rc47Phase { readonly phase: 'start' | 'run' | 'steadySolve'; readonly simulated_s: number; readonly cpu_s: number }
export interface Rc47PointRun {
  readonly pointId: string; readonly keys: ReadonlyArray<Rc47Key>; readonly steadiness: SteadinessRecord; readonly start: StartResidual
  readonly run: { readonly simulated_s: number; readonly report: F2AdvanceReport }; readonly tableSha256: string; readonly boundary: ReadonlyArray<F0BoundaryVolumeId>
  readonly gammaStates: ReadonlyArray<{ readonly site: string; readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly moleFraction_mol_per_mol: ArrayLike<number>; readonly derived: number; readonly derivedMassRoute: number }>
  readonly gasMassFraction: ReadonlyArray<{ readonly linkId: string; readonly minimum: number; readonly maximum: number; readonly crossings: ReadonlyArray<{ readonly step: number; readonly t_s: number }> }>
  readonly openings: { readonly valveTag: string; readonly records: ReadonlyArray<{ readonly state: 'start' | 'run-max' | 'run-min' | 'steady'; readonly opening_fraction: number }> }
  readonly directionOnly: { readonly valveTag: string; readonly setting: DirectionOnlySetting; readonly reverseFlowBlocked: boolean; readonly switches: number }
  readonly presenceMismatches: ReadonlyArray<PresenceMismatch>
  /** D2-39: the accepted states the gate re-flashes (the steady solve's included). */
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  /** The point's settings, where they aren't those of the run (`settingsAt`). */
  readonly settings?: F2Settings | undefined
  /** The edges the run went on over (simplified settings); empty with the fine ones. */
  readonly warnings?: ReadonlyArray<FieldWarning> | undefined
  /** D2-31: each HY-4 link's branch held through init's start integration and its gas mass fraction range there. */
  readonly startIntegration: ReadonlyArray<StartBranchRecord>
  /** D2-29 (SE-R06): the F0 train's implied heat per node at the steady state, unevaluable nodes marked. */
  readonly impliedHeat: ReadonlyArray<HeldHeatEntry>
  readonly phases: ReadonlyArray<Rc47Phase>
  readonly diagnostics?: unknown
}

/** The keys RC-47 measures at every point: the four closures, and the phases lost from a balance (CDR, Run validity). */
export const rc47KeyNames = ['rc47FieldMassClosureError_fraction', 'rc47FieldEnergyClosureError_K', 'rc47SegmentMassClosureError_fraction', 'rc47SegmentEnergyClosureError_K', 'rc47PhaseDroppedFromBalance_count'] as const
/** A point a validity event stopped (start, run or steady solve): the case did not run there, so its keys are
 * absent with the event's reason (reasonId, volume, text), prefixed by an owner ruling's wording where one names it. */
export interface Rc47StoppedPoint {
  readonly pointId: string; readonly keys: ReadonlyArray<Rc47Key>
  readonly stopped: { readonly reasonId: string; readonly volumeId?: string; readonly detail: string; readonly reason: string }
}
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const stoppedPointOf = (pointId: string, event: ValidityEvent, ruling?: string): Rc47StoppedPoint => {
  const reason = `${ruling === undefined ? '' : `${ruling}: `}${event.message}`
  return {
    pointId, keys: rc47KeyNames.map(key => ({ key, status: 'absent', reason })),
    stopped: { reasonId: event.reasonId, ...(event.volumeId === undefined ? {} : { volumeId: event.volumeId }), detail: event.detail, reason },
  }
}

/** D2-07 (ii)'s window, the run before the steady solve (a lead value carried in the record, D2-03, REL). */
export const rc47PreRun_s = 60 // xbuild:literal lead value D2-07 (60 s window), carried in SteadinessRecord.preRun
const segments: ReadonlyArray<Segment> = ['cg-topsides', 'interfield-line', 'hub-inlet-train', 'silvia-train']
const tenth = 0.1 // xbuild:literal plan-RC-47 Settings: the plan's tenth rule (ε_N = 0.1 × min tolerance / inventories; ε_UV = 0.1 ε_N)
const uvIterations = 30 // xbuild:literal UV iteration cap (plan-RC-47 Settings)
/** Inner UV/PS solves at round-off (numerics): the open-ESDV link's √Δp amplifies a looser solve into a residual floor above ε_N. */
const flashTolerance = 1e-14 // xbuild:literal numerical: inner flash tolerance (relative), round-off
/** SE-R01: what each element's balance reads. The hub-inlet and Silvia-train balances (and the field's, through the F0
 * train's outflows) read 20PV5001's gas (an opening solved through derived γ, in series with the direction-only
 * 20NRV5001) and the held-drop liquid outlets 20LV5001/20LV2001. No closure key reads `MP p held (W2-23)` (D2-17: the
 * closure keys stay real checks) or the reference-referenced law (D2-24). The Carl-Gustaf and line elements read derived γ
 * only when a choke or end link of theirs ran on its gas branch (gas mass fraction at or above the HY-4 switch). */
const downstream: ReadonlyArray<Rc47Label> = ['derived γ (W2-05)', 'held-drop (W-17)', 'direction-only (W2-16)']
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const elementLabels = (element: Segment | 'field', gasBranch: ReadonlySet<Segment>): ReadonlyArray<Rc47Label> =>
  element === 'cg-topsides' || element === 'interfield-line' ? (gasBranch.has(element) ? ['derived γ (W2-05)'] : []) : downstream

/** A Run builds RF-1 at rf1: a connected field whose Carl-Gustaf producers are not RF-1's is a range end, refused by name. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const runPointOf = (parameters: ReadonlyArray<Readonly<Record<string, number>> | undefined>, rf1 = op01Rf1S2.get('carlGustafInstance').parameters.producers_count): 'rf1' =>
  parameters.some(p => (p?.producers_count ?? rf1) !== rf1) ? unsupported('case-RC-48 to RC-50 in a Run', 'a connected field at a template range end (a Run builds RF-1 at rf1)') : 'rf1'

/** The numerical settings of the connected field. `newton` and `flash` multiply the plan's limits, `step` is the longest step in
 * calm stretches (s), `blend` and `lowDrop` the links' widths (Pa), `halfLine` 1 halves the seabed's and the risers' cells,
 * `warn` 1 goes on with a warning at an edge (validity.ts, `warnedReasons`) instead of stopping. */
export type F2Settings = Partial<Readonly<Record<'newton' | 'flash' | 'step' | 'blend' | 'lowDrop' | 'halfLine' | 'warn', number>>>
/** `simplified` is the default (owner, SL-226); `fine` is the plan's: the whole line, its limits, no blend, 0.1 s steps, a stop at every edge. */
export const f2SettingsByName = {
  simplified: { newton: 100, flash: 10, blend: 500, step: 5, halfLine: 1, warn: 1 }, // xbuild:literal numerical settings, owner SL-226
  fine: {},
} as const satisfies Readonly<Record<string, F2Settings>>
export type F2SettingsName = keyof typeof f2SettingsByName
let chosen: F2Settings = f2SettingsByName.simplified
/** For every connected field built after it in this process. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const useF2Settings = (settings: F2SettingsName | F2Settings): void => { chosen = typeof settings === 'string' ? f2SettingsByName[settings] : settings }
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const f2SettingsInUse = (): { readonly name: F2SettingsName | 'other'; readonly settings: F2Settings } =>
  ({ name: (Object.keys(f2SettingsByName) as F2SettingsName[]).find(k => f2SettingsByName[k] === chosen) ?? 'other', settings: chosen })

/** plan-RC-47 Settings: the line's cells, the integrator's Newton and the start's (and steady solve's) damped Newton. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const rc47Settings = (trial: F2Settings = chosen) => {
  const { cells: planned } = lineClosureInputs, half = (n: number) => Math.max(1, Math.round(n / (trial.halfLine === 1 ? 2 : 1))) // xbuild:literal numerical: half as many
  const cells = { ...planned, riserCarlGustaf: half(planned.riserCarlGustaf), seabed: half(planned.seabed), riserSilvia: half(planned.riserSilvia) }, n = Object.values(cells).reduce((a, b) => a + b, 0)
  const tolerance = (tenth * Math.min(...(['rc47FieldMassClosureTolerance_fraction', 'rc47FieldEnergyClosureTolerance_K', 'rc47SegmentMassClosureTolerance_fraction', 'rc47SegmentEnergyClosureTolerance_K'] as const).map(k => op01S2Gates.get(k)))) / (n + 1) // plan-RC-47 Settings: the tenth rule over the largest segment's inventories
  const newton = { tolerance: tolerance * (trial.newton ?? 1), ...(trial.newton === undefined ? {} : { strict: tolerance }), maxIterations: 4, contractionLimit: 0.5 } // xbuild:literal numerical settings (plan-RC-47 Settings)
  const start = { ...newton, maxIterations: 50, minimumDamping_fraction: 2 ** -6, preIntegration_s: lineClosureInputs.steadyPreIntegration_s } // xbuild:literal numerical settings (plan-RC-47 Settings)
  return { cells, newton, start }
}
/** The settings chosen, with the whole line at RC-48's point: on the half line the start's solver finds no state there. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const settingsAt = (pointId: string): F2Settings => { const { halfLine, ...whole } = chosen; return pointId === 'RC-48' && halfLine === 1 ? whole : chosen }
/** The connected field at a point with plan-RC-47's numerical settings: the case's run and the Run's runtime build it alike. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const connectedFieldAt = (input: Rc47PointInput, held: { readonly producers?: number; readonly connections: ReadonlyArray<Item>; readonly online?: ReadonlyArray<boolean>; readonly mpPressureHeld?: true; readonly separation?: SeparationChoice | undefined } = input) => {
  const trial = settingsAt(input.pointId), { cells, newton, start } = rc47Settings(trial)
  setTrialLowDropLimit(trial.lowDrop)
  const table = loadPropertyTableS2(), scanPeriod_s = controlNodeScanPeriodAtPin()
  const options: ConnectedFieldOptions = {
    alarmIds: input.alarmIds, propertyTable: table, pointId: input.pointId, cells, start, producers: held.producers, online: held.online, mpPressureHeld: held.mpPressureHeld, separation: held.separation, goOnWithWarnings: trial.warn === 1, donorBlend_Pa: trial.blend,
    integrator: { scanPeriod_s, stepsPerScan: 2, newton, ...(trial.step === undefined ? {} : { trialLongStep: { maximum_s: trial.step, ...trialLongStepDefaults } }) }, flash: { tolerance: flashTolerance * (trial.flash ?? 1), maxIterations: uvIterations },
  }
  return { field: fieldFromConnectedPlatforms(input.platforms, held.connections.map(c => connectionInstanceOf(c)), options), options }
}

/** The point's held parameters: a template case sets its own parameter to the range end it names; all else is RF-1's. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const heldAtPoint = (pointId: string, connections: ReadonlyArray<Item>): { readonly producers?: number; readonly connections: ReadonlyArray<Item> } => {
  if (pointId === 'rf1') return { connections }
  const tc = one(op01TemplateParametersS2.get('templateCases') as ReadonlyArray<{ caseId: string; parameter: string; end: 'min' | 'max' }>, c => c.caseId === pointId, `op01-template-parameters-s2#templateCases[caseId=${pointId}]`)
  const value = (op01TemplateParametersS2.get(tc.parameter as never) as readonly [number, number])[tc.end === 'min' ? 0 : 1]
  if (tc.parameter === 'carlGustafProducersRange_count') return { producers: value, connections }
  if (tc.parameter === 'pipelineRouteLengthRange_m') return { connections: connections.map(c => (c.connectionKind === 'multiphase-pipeline' ? { ...c, parameters: { ...c.parameters, routeLength_m: value } } : c)) }
  throw new Error(`unsupported: template case ${pointId} holds ${tc.parameter}, not built in RC-47`)
}

/** The closure of each segment and of the field from the balance at the steady state. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const closure = (balance: SegmentBalance): ReadonlyArray<{ readonly element: Segment | 'field'; readonly mass_fraction: number; readonly energy_K: number }> =>
  [...segments, 'field' as const].map(element => {
    const into = (f: SegmentBalance['flows'][number]) => (element === 'field' ? f.from === 'outside' : f.to === element)
    const outOf = (f: SegmentBalance['flows'][number]) => (element === 'field' ? f.to === 'outside' : f.from === element)
    const ins = balance.flows.filter(f => into(f) && !outOf(f)), outs = balance.flows.filter(f => outOf(f) && !into(f))
    const sum = (fs: typeof ins, g: (f: typeof ins[number]) => number) => fs.reduce((s, f) => s + g(f), 0)
    const mIn = sum(ins, f => massOf(f.flow)), cp = sum(ins, f => f.heatCapacity_W_per_K ?? Number.NaN)
    const Q = balance.heats.filter(h => element === 'field' || h.segment === element).reduce((s, h) => s + h.W, 0)
    return { element, mass_fraction: Math.abs(sum(outs, f => massOf(f.flow)) - mIn) / mIn, energy_K: Math.abs(sum(outs, f => f.flow.enthalpy_W) - sum(ins, f => f.flow.enthalpy_W) - Q) / cp }
  })

/** RC-47's measurement on a running field without moving it (a Run's query, LB-10): the D2-07 (i) steady solve from the
 * field's state and the closure there, as runRc47Point takes them, inside `field.preserve`: every part's held state,
 * the F0 hold, the check element, the law records and the UV warm-start guesses are put back bit for bit, and nothing is
 * logged as accepted (a query is read-only and changes no later step). */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
export const runningFieldClosure = (field: Pick<ConnectedField, 'system' | 'balance' | 'preserve'>, start: DampedNewtonSettings = rc47Settings().start) => field.preserve(() => {
  const steady = steadySolve(field.system, field.system.state(), start)
  return { steadiness: steady.record, closure: closure(field.balance(steady.start.y0, Float64Array.from(steady.start.openings, o => o.opening_fraction))) }
})

/** RC-47 at `input.pointId`. */
// spec: model/reference-cases.md#rc-47-field-and-segment-closure
// spec: model/reference-cases.md#gate-keys-per-case
export const runRc47Point = (input: Rc47PointInput, cpu_s: () => number): Rc47PointRun => {
  const { pointId } = input, held = heldAtPoint(pointId, input.connections)
  const timed = <T>(run: () => T): readonly [T, number] => { const cpu0 = cpu_s(), out = run(); return [out, cpu_s() - cpu0] }
  const [{ field, options }, startCpu] = timed(() => connectedFieldAt(input, held))
  const { start, integrator: { newton, scanPeriod_s } } = options
  const silvia = field.parts.find(p => p.steady.valveRecords !== undefined)!.steady
  const pv = field.start.openings.find(o => o.valveTag === 'OP01.S.20PV5001')!.opening_fraction
  const before = field.system.state()
  const [report, runCpu] = timed(() => field.advance(rc47PreRun_s))
  const after = field.system.state()
  const maxRelativeChange = after.reduce((m, v, i) => (before[i] === 0 ? m : Math.max(m, Math.abs(v / before[i]! - 1))), 0)
  const [steady, steadyCpu] = timed(() => steadySolve(field.system, after, start))
  const u = Float64Array.from(steady.start.openings, o => o.opening_fraction)
  const items = closure(field.balance(steady.start.y0, u))
  const records = silvia.valveRecords!()
  const line = held.connections.find(c => c.connectionKind === 'multiphase-pipeline')
  const partSegment = new Map<string, Segment>(line === undefined ? [] : [[line.from.plantId, 'cg-topsides'], [line.itemId, 'interfield-line']])
  const gasBranch = new Set(field.parts.flatMap(p => (p.steady.lawRecords().some(r => r.maxGasMassFraction >= hy4GasMassFractionSwitch) && partSegment.has(p.id) ? [partSegment.get(p.id)!] : [])))
  const dropped = field.droppedPhases()
  const key = (name: string, pick: (i: typeof items[number]) => number, which: (e: string) => boolean): Rc47Key => {
    const chosen = items.filter(i => which(i.element))
    const elements = chosen.map(i => ({ element: i.element, fieldLifePoint: pointId, error: pick(i) }))
    const labels = [...new Set(chosen.flatMap(i => elementLabels(i.element, gasBranch)))]
    return { key: name, status: 'measured', value: Math.max(...elements.map(e => e.error)), elements, label: 'lead criterion (W2-01)', boundaryLimited: true, ...(labels.length > 0 ? { labels } : {}) }
  }
  return {
    pointId, ...(settingsAt(pointId) === f2SettingsInUse().settings ? {} : { settings: settingsAt(pointId) }), tableSha256: options.propertyTable.sha256, presenceMismatches: field.presenceMismatches(), loggedStates: field.loggedStates(), warnings: field.warnings(), startIntegration: field.parts.flatMap(p => p.steady.startRecords?.() ?? []), boundary: ['OP01.S.20VA002', 'OP01.S.27VG001'], start: field.start.residual,
    keys: [
      key('rc47FieldMassClosureError_fraction', i => i.mass_fraction, e => e === 'field'), key('rc47FieldEnergyClosureError_K', i => i.energy_K, e => e === 'field'),
      key('rc47SegmentMassClosureError_fraction', i => i.mass_fraction, e => e !== 'field'), key('rc47SegmentEnergyClosureError_K', i => i.energy_K, e => e !== 'field'),
      { key: 'rc47PhaseDroppedFromBalance_count', status: 'measured', value: dropped.length, elements: [{ element: dropped.length === 0 ? 'field' : dropped.join(', '), fieldLifePoint: pointId, error: dropped.length }] },
    ],
    steadiness: { ...steady.record, preRun: { duration_s: rc47PreRun_s, maxRelativeChange } } as SteadinessRecord,
    run: { simulated_s: rc47PreRun_s, report },
    phases: [{ phase: 'start', simulated_s: options.start.preIntegration_s, cpu_s: startCpu }, { phase: 'run', simulated_s: rc47PreRun_s, cpu_s: runCpu }, { phase: 'steadySolve', simulated_s: 0, cpu_s: steadyCpu }],
    impliedHeat: records.f0HeatLog,
    gammaStates: field.parts.flatMap(p => p.steady.gammaStates()).map(g => ({ site: g.site, volumeId: g.volumeId, pressure_Pa: g.pressure_Pa, temperature_K: g.temperature_K, moleFraction_mol_per_mol: g.gasMoleFraction, derived: g.derivedGamma, derivedMassRoute: g.derivedGammaMassRoute })),
    gasMassFraction: field.parts.flatMap(p => p.steady.lawRecords()).map(r => ({ linkId: r.linkId, minimum: r.minGasMassFraction, maximum: r.maxGasMassFraction, crossings: r.crossings.map(c => ({ step: c.step, t_s: c.step * scanPeriod_s })) })),
    openings: { valveTag: 'OP01.S.20PV5001', records: [{ state: 'start', opening_fraction: pv }, { state: 'run-max', opening_fraction: records.opening.runMax }, { state: 'run-min', opening_fraction: records.opening.runMin }, { state: 'steady', opening_fraction: steady.start.openings.find(o => o.valveTag === 'OP01.S.20PV5001')!.opening_fraction }] },
    directionOnly: { valveTag: records.directionOnly.valveTag, setting: records.directionOnly.setting as DirectionOnlySetting, reverseFlowBlocked: records.directionOnly.reverseBlocked, switches: records.directionOnly.switches },
    // NUM (SE-R07): the pre-run accepted the start state without iterating when newtonIterations is 0 (logged, not judged).
    diagnostics: { closure: items, settings: { newton, start, flash: options.flash, stepsPerScan: 2 }, heldDrops: records.heldDrops, mpGas_mol_per_s: records.mpGas_mol_per_s, steadyIterations: steady.start.residual.iterations, preRunIterated: report.diagnostics.newtonIterations > 0 },
  }
}
