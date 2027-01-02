// RC-47 in the headless case runner (LB, wire-rc47): compiles the connected RF-1 scenario through the pack's codec,
// runs each point through kernel/case/rc47.ts (NUM: fieldFromConnectedPlatforms, the 60 s scan run, the D2-07 steady
// solve, the closure keys), and assembles the S2 receipt fields: keys over the points, perf with Newton iterations,
// Jacobian refreshes and each phase's CPU (integratorBudget from the run alone, SE-R07), the F0 boundary, steadiness per
// point, the γ states for calc/rc47-s2-run/gamma_check.py (D2-13), the HY-4 switch record (D2-15), 20PV5001's openings
// and direction-only check (D2-14) and the F0 implied-heat log (D2-29).
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { lineClosureInputsMeta } from '../blocks/line-closure-inputs.ts'
import { op01FluidBasis } from '../blocks/op01-fluid-basis.ts'
import { op01PropertyMethodS2 } from '../blocks/op01-property-method-s2.ts'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { propertyDerivationBasis, propertyDerivationBasisMeta } from '../blocks/property-derivation-basis.ts'
import { openingFlagAbove as flagAbove, type CaseReceipt } from '../gates/receipt.ts'
import type { FieldWarning } from '../kernel/network/field.ts'
import { stoppedPointOf, type Rc47Key, type Rc47PointInput, type Rc47PointRun, type Rc47StoppedPoint } from '../kernel/case/rc47.ts'
import { hy4GasMassFractionSwitch } from '../kernel/equipment/choke.ts'
import type { ValidityEvent } from '../kernel/properties/validity.ts'
import type { F0BoundaryVolumeId } from '../kernel/inventory/f2-types.ts'
import { fieldConnectionOf, petroleumObjectData } from '../scenario/connections.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { petroleumConfigSchema } from '../scenario/model.ts'

export const rc47ScenarioPath = new URL('../kernel/case/rf1-s2-case.json', import.meta.url).pathname
/** The points RC-47 runs (model/reference-cases.md, RC-47 Points); `--point` picks them, rf1 when not given. */
export const rc47Points = ['rf1', 'RC-48', 'RC-49', 'RC-50'] as const

/** kernel/case/rc47.ts `runRc47Point`: a point with the process CPU clock its phases are timed on. */
export type RunRc47Point = (input: Rc47PointInput, cpu_s: () => number) => Rc47PointRun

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

/** FA-01 (closed, OE-15 l. 490): the receipt note on the line's draw composition, as lane K words it. */
export const rc47Notes = ['FA-01: the arrival cell holdup is no-slip by construction (OE-15): its only outflow is the 20HV5001 link, which draws the cell\'s in-situ mixture, so at steady state the cell holds the throughput\'s composition and the link delivers the flowing composition exactly (line-start test).'] as const

/** Owner rulings that name a point's validity stop: the wording leads the absent keys' reason (D2-34). */
export const rc47StopRulings: ReadonlyArray<{ readonly pointId: string; readonly reasonId: string; readonly volumeId: string; readonly ruling: string }> = [
  { pointId: 'RC-49', reasonId: 'layer-lost', volumeId: 'OP01.S.20VA002', ruling: 'E-6 layer-lost at 20VA002 (hot reference has no aqueous inflow at RC-49; W2-31; owner D2-34)' },
]
/** A point a validity event stopped, its keys absent with the event's reason and the ruling's wording where one names it. */
export const rc47Stopped = (pointId: string, event: ValidityEvent): Rc47StoppedPoint =>
  stoppedPointOf(pointId, event, rc47StopRulings.find(r => r.pointId === pointId && r.reasonId === event.reasonId && r.volumeId === event.volumeId)?.ruling)
/** D2-39: the receipt's `loggedStates` over the points (absent when no point logged one). */
export const loggedStatesOver = (runs: ReadonlyArray<Pick<Rc47PointRun, 'pointId' | 'loggedStates'>>) => {
  const states = runs.flatMap(run => run.loggedStates.map(s => ({ pointId: run.pointId, volumeId: s.volumeId, familyId: s.familyId, pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, moleFraction_mol_per_mol: [...s.moleFraction_mol_per_mol], split: s.split.map(x => ({ ...x })), evaluations: s.evaluations, ...(s.sampledAt_s === undefined ? {} : { sampledAt_s: s.sampledAt_s }) })))
  return states.length === 0 ? {} : { loggedStates: { label: 'logged runtime states (D2-39)' as const, components: [...op01FluidBasis.require('components', 'the component order of the logged states') as ReadonlyArray<string>], output: 'presence-check.json' as const, states } }
}
/** A run's edges gone over (validity.ts, `warnedReasons`), for a receipt's diagnostics; nothing where it met none. */
export const warned = (run: { readonly warnings?: ReadonlyArray<FieldWarning> | undefined }) => ((run.warnings ?? []).length > 0 ? { warnings: run.warnings } : {})
/** A key that reads a part under a warning isn't measured, and nothing here knows which key reads which part: with any
 * warning in the case, none of its keys counts. */
export const measuredKeys = (keys: CaseReceipt['keys'], runs: ReadonlyArray<object>): CaseReceipt['keys'] => {
  const met = runs.flatMap(run => (run as { readonly warnings?: ReadonlyArray<FieldWarning> | undefined }).warnings ?? [])
  return met.length === 0 ? keys : keys.map(({ key }) => ({ key, status: 'absent' as const, reason: `not measured: the run went on over ${[...new Set(met.map(w => `${w.reasonId} at ${w.place ?? w.volumeId}`))].join(', ')}` }))
}
const ran = (run: Rc47PointRun | Rc47StoppedPoint): run is Rc47PointRun => !('stopped' in run)

const maxOf = (values: ReadonlyArray<number>): number => values.reduce((a, b) => Math.max(a, b), 0)

/** The rc47 keys over the points: elements joined, the value the largest element, labels as the kernel gave them; a
 * key absent at a point stays absent (with every point's reason). */
export const rc47KeysOver = (runs: ReadonlyArray<Pick<Rc47PointRun, 'pointId' | 'keys'>>): CaseReceipt['keys'] => {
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

/** The S2 receipt fields of an RC-47 run over its points (everything but case, pin, commit, pages and commands). A
 * stopped point gives its absent keys and its stop only: no perf, γ, point or log rows. */
export const rc47ReceiptFields = (all: ReadonlyArray<Rc47PointRun | Rc47StoppedPoint>, allWall_s: ReadonlyArray<number>, allCpu_s: ReadonlyArray<number>) => {
  const kept = all.flatMap((run, k) => (ran(run) ? [k] : []))
  const runs = kept.map(k => all[k] as Rc47PointRun), wall_s = kept.map(k => allWall_s[k]!), cpu_s = kept.map(k => allCpu_s[k]!)
  const stopped = all.filter((run): run is Rc47StoppedPoint => !ran(run))
  const sum = (f: (run: Rc47PointRun, k: number) => number) => runs.reduce((total, run, k) => total + f(run, k), 0)
  const budget = sum(run => run.phases.find(p => p.phase === 'run')!.simulated_s)
  const nodes = [...new Set(runs.flatMap(run => run.boundary))]
  const reasons: Record<F0BoundaryVolumeId, 'flow across the F0 boundary at 20VA002' | 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)'> = { 'OP01.S.20VA002': 'flow across the F0 boundary at 20VA002', 'OP01.S.27VG001': 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)' }
  return {
    fidelity: 'F2',
    notes: [...rc47Notes],
    keys: measuredKeys(rc47KeysOver(all), runs),
    perf: {
      simulated_s: sum(run => run.run.simulated_s), wall_s: sum((_, k) => wall_s[k]!), cpu_s: sum((_, k) => cpu_s[k]!),
      scans: sum(run => run.run.report.scans), restarts: sum(run => run.run.report.restarts),
      newtonIterations: sum(run => run.run.report.diagnostics.newtonIterations),
      jacobianRefreshes: sum(run => { const r = run.run.report.diagnostics.refreshes; return r.newtonFailed + r.rateDegraded + r.event }),
      phases: runs.flatMap(run => run.phases.map(p => ({ pointId: run.pointId, ...p }))),
      ...(budget > 0 ? { integratorBudget_cpu_s_per_s: sum(run => run.phases.find(p => p.phase === 'run')!.cpu_s) / budget } : {}),
    },
    ...(nodes.length > 0 ? { boundary: { fidelity: 'F0' as const, nodes: nodes.map(volumeId => ({ volumeId, reason: reasons[volumeId] })) } } : {}),
    points: runs.map(run => ({ pointId: run.pointId, steadiness: run.steadiness, start: run.start, ...(run.settings === undefined ? {} : { settings: { ...run.settings } }) })),
    ...(stopped.length > 0 ? { stoppedPoints: stopped.map(run => ({ pointId: run.pointId, ...run.stopped })) } : {}),
    ...(runs.length === 0 ? {} : { gammaStates: {
      label: 'derived γ (W2-05)' as const, components: [...op01FluidBasis.require('components', 'the component order of the γ states') as ReadonlyArray<string>],
      upperBound: { value: propertyDerivationBasis.gammaUpperBound.value, source: propertyDerivationBasis.gammaUpperBound.source }, output: 'gamma-check.json' as const,
      states: runs.flatMap(run => run.gammaStates.map(s => ({ site: s.site, pointId: run.pointId, volumeId: s.volumeId, pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, moleFraction_mol_per_mol: Array.from(s.moleFraction_mol_per_mol), derived: s.derived, derivedMassRoute: s.derivedMassRoute }))),
    } }),
    gasFractionSwitch: {
      threshold: hy4GasMassFractionSwitch, source: 'kernel/equipment/choke.ts hy4GasMassFractionSwitch (owner D2-15, model/hydraulics.md#hy-4-multiphase-choke, CR-42)',
      links: runs.flatMap(run => run.gasMassFraction.map(l => ({ linkId: l.linkId, pointId: run.pointId, minimum: l.minimum, maximum: l.maximum, crossings: l.crossings.map(c => ({ ...c })) }))),
    },
    openings: [...new Set(runs.map(run => run.openings.valveTag))].map(valveTag => ({
      valveTag, flagAbove,
      records: runs.flatMap(run => (run.openings.valveTag === valveTag ? run.openings.records.map(r => ({ pointId: run.pointId, ...r, flagged: r.opening_fraction > flagAbove.fraction })) : [])),
    })),
    ...(runs.length === 0 ? {} : { directionOnly: {
      valveTag: runs[0]!.directionOnly.valveTag, label: 'direction-only (W2-16)' as const, setting: { ...runs[0]!.directionOnly.setting },
      points: runs.map(run => ({ pointId: run.pointId, reverseFlowBlocked: run.directionOnly.reverseFlowBlocked, switches: run.directionOnly.switches })),
    } }),
    startIntegration: { label: 'D2-31: HY-4 branch held at t = 0 in the start integration' as const, links: runs.flatMap(run => run.startIntegration.map(l => ({ pointId: run.pointId, ...l }))) },
    impliedHeat: { label: 'D2-29: F0 held-temperature implied heat per node' as const, nodes: runs.flatMap(run => run.impliedHeat.map(q => ('W' in q ? { pointId: run.pointId, nodeId: q.nodeId, W: q.W }
      : { pointId: run.pointId, nodeId: q.nodeId, status: q.status, streamId: q.streamId, reads: q.streamId.startsWith(`${q.nodeId}-`) ? 'outlet' as const : 'inflow' as const, reasonId: q.reasonId, detail: q.detail, pressure_Pa: q.pressure_Pa, temperature_K: q.temperature_K }))) },
    ...loggedStatesOver(runs),
    presenceMismatches: runs.flatMap(run => run.presenceMismatches.map(m => ({ pointId: run.pointId, ...m, phases: m.phases.map(x => ({ ...x })) }))),
    diagnostics: { points: runs.map((run, k) => ({ pointId: run.pointId, integrator: run.run.report.diagnostics, perf: { simulated_s: run.run.simulated_s, wall_s: wall_s[k], cpu_s: cpu_s[k], ...run.run.report }, kernel: run.diagnostics, ...warned(run) })), stopped: stopped.map(run => ({ pointId: run.pointId, wall_s: allWall_s[all.indexOf(run)], cpu_s: allCpu_s[all.indexOf(run)] })) },
  }
}

/** The artefacts an RC-47 run reads besides the blocks (D-28, D2-09, D2-10): the S2 table with its owner page, the line
 * closure inputs and the γ bound's source, each by its sha256 at the pin. */
export const rc47Tables = (tableShas: ReadonlyArray<string>): Array<{ readonly page: string; readonly pageSha256: string }> => {
  if (tableShas.some(sha => sha !== phasePropertiesTableS2Meta.tableSha256)) throw new Error(`the RC-47 fields name property tables ${tableShas.join(', ')}, not the pin's ${phasePropertiesTableS2Meta.tableSha256}`)
  const hashed = [...lineClosureInputsMeta.sources, ...propertyDerivationBasisMeta.sources].flatMap(s => ('sha256' in s && s.sha256 !== undefined ? [{ page: s.file, pageSha256: s.sha256 }] : []))
  return [{ page: op01PropertyMethodS2.meta.page, pageSha256: op01PropertyMethodS2.meta.pageSha256 }, { page: phasePropertiesTableS2Meta.tablePath, pageSha256: phasePropertiesTableS2Meta.tableSha256 }, ...hashed]
}
