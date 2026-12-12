// RC-47 in the headless case runner (LB, wire-rc47): compiles the connected RF-1 scenario through the pack's codec,
// runs each point through kernel/case/rc47.ts (NUM: fieldFromConnectedPlatforms, the 60 s scan run, the D2-07 steady
// solve, the closure keys), and assembles the S2 receipt fields: keys over the points, perf with Newton iterations and
// Jacobian refreshes, the F0 boundary, steadiness per point, the γ states for calc/rc47-s2-run/gamma_check.py (D2-13),
// the HY-4 switch record (D2-15) and 20PV5001's openings and direction-only check (D2-14).
// The seam `RunRc47Point` is LB's (interfaces.md §10 declares none for rc47.ts); kernel/case/rc47.ts is expected to
// export `runRc47Point` of this type. Until it does, the case is refused by name; tests pass a double.
import { existsSync } from 'node:fs'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { lineClosureInputsMeta } from '../blocks/line-closure-inputs.ts'
import { op01FluidBasis } from '../blocks/op01-fluid-basis.ts'
import { op01PropertyMethodS2 } from '../blocks/op01-property-method-s2.ts'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { propertyDerivationBasis, propertyDerivationBasisMeta } from '../blocks/property-derivation-basis.ts'
import { openingFlagAbove as flagAbove, type CaseReceipt } from '../gates/receipt.ts'
import type { PlatformInstance } from '../kernel/case/field.ts'
import type { CaseKeyResult } from '../kernel/case/keys.ts'
import { hy4GasMassFractionSwitch } from '../kernel/equipment/choke.ts'
import type { DirectionOnlySetting } from '../kernel/equipment/valve.ts'
import type { F0BoundaryVolumeId } from '../kernel/inventory/f2-types.ts'
import type { SteadinessRecord, StartResidual } from '../kernel/network/init-f2.ts'
import type { F2AdvanceReport } from '../kernel/network/integrator-f2.ts'
import { fieldConnectionOf, petroleumObjectData } from '../scenario/connections.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { petroleumConfigSchema } from '../scenario/model.ts'

export const rc47ScenarioPath = new URL('../kernel/case/rf1-s2-case.json', import.meta.url).pathname
/** The points RC-47 runs (model/reference-cases.md, RC-47 Points); `--point` picks them, rf1 when not given. */
export const rc47Points = ['rf1', 'RC-48', 'RC-49', 'RC-50'] as const

/** A connection item with its block references read to values (scenario `fieldConnectionOf`). */
export type Rc47Connection = ReturnType<typeof fieldConnectionOf>
export interface Rc47PointInput {
  readonly platforms: ReadonlyArray<PlatformInstance>
  readonly connections: ReadonlyArray<Rc47Connection>
  readonly alarmIds: ReadonlyArray<string>
  readonly pointId: string
}
/** An rc47 key at one point: elements per segment item with `fieldLifePoint` = the point, and its receipt labels. */
export type Rc47Key = CaseKeyResult & { readonly label?: 'lead criterion (W2-01)'; readonly boundaryLimited?: true; readonly labels?: ReadonlyArray<string> }
/** One RC-47 point as kernel/case/rc47.ts returns it. */
export interface Rc47PointRun {
  readonly pointId: string
  readonly keys: ReadonlyArray<Rc47Key>
  readonly steadiness: SteadinessRecord
  readonly start: StartResidual
  /** The scan run before the steady solve: simulated time and the integrator's report (F2 diagnostics). */
  readonly run: { readonly simulated_s: number; readonly report: F2AdvanceReport }
  /** sha256 of the S2 table the field's faces read. */
  readonly tableSha256: string
  readonly boundary: ReadonlyArray<F0BoundaryVolumeId>
  /** Gas-phase states γ was derived at (CG chokes, 20PV5001, the MP link), composition over op01-fluid-basis#components. */
  readonly gammaStates: ReadonlyArray<{ readonly site: string; readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly moleFraction_mol_per_mol: ArrayLike<number>; readonly derived: number }>
  /** Per multiphase link: the gas mass fraction's range and each crossing of the HY-4 switch (D2-15). */
  readonly gasMassFraction: ReadonlyArray<{ readonly linkId: string; readonly minimum: number; readonly maximum: number; readonly crossings: ReadonlyArray<{ readonly step: number; readonly t_s: number }> }>
  readonly openings: { readonly valveTag: string; readonly records: ReadonlyArray<{ readonly state: 'start' | 'run-max' | 'run-min' | 'steady'; readonly opening_fraction: number }> }
  readonly directionOnly: { readonly valveTag: string; readonly setting: DirectionOnlySetting; readonly reverseFlowBlocked: boolean; readonly switches: number }
  /** D2-27/D2-30: the presence-mismatch log of the point's run (kernel/properties/uv.ts). */
  readonly presenceMismatches: ReadonlyArray<{ readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly phases: ReadonlyArray<{ readonly phase: 'gas' | 'oil' | 'aqueous'; readonly split: 'present' | 'absent'; readonly table: 'present' | 'absent'; readonly beta: number }>; readonly evaluations: number }>
  /** D2-31: each HY-4 link's branch held in init's start integration and its gas mass fraction range there. */
  readonly startIntegration: ReadonlyArray<{ readonly linkId: string; readonly branch: 'iec-gas-capped' | 'hy4-hem-subcritical'; readonly minimum: number; readonly maximum: number; readonly crossedSwitch: boolean }>
  readonly diagnostics?: unknown
}
export type RunRc47Point = (input: Rc47PointInput) => Rc47PointRun

/** kernel/case/rc47.ts's `runRc47Point`, or the named refusal while NUM's module is not there. */
export const loadRc47Kernel = async (): Promise<RunRc47Point> => {
  // A variable specifier, so the type check does not need the module before NUM writes it; an error inside it propagates.
  const module = new URL('../kernel/case/rc47.ts', import.meta.url).pathname
  const loaded = existsSync(module) ? await import(module) as { runRc47Point?: RunRc47Point } : undefined
  if (typeof loaded?.runRc47Point !== 'function') throw new Error('unsupported: case-RC-47 (kernel/case/rc47.ts runRc47Point is not built)')
  return loaded.runRc47Point
}

/** The connected scenario through the codec: platform instances and physics-or-declared connection items. */
export const compileRc47 = async (scenario: { items: unknown[]; config: unknown }): Promise<Omit<Rc47PointInput, 'pointId'> & { readonly waivers: unknown[] }> => {
  const at = new Date(0).toISOString()
  const objects: OperationalObject[] = []
  const context = { at, packConfigs: { petroleum: scenario.config } } as unknown as PackScenarioExpansionContext
  // In the scenario's order (platforms first), each item seeing the objects expanded before it (a connection reads both ends).
  for (const item of scenario.items) objects.push(...(await petroleumScenarioSupport.expandItem(item as never, { ...context, objects })).objects)
  petroleumScenarioSupport.validateInitialObjects!(objects, scenario.config, at as never, [])
  const data = objects.map(object => ({ id: object.id, ...petroleumObjectData(object.packData) }))
  const platforms = data.flatMap(d => (d.kind === 'platform' ? [{ plantId: d.id, process: d.data.process, ports: d.data.ports }] : []))
  const connections = data.flatMap(d => (d.kind === 'connection' ? [fieldConnectionOf(d.data)] : []))
  const waivers = data.flatMap(d => (d.kind === 'platform' ? d.data.fieldCheck.waived : []))
  return { platforms, connections, alarmIds: petroleumConfigSchema.parse(scenario.config).alarmIds, waivers }
}

const maxOf = (values: ReadonlyArray<number>): number => values.reduce((a, b) => Math.max(a, b), 0)

/** The rc47 keys over the points: elements joined, the value the largest element, labels as the kernel gave them; a
 * key absent at a point stays absent (with every point's reason). */
export const rc47KeysOver = (runs: ReadonlyArray<Rc47PointRun>): CaseReceipt['keys'] => {
  const names = [...new Set(runs.flatMap(run => run.keys.map(k => k.key)))]
  return names.map(key => {
    const perPoint = runs.map(run => ({ pointId: run.pointId, k: run.keys.find(k => k.key === key) }))
    const absent = perPoint.filter(p => p.k?.status !== 'measured')
    if (absent.length > 0) return { key, status: 'absent' as const, reason: absent.map(p => `${p.pointId}: ${p.k?.status === 'absent' ? p.k.reason : 'not measured'}`).join('; ') }
    const measured = perPoint.map(p => p.k as Extract<Rc47Key, { status: 'measured' }>)
    const elements = measured.flatMap(k => k.elements.map(e => ({ ...e })))
    const labels = [...new Set(measured.flatMap(k => k.labels ?? []))]
    return {
      key, status: 'measured' as const, value: maxOf(elements.map(e => e.error)), elements,
      ...(measured.some(k => k.label !== undefined) ? { label: 'lead criterion (W2-01)' as const } : {}),
      ...(measured.some(k => k.boundaryLimited === true) ? { boundaryLimited: true as const } : {}),
      ...(labels.length > 0 ? { labels: labels as NonNullable<Extract<CaseReceipt['keys'][number], { status: 'measured' }>['labels']> } : {}),
    }
  })
}

/** The S2 receipt fields of an RC-47 run over its points (everything but case, pin, commit, pages and commands). */
export const rc47ReceiptFields = (runs: ReadonlyArray<Rc47PointRun>, wall_s: ReadonlyArray<number>, cpu_s: ReadonlyArray<number>) => {
  const sum = (f: (run: Rc47PointRun, k: number) => number) => runs.reduce((total, run, k) => total + f(run, k), 0)
  const nodes = [...new Set(runs.flatMap(run => run.boundary))]
  const reasons: Record<F0BoundaryVolumeId, 'flow across the F0 boundary at 20VA002' | 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)'> = { 'OP01.S.20VA002': 'flow across the F0 boundary at 20VA002', 'OP01.S.27VG001': 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)' }
  return {
    fidelity: 'F2',
    keys: rc47KeysOver(runs),
    perf: {
      simulated_s: sum(run => run.run.simulated_s), wall_s: sum((_, k) => wall_s[k]!), cpu_s: sum((_, k) => cpu_s[k]!),
      scans: sum(run => run.run.report.scans), restarts: sum(run => run.run.report.restarts),
      newtonIterations: sum(run => run.run.report.diagnostics.newtonIterations),
      jacobianRefreshes: sum(run => { const r = run.run.report.diagnostics.refreshes; return r.newtonFailed + r.rateDegraded + r.event }),
    },
    ...(nodes.length > 0 ? { boundary: { fidelity: 'F0' as const, nodes: nodes.map(volumeId => ({ volumeId, reason: reasons[volumeId] })) } } : {}),
    ...(runs.length === 1 ? { steadiness: runs[0]!.steadiness, start: runs[0]!.start } : {}),
    points: runs.map(run => ({ pointId: run.pointId, steadiness: run.steadiness, start: run.start })),
    gammaStates: {
      label: 'derived γ (W2-05)' as const, components: [...op01FluidBasis.require('components', 'the component order of the γ states') as ReadonlyArray<string>],
      upperBound: { value: propertyDerivationBasis.gammaUpperBound.value, source: propertyDerivationBasis.gammaUpperBound.source }, output: 'gamma-check.json' as const,
      states: runs.flatMap(run => run.gammaStates.map(s => ({ site: s.site, pointId: run.pointId, volumeId: s.volumeId, pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, moleFraction_mol_per_mol: Array.from(s.moleFraction_mol_per_mol), derived: s.derived }))),
    },
    gasFractionSwitch: {
      threshold: hy4GasMassFractionSwitch, source: 'kernel/equipment/choke.ts hy4GasMassFractionSwitch (owner D2-15, model/hydraulics.md#hy-4-multiphase-choke, CR-42)',
      links: runs.flatMap(run => run.gasMassFraction.map(l => ({ linkId: l.linkId, pointId: run.pointId, minimum: l.minimum, maximum: l.maximum, crossings: l.crossings.map(c => ({ ...c })) }))),
    },
    openings: [...new Set(runs.map(run => run.openings.valveTag))].map(valveTag => ({
      valveTag, flagAbove,
      records: runs.flatMap(run => (run.openings.valveTag === valveTag ? run.openings.records.map(r => ({ pointId: run.pointId, ...r, flagged: r.opening_fraction > flagAbove.fraction })) : [])),
    })),
    directionOnly: {
      valveTag: runs[0]!.directionOnly.valveTag, label: 'direction-only (W2-16)' as const, setting: { ...runs[0]!.directionOnly.setting },
      points: runs.map(run => ({ pointId: run.pointId, reverseFlowBlocked: run.directionOnly.reverseFlowBlocked, switches: run.directionOnly.switches })),
    },
    startIntegration: { label: 'D2-31: HY-4 branch held at t = 0 in the start integration' as const, links: runs.flatMap(run => run.startIntegration.map(l => ({ pointId: run.pointId, ...l }))) },
    presenceMismatches: runs.flatMap(run => run.presenceMismatches.map(m => ({ pointId: run.pointId, ...m, phases: m.phases.map(x => ({ ...x })) }))),
    diagnostics: { points: runs.map((run, k) => ({ pointId: run.pointId, integrator: run.run.report.diagnostics, perf: { simulated_s: run.run.simulated_s, wall_s: wall_s[k], cpu_s: cpu_s[k], ...run.run.report }, kernel: run.diagnostics })) },
  }
}

/** The artefacts an RC-47 run reads besides the blocks (D-28, D2-09, D2-10): the S2 table with its owner page, the line
 * closure inputs and the γ bound's source, each by its sha256 at the pin. */
export const rc47Tables = (tableShas: ReadonlyArray<string>): Array<{ readonly page: string; readonly pageSha256: string }> => {
  if (tableShas.some(sha => sha !== phasePropertiesTableS2Meta.tableSha256)) throw new Error(`the RC-47 fields name property tables ${tableShas.join(', ')}, not the pin's ${phasePropertiesTableS2Meta.tableSha256}`)
  const hashed = [...lineClosureInputsMeta.sources, ...propertyDerivationBasisMeta.sources].flatMap(s => ('sha256' in s && s.sha256 !== undefined ? [{ page: s.file, pageSha256: s.sha256 }] : []))
  return [{ page: op01PropertyMethodS2.meta.page, pageSha256: op01PropertyMethodS2.meta.pageSha256 }, { page: phasePropertiesTableS2Meta.tablePath, pageSha256: phasePropertiesTableS2Meta.tableSha256 }, ...hashed]
}
