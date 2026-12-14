// F2 parts of the connected field (NUM, case-RC-47 join): what every F2 platform and connection gives the field beyond
// its port interface (the steady solve's hooks, the pattern, the segment balance), shared helpers, and the
// Carl-Gustaf platform: the production manifold (one `manifold` inventory) fed by its producers through their chokes
// (algebraic wells, one travel state per choke), its port `prod-out` the manifold itself. Nothing crosses its port as a
// pressure or a rate: the connection's end link takes the manifold's live state.
import { one } from '../../blocks/reader.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01ProductionProfilesCg } from '../../blocks/op01-production-profiles-cg.ts'
import { chokeOf, chokeTravelDerivative, createLawMonitor, createStartBranches, type Choke, type StartBranchRecord } from '../equipment/choke.ts'
import { bracketedRoot } from '../equipment/drift.ts'
import { curveAt, wellAtPoint, wellChokeFlow, wellCurve, wellPoint, type WellPoint } from '../equipment/well.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../inventory/f2-types.ts'
import { f2InventoryStart, f2InventoryView } from '../inventory/inventory-f2.ts'
import type { PropertyFace } from '../properties/face.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { s2PropertyFace, streamFamilyOf, type PropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT, type FlashSettings, type FlashState } from '../properties/uv.ts'
import type { ConnectedPlatform, PortVolumeState } from './field.ts'
import type { OpeningTarget } from './init-f2.ts'
import type { HeldHeatEntry } from './train/boundary.ts'
import type { ProcessValues, SubnetworkPort } from './subsystem.ts'
import type { SafetyArming, SafetyNodeRecord } from '../logic/safety-node.ts'
import type { OnOffValveRecord } from '../equipment/on-off-valve.ts'
import { unsupported } from '../unsupported.ts'

/** The four RC-47 segments (`model/hot-reference.md` *Segments*); `outside` is beyond the field. */
export type Segment = 'cg-topsides' | 'interfield-line' | 'hub-inlet-train' | 'silvia-train'
/** One stream across a segment boundary at the last evaluation; `heatCapacity_W_per_K` (Σ ṁ^π c_p^π on the stream's
 * face) where it enters a segment, the energy keys' denominator. */
export interface SegmentFlow { readonly streamId: string; readonly from: Segment | 'outside'; readonly to: Segment | 'outside'; readonly flow: InventoryFlow; readonly heatCapacity_W_per_K?: number | undefined }
export interface SegmentHeat { readonly segment: Segment; readonly label: string; readonly W: number }
export interface SegmentBalance { readonly flows: ReadonlyArray<SegmentFlow>; readonly heats: ReadonlyArray<SegmentHeat> }
/** A rectangle of the local pattern: rows [r0, r1) read columns [c0, c1). */
export type PatternBlock = readonly [number, number, number, number]

/** What the field needs of an F2 part beyond its port interface (NUM addition, case-RC-47). Local indices throughout. */
export interface F2Steady {
  readonly openings: ReadonlyArray<{ readonly valveTag: string; readonly target: OpeningTarget }>
  /** Its opening rows at the last derivative evaluation. */
  readonly openingResidual: (r: Float64Array) => void
  readonly openingReads: ReadonlyArray<ReadonlyArray<number>>
  readonly startGuess: (pointId: string, y: Float64Array) => void
  /** At `pointId` from the start guess's states (called after `startGuess`); undefined: the running values. */
  readonly openingGuess: (pointId: string | undefined) => Float64Array
  readonly applyOpenings: (u: Float64Array) => void
  readonly rowOwner: (row: number) => string
  readonly scale: () => Float64Array
  readonly blocks: ReadonlyArray<PatternBlock>
  /** The local states a neighbour across a port reads (a port volume's slice; a connection end's cell and valve). */
  readonly ends: Readonly<Record<string, ReadonlyArray<readonly [number, number]>>>
  /** Phases, α^g and T (RC-52's window scale NRT, and its MP T log) per volume at the last evaluation. */
  readonly phaseState: () => ReadonlyArray<{ readonly volumeId: string; readonly phases: ReadonlyArray<'gas' | 'oil' | 'aqueous'>; readonly gasVolumeFraction: number; readonly lineCell: boolean; readonly temperature_K?: number | undefined }>
  readonly balance: () => SegmentBalance
  /** Valves whose travel sits at a stop at y (E-2, located in RC-53). */
  readonly endStops: (y: Float64Array) => ReadonlyArray<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }>
  /** After the start: held drops frozen, controllers started bumpless from the solved openings. */
  readonly started: (openings: ReadonlyArray<{ readonly valveTag: string; readonly opening_fraction: number }>, controllerOutputs: ReadonlyArray<{ readonly loopTag: string; readonly output_fraction: number }>) => void
  /** true: the steady residual (F0 solved inside f); false: integration (F0 crossings held between scans). */
  readonly setSteady: (steady: boolean) => void
  readonly lawRecords: () => ReturnType<ReturnType<typeof createLawMonitor>['report']>
  /** E-12 donor sides at the last evaluation, two per line face (empty off the line). */
  readonly donorSides: () => Int8Array
  /** The gas states whose derived γ the case compares with NeqSim (D2-13): site, volume, p, T, gas composition, γ. */
  readonly gammaStates: () => ReadonlyArray<GammaState>
  /** D2-14 records of a platform with the direction-only element (20PV5001's openings over the run, the element's state). */
  readonly valveRecords?: (() => ValveRecords) | undefined
  /** D2-31: init's start integration on or off (HY-4 links keep their t = 0 branch while on), and the links' records. */
  readonly startIntegration?: ((on: boolean) => void) | undefined
  readonly startRecords?: (() => ReadonlyArray<StartBranchRecord>) | undefined
  /** A connection's start states at its ends (the line: the manifold it was started from, `from`). */
  readonly startPorts?: (() => ReadonlyArray<{ readonly side: 'from' | 'to'; readonly state: Pick<FlashState, 'pressure_Pa' | 'temperature_K'> }>) | undefined
  /** A platform re-started at its port volume's state from the connection's start (after `startGuess`). */
  readonly startAtPort?: ((portId: string, state: Pick<FlashState, 'pressure_Pa' | 'temperature_K'>, y: Float64Array) => void) | undefined
  /** Everything a part holds between evaluations (views, UV warm-start guesses, demands, held F0 and check, law
   * records); the returned function puts it back bit for bit (`ConnectedField.preserve`: a read changes no later step). */
  readonly keep: () => () => void
  /** An accepted step's end (its last evaluation is at that state): discrete states held through a step update here
   * (Silvia: the F0 crossings' hold and the direction-only check, interfaces §1, §4; SE-04). */
  readonly accepted?: (() => void) | undefined
  /** RC-52's step (D2-42) at the current scan instant, on the part's local y: Carl-Gustaf's producers on or off line. */
  readonly step?: ((step: ProducerStep, y: Float64Array) => void) | undefined
  /** RC-52's end log (D2-42): each producer on line, its rate and target, choke regime and manifold-to-wellhead pressure ratio. */
  readonly wells?: (() => ReadonlyArray<{ readonly wellId: string; readonly rate_Sm3_per_s: number; readonly target_Sm3_per_s: number; readonly regime: string; readonly pressureRatio_fraction: number }>) | undefined
  /** interfaces-rc53: arm this part's safety nodes (`createPlatformSafety`) with `truth` (its own values and the
   * connections' `read`); its scan then runs them after the measurement sample. Records: nodes and on/off valves. */
  readonly arm?: ((arming: SafetyArming, truth: ProcessValues) => void) | undefined
  readonly safety?: (() => { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }) | undefined
}
/** RC-52 (D2-42, OQ-52-3 (a)): the producer slots on line from the step on, an instantaneous change at t = 0⁺. */
export interface ProducerStep { readonly kind: 'producers'; readonly online: ReadonlyArray<boolean> }
export interface ValveRecords {
  readonly opening: { readonly valveTag: string; readonly runMin: number; readonly runMax: number; readonly now: number }
  readonly directionOnly: { readonly valveTag: string; readonly label: string; readonly setting: { readonly reopen_Pa: number; readonly label: string }; readonly open: boolean; readonly switches: number; readonly reverseBlocked: boolean }
  readonly mpGas_mol_per_s: number
  readonly heldDrops: Readonly<Record<string, number>>
  /** D2-29: the F0 per-node implied-heat log at the last F0 solve. */
  readonly f0HeatLog: ReadonlyArray<HeldHeatEntry>
}
/** `derivedGamma` on the one molar basis (NUM-03); `derivedGammaMassRoute` the earlier mixed basis, both reported in
 * the NeqSim comparison until CR-37 (the comparison's pass rests on `derivedGamma`). */
export interface GammaState { readonly site: string; readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly gasMoleFraction: ReadonlyArray<number>; readonly derivedGamma: number; readonly derivedGammaMassRoute: number }
export type F2Platform = ConnectedPlatform & { readonly steady: F2Steady }

/** Field-wide row scales (plan-RC-47 Settings): N rows by the point's field inflow, U rows by Σ ṁ c_p × 1 K. */
export interface F2Scales { readonly inflow_mol_per_s: number; readonly heatCapacity_W_per_K: number }
export interface F2Context { readonly table: PropertyTableS2; readonly pointId: string; readonly flash: FlashSettings; readonly scales: F2Scales }

// spec: basis/fluid-characterisation.md#component-set-and-index-order
export const components = (): ReadonlyArray<string> => op01FluidBasis.get('components')
const faces = new WeakMap<PropertyTableS2, Map<string, PropertyFace>>()
/** The S2 face of a volume, one per table and volume. */
// spec: model/phase-properties.md#stream-families
export const faceOf = (table: PropertyTableS2, volumeId: string): PropertyFace => {
  const byId = faces.get(table) ?? new Map<string, PropertyFace>()
  faces.set(table, byId)
  return byId.get(volumeId) ?? (byId.set(volumeId, s2PropertyFace(table, components(), volumeId)), byId.get(volumeId)!)
}
/** D2-28: the face an outlet stream of `volumeId` is read on: its own family where streamFamilies names it, else the volume's. */
// spec: model/phase-properties.md#stream-families
export const streamFaceOf = (table: PropertyTableS2, volumeId: string, streamId: string): PropertyFace => {
  const family = streamFamilyOf(streamId)
  if (family === undefined) return faceOf(table, volumeId)
  const byId = faces.get(table) ?? new Map<string, PropertyFace>(), key = `${volumeId}|${family}`
  faces.set(table, byId)
  return byId.get(key) ?? (byId.set(key, s2PropertyFace(table, components(), volumeId, family)), byId.get(key)!)
}
type FieldStream = { readonly streamId: string; readonly tag: string; readonly pointId: string; readonly massFlow_kg_per_s: number; readonly pressure_Pa: number; readonly temperature_K: number; readonly moleFraction_mol_per_mol: ReadonlyArray<number> }
// spec: model/hot-reference.md#hot-reference-point-and-field-life-points
export const fieldStream = (streamId: string, pointId: string): FieldStream =>
  one(op01FieldHotReference.get('fieldStreams') as ReadonlyArray<FieldStream>, s => s.streamId === streamId && s.pointId === pointId, `op01-field-hot-reference#fieldStreams[streamId=${streamId},pointId=${pointId}]`)
/** Component flows, mol/s, of a stream given by mass flow and mole fractions. */
// spec: basis/fluid-characterisation.md#component-set-and-index-order
export const molesOf = (massFlow_kg_per_s: number, z: ReadonlyArray<number>): Float64Array => {
  const M = molarMassesAtPin()
  const mass = z.reduce((sum, x, i) => sum + x * M[i]!, 0)
  return Float64Array.from(z, x => (x * massFlow_kg_per_s) / mass)
}
const ions = new Set(['Na+', 'Cl-'])
/** Mass flow, kg/s, NaCl left out (the closure's mass, plan-RC-47). */
// spec: basis/fluid-characterisation.md#component-set-and-index-order
export const massOf = (flow: InventoryFlow): number => {
  const M = molarMassesAtPin(), names = components()
  return flow.component_mol_per_s.reduce((sum, n, i) => (ions.has(names[i]!) ? sum : sum + n * M[i]!), 0)
}
/** Σ ṁ^π c_p^π, W/K, of `massFlow` at a state's phase split: c_p of each phase from ∂h/∂T on the face (`heatCapacityAt`). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const heatCapacityFlow = (face: PropertyFace, state: Pick<FlashState, 'pressure_Pa' | 'temperature_K' | 'phases'>, massFlow_kg_per_s: number): number => {
  const mass = state.phases.reduce((sum, p) => sum + p.moles * p.molarMass_kg_per_mol, 0)
  return state.phases.reduce((sum, p) => sum + (massFlow_kg_per_s * p.moles * p.molarMass_kg_per_mol / mass) * face.heatCapacityAt(p.phase, state.pressure_Pa, state.temperature_K).cp_J_per_kg_K, 0)
}
/** A flow scaled to `rate` mol/s at the composition and molar enthalpy of `state`'s mixture (a no-slip draw). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const negate = (flow: InventoryFlow): InventoryFlow => ({ component_mol_per_s: flow.component_mol_per_s.map(v => -v), enthalpy_W: -flow.enthalpy_W })
/** A valve with one travel state: the full-stroke rate limit with the positioner's linear zone (choke.ts). The law reads
 * only the tag, the stroke time and the positioner time constant. */
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const travelValve = (tag: string, row: Readonly<Record<string, unknown>>): Choke => {
  if (row.strokeTimeOpen_s !== row.strokeTimeClose_s || typeof row.strokeTimeOpen_s !== 'number' || typeof row.positionerTimeConstant_s !== 'number') throw new Error(`unsupported: ${tag} strokes differ or are absent`)
  return { tag, strokeTime_s: row.strokeTimeOpen_s, positionerTimeConstant_s: row.positionerTimeConstant_s } as unknown as Choke
}
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const travelStops = (tags: ReadonlyArray<string>, offsets: ReadonlyArray<number>, y: Float64Array): Array<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }> =>
  tags.flatMap((valveTag, k): Array<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }> => (y[offsets[k]!]! <= 0 ? [{ valveTag, stop: 'closed' }] : y[offsets[k]!]! >= 1 ? [{ valveTag, stop: 'open' }] : []))
/** Root of `excess(h)` on (0, 1]; an opening guess (a start guess only; the solve moves it). */
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const openingRoot = (excess: (h: number) => number, what: string): number => {
  const h = bracketedRoot(excess, Number.EPSILON, 1, Number.EPSILON)
  return h ?? unsupported('a later case (an opening past full travel)', `an opening in (0, 1] that passes the hot-reference flow of ${what}`)
}
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const portStateOf = (plantId: string, portId: string, view: F2InventoryView): PortVolumeState => ({ plantId, portId, volumeId: view.volumeId, state: view.state })
const unbuiltWrite = (plantId: string) => ({ ok: false as const, reasonId: 'unknown-target' as const, message: `${plantId}: no operator write is built at F2 in RC-47` })
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const f2Idle = (plantId: string) => ({
  write: () => unbuiltWrite(plantId),
  checkpoint: () => { throw new Error('unsupported: the F2 checkpoint is built in RC-40 (with the reused iteration matrix)') },
})

/** Carl-Gustaf at F2: `producers` wells `OP01.CG.P<nn>` on the manifold, each resolved at the point by `wellAtPoint`
 * (raises where a slot does not resolve). Openings: each choke of a producer on line at the start closes its rate at
 * `op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s`. `online` (RC-52, D2-42; all when not given): a
 * producer off line has no source and keeps its travel (its demand held, so travel stays put); one brought on line by
 * `step` takes P01's travel and demand at that instant. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const createCarlGustafF2 = (config: { readonly plantId: string; readonly ports: ReadonlyArray<SubnetworkPort>; readonly producers: number; readonly online?: ReadonlyArray<boolean> | undefined }, context: F2Context): F2Platform => {
  const { plantId, producers } = config, { table, pointId, flash, scales } = context
  if (!(Number.isInteger(producers) && producers > 0)) throw new Error(`unsupported: ${producers} producers on ${plantId}`)
  const manifold = op01CgTreesChokes.get('productionManifold') as { readonly tag: string; readonly internalVolume_m3: number }
  const nc = components().length
  const wells = Array.from({ length: producers }, (_, k) => wellAtPoint(`OP01.CG.P${String(k + 1).padStart(2, '0')}`, pointId))
  const chokes = wells.map(w => chokeOf(w.chokeTag))
  const onLine = (flags: ReadonlyArray<boolean>) => (flags.length === producers && flags[0] === true ? flags.flatMap((on, k) => (on ? [k] : [])) : unsupported('a later case', `on-line flags ${flags.join(',')} for ${producers} producers on ${plantId} (P01 stays on line: its travel is the one copied)`))
  const steered = onLine(config.online ?? wells.map(() => true)) // the start's producers: their openings are solved at t = 0
  let active = steered
  const layout = f2StateLayout([{ volumeId: manifold.tag, kind: 'manifold', nc, volume_m3: manifold.internalVolume_m3 }], [], chokes.map(c => ({ valveTag: c.tag, positioner: false })))
  const inventory = layout.inventories[0]!, travelAt = layout.valves.map(v => v.offset)
  const curve = wellCurve(wells[0]!, faceOf(table, 'OP01.CG.tree-to-choke'), chokes[0]!, flash) // one curve: every producer carries the point's wellstream
  if (chokes.some(c => c.pressureDropRatioFactor_fraction !== chokes[0]!.pressureDropRatioFactor_fraction)) throw new Error(`unsupported: chokes of ${plantId} with different x_T`)
  if (wells.some(w => w.moleFraction_mol_per_mol.some((x, i) => x !== wells[0]!.moleFraction_mol_per_mol[i]))) throw new Error(`unsupported: producers of ${plantId} with different wellstreams`)
  const target = op01ProductionProfilesCg.get('plateauGasRatePerWell_Sm3_per_s')
  const face = faceOf(table, manifold.tag), wellFace = faceOf(table, 'OP01.CG.tree-to-choke')
  const monitor = createLawMonitor(), branches = createStartBranches()
  const prodOut = config.ports.find(p => p.portId === 'prod-out') ?? unsupportedPort(plantId, 'prod-out')
  const outlet = fieldStream('cg-manifold-outlet', pointId)
  /** The manifold at (p, T) with the wellstream, and each choke at the opening that passes the target rate there. */
  const start = (s: Pick<FlashState, 'pressure_Pa' | 'temperature_K'>, y: Float64Array) => {
    f2InventoryStart(inventory, face, { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: outlet.moleFraction_mol_per_mol }, y)
    guess = { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K }
    // The opening that passes the target rate with the wellhead at the target's curve state (only its points read).
    const excess = (w: typeof wells[number], k: number) => (h: number) => wellChokeFlow(curve, chokes[k]!, h, target, s.pressure_Pa).massFlow_kg_per_s - target * w.massPerStandardVolume_kg_per_Sm3
    demands = Float64Array.from(wells, (w, k) => openingRoot(excess(w, k), chokes[k]!.tag))
    travelAt.forEach((o, k) => { y[o] = demands[k]! })
  }
  let view: F2InventoryView | undefined, points: ReadonlyArray<WellPoint> = [], demands = new Float64Array(producers), guess = { pressure_Pa: NaN, temperature_K: NaN }, scans = 0, held = new Float64Array(layout.size)
  const evaluate = (y: Float64Array) => {
    view = f2InventoryView(inventory, y, face, guess, flash)
    guess = { pressure_Pa: view.state.pressure_Pa, temperature_K: view.state.temperature_K }
    points = active.map(k => wellPoint(wells[k]!, curve, chokes[k]!, y[travelAt[k]!]!, view!.state, gmf => branches.branchOf(chokes[k]!.tag, gmf)))
  }
  const portDerivative = (_: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => {
    if (view === undefined) evaluate(y)
    const link = inflows.get(prodOut.portId) ?? unsupportedPort(plantId, prodOut.portId)
    f2InventoryDerivative(inventory, [...points.map(p => p.flow), link], dy)
    chokes.forEach((c, k) => { dy[travelAt[k]!] = chokeTravelDerivative(c, demands[k]!, y[travelAt[k]!]!) })
  }
  const steady: F2Steady = {
    openings: steered.map(k => ({ valveTag: wells[k]!.chokeTag, target: { kind: 'well-rate', wellId: wells[k]!.wellId, ref: 'op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s' } })),
    openingResidual: r => steered.forEach((k, j) => { r[j] = ((points[active.indexOf(k)] ?? unsupported('a later case', `the steady solve after ${wells[k]!.wellId} went off line`)).rate_Sm3_per_s - target) / target }),
    openingReads: steered.map(k => [...Array.from({ length: nc + 1 }, (_, i) => inventory.offset + i), travelAt[k]!]),
    startGuess: (point, y) => start(fieldStream('cg-manifold-outlet', point), y),
    startAtPort: (portId, state, y) => { if (portId !== prodOut.portId) unsupportedPort(plantId, portId); start(state, y) },
    openingGuess: () => Float64Array.from(steered, k => demands[k]!),
    applyOpenings: u => { demands = Float64Array.from(demands); steered.forEach((k, j) => { demands[k] = u[j]! }) },
    rowOwner: row => (row < nc ? `${manifold.tag}.N[${row}]` : row === nc ? `${manifold.tag}.U` : `${chokes[travelAt.indexOf(row)]!.tag}.h`),
    scale: () => Float64Array.from({ length: layout.size }, (_, i) => (i < nc ? scales.inflow_mol_per_s : i === nc ? scales.heatCapacity_W_per_K : 1 / chokes[travelAt.indexOf(i)]!.strokeTime_s)),
    blocks: [[0, nc + 1, 0, layout.size], ...travelAt.map(o => [o, o + 1, o, o + 1] as const)],
    ends: { [prodOut.portId]: [[0, nc + 1]] },
    phaseState: () => (view === undefined ? [] : [{ volumeId: manifold.tag, phases: view.state.phases.map(p => p.phase), gasVolumeFraction: view.state.gasVolumeFraction, lineCell: false, temperature_K: view.state.temperature_K }]),
    balance: () => ({
      flows: points.map(p => ({ streamId: `${p.wellId}-wellhead`, from: 'outside' as const, to: 'cg-topsides' as const, flow: p.flow,
        heatCapacity_W_per_K: heatCapacityFlow(wellFace, stateAtPT(wellFace, p.flow.component_mol_per_s, p.wellheadPressure_Pa, p.wellheadTemperature_K, false), massOf(p.flow)) })),
      heats: [],
    }),
    endStops: y => travelStops(chokes.map(c => c.tag), travelAt, y),
    started: () => {},
    setSteady: () => {},
    lawRecords: () => monitor.report(),
    startIntegration: on => branches.set(on),
    startRecords: () => branches.report(),
    donorSides: () => new Int8Array(0),
    keep: () => {
      const saved = { view, points, demands: Float64Array.from(demands), guess, held: Float64Array.from(held), scans, active }, restoreMonitor = monitor.keep()
      return () => { ({ view, points, guess, scans, active } = saved); demands = Float64Array.from(saved.demands); held = Float64Array.from(saved.held); restoreMonitor() }
    },
    // D2-42: on or off line at this instant; a producer brought on line takes P01's travel and demand (all producers
    // are identical on one curve, so P01's solved rf1 travel passes the plateau rate while the chokes stay critical).
    step: (s, y) => {
      const next = onLine(s.online)
      for (const k of next) if (!active.includes(k)) { y[travelAt[k]!] = y[travelAt[0]!]!; demands[k] = demands[0]! }
      active = next
    },
    wells: () => points.map(p => ({ wellId: p.wellId, rate_Sm3_per_s: p.rate_Sm3_per_s, target_Sm3_per_s: target, regime: p.regime, pressureRatio_fraction: view!.state.pressure_Pa / p.wellheadPressure_Pa })),
    gammaStates: () => points.map(p => gasGamma(`${chokes[wells.findIndex(w => w.wellId === p.wellId)]!.tag} inlet`, wellFace, stateAtPT(wellFace, p.flow.component_mol_per_s, p.wellheadPressure_Pa, p.wellheadTemperature_K, false))),
  }
  return {
    plantId, process: 'cg-wells-f2', ports: config.ports, size: layout.size, steady,
    state: () => Float64Array.from(held),
    setState: y => { held = Float64Array.from(y) },
    evaluate: (_, y) => { evaluate(y); points.forEach((p, j) => branches.record(chokes[active[j]!]!.tag, gasMassFractionAt(p))) },
    derivative: () => { throw new Error('unsupported: an F2 platform takes its derivative through portDerivative') },
    portVolume: portId => (portId === prodOut.portId && view !== undefined ? portStateOf(plantId, portId, view) : unsupportedPort(plantId, portId)),
    portDerivative,
    scan: () => { scans++; points.forEach((p, j) => monitor.record(chokes[active[j]!]!.tag, gasMassFractionAt(p), scans)) },
    values: { read: variableId => (variableId === `pressure.${manifold.tag}` && view !== undefined ? view.state.pressure_Pa : unsupportedPort(plantId, variableId)) },
    truth: () => ({ pressures_Pa: view === undefined ? {} : { [manifold.tag]: view.state.pressure_Pa }, values: [], loops: [], alarms: [] }),
    ...f2Idle(plantId),
  }
  /** The inlet gas mass fraction at the producer's point, linear in rate between the curve's points (as its other props). */
  function gasMassFractionAt(p: WellPoint): number { return curveAt(curve, p.rate_Sm3_per_s).gasMassFraction }
}
/** The gas phase of a state with the face's derived γ (D2-13, `derived γ (W2-05)`). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const gasGamma = (site: string, face: PropertyFace, state: Pick<FlashState, 'pressure_Pa' | 'temperature_K' | 'split'>): GammaState => {
  const j = state.split.phases.indexOf('gas')
  if (j < 0) unsupported('a later case (no gas at a γ site)', site)
  const x = state.split.moles[j]!, total = x.reduce((a, b) => a + b, 0), g = face.gasGammaAt(state.pressure_Pa, state.temperature_K)
  return { site, volumeId: face.volumeId, pressure_Pa: state.pressure_Pa, temperature_K: state.temperature_K, gasMoleFraction: Array.from(x, v => v / total), derivedGamma: g.gamma, derivedGammaMassRoute: g.gammaMassRoute }
}
/** Row scales at the point (plan-RC-47 Settings): the field's inflow (the producers' wellstream and Silvia's own feed)
 * in mol/s, and its Σ ṁ c_p in W/K, each inlet on its face at its state. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const f2Scales = (table: PropertyTableS2, pointId: string, producers: number, feed: { readonly moles: Float64Array; readonly face: PropertyFace; readonly state: FlashState }): F2Scales => {
  const wellhead = fieldStream('cg-wellhead', pointId), tree = faceOf(table, 'OP01.CG.tree-to-choke')
  const n = molesOf(wellhead.massFlow_kg_per_s, wellhead.moleFraction_mol_per_mol)
  const sum = (v: Float64Array) => v.reduce((a, b) => a + b, 0)
  const wells = heatCapacityFlow(tree, stateAtPT(tree, n, wellhead.pressure_Pa, wellhead.temperature_K, false), wellhead.massFlow_kg_per_s)
  const feedMass = massOf({ component_mol_per_s: feed.moles, enthalpy_W: 0 })
  return { inflow_mol_per_s: producers * sum(n) + sum(feed.moles), heatCapacity_W_per_K: producers * wells + heatCapacityFlow(feed.face, feed.state, feedMass) }
}
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const unsupportedPort = (plantId: string, what: string): never => unsupported(`a later case (${plantId} at F2)`, `${what} (or a read before its first evaluation)`)
