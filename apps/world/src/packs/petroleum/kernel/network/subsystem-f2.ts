// F2 parts of the connected field (NUM, case-RC-47 join): what every F2 platform and connection gives the field beyond
// its port interface (the steady solve's hooks, the pattern, the segment balance) and shared helpers. The Carl-Gustaf
// platform is in subsystem-f2-cg.ts (split for RC-14).
import type { LoadJump } from './silvia/part.ts'
import type { ValidityWarning } from '../properties/validity.ts'
import type { LinkDrop } from '../equipment/low-drop.ts'
import { one } from '../../blocks/reader.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { createLawMonitor, type Choke, type StartBranchRecord } from '../equipment/choke.ts'
import { bracketedRoot } from '../equipment/drift.ts'
import type { F2InventoryLayout, F2InventoryView, InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { s2PropertyFace, streamFamilyOf, type PropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT, type FlashSettings, type FlashState } from '../properties/uv.ts'
import type { ConnectedPlatform, PortVolumeState } from './field.ts'
import type { OpeningTarget } from './init-f2.ts'
import type { HeldHeatEntry } from './train/boundary.ts'
import type { ProcessValues } from './subsystem.ts'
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
  /** The part's inventories, whose component moles the integrator chooses the split's substances from (traces.ts). */
  readonly inventories?: ReadonlyArray<F2InventoryLayout> | undefined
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
  readonly phaseState: () => ReadonlyArray<{ readonly volumeId: string; readonly phases: ReadonlyArray<'gas' | 'oil' | 'aqueous'>; readonly gasVolumeFraction: number; readonly lineCell: boolean; readonly dry?: boolean; readonly temperature_K?: number | undefined }>
  readonly balance: () => SegmentBalance
  /** TRIAL (`trialLongStep`): evaluates only what the logic reads of a connection at a scan inside a long step; what else it
   * shows then stands as at the step's start. */
  readonly evaluateRead?: ((y: Float64Array) => void) | undefined
  /** Testing only (tools/field-run.ts): what the last derivative let across the edge of the part's inventories, but for its
   * port flows: into it positive, with the heat put in. */
  readonly crossing?: (() => { readonly flows: ReadonlyArray<InventoryFlow>; readonly heat_W: number }) | undefined
  /** At a scan, on the part's local y: puts a travel at the stop it reaches (E-2, `travelAtScan`). A valve at rest shut
   * passes nothing until the next scan at which it has left the stop. A connection gets its ends' valves, and puts the
   * flow at a face with a closed valve at 0. */
  readonly rest?: ((y: Float64Array, ends?: { readonly from: PortVolumeState; readonly to: PortVolumeState }) => void) | undefined
  /** Valves whose travel sits at a stop at y (E-2). */
  readonly endStops: (y: Float64Array) => ReadonlyArray<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }>
  /** After the start: held drops frozen, controllers started bumpless from the solved openings. */
  readonly started: (openings: ReadonlyArray<{ readonly valveTag: string; readonly opening_fraction: number }>, controllerOutputs: ReadonlyArray<{ readonly loopTag: string; readonly output_fraction: number }>) => void
  /** true: the steady residual (F0 solved inside f); false: integration (F0 crossings held between scans). */
  readonly setSteady: (steady: boolean) => void
  readonly lawRecords: () => ReturnType<ReturnType<typeof createLawMonitor>['report']>
  /** E-12 donor sides at the last evaluation, two per line face (empty off the line). */
  readonly donorSides: () => Int8Array
  /** The links that may reverse, each with its pressure difference at the last evaluation (CR-50; absent off the line). */
  readonly linkDrops?: (() => ReadonlyArray<LinkDrop>) | undefined
  /** The gas states whose derived γ the case compares with NeqSim (D2-13): site, volume, p, T, gas composition, γ. */
  readonly gammaStates: () => ReadonlyArray<GammaState>
  /** D2-14 records of a platform with the direction-only element (20PV5001's openings over the run, the element's state). */
  readonly valveRecords?: (() => ValveRecords) | undefined
  /** TRIAL (the integrator's `trialLongStep`): what the part's logic and on/off valves stand at, where `safety` doesn't say. */
  readonly discrete?: (() => { readonly state: string; readonly moving: boolean }) | undefined
  /** Edges a part met and went on over in the scans since the last call: a part that steps in its scan has no accepted step. */
  readonly warnings?: (() => ReadonlyArray<ValidityWarning>) | undefined
  /** Where the last load found another pressure or level than the saved one from the same mass (parts of another version). */
  readonly loadJumps?: (() => ReadonlyArray<LoadJump>) | undefined
  /** TRIAL (`trialLongStep`): each limit the part's alarms and shutdown nodes read, with the variable's true value now. */
  readonly distances?: (() => ReadonlyArray<LimitDistance>) | undefined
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
  /** Saved states (testing only, field.ts `saveState`): all a part carries from one scan to the next beyond y and what its
   * start gives again. `loadState` comes after `arm`, with the part's `setState` done. */
  readonly saveState?: (() => unknown) | undefined
  readonly loadState?: ((saved: never) => void) | undefined
  /** An accepted step's end (its last evaluation is at that state): discrete states held through a step update here
   * (Silvia: the F0 crossings' hold and the direction-only check, interfaces §1, §4; SE-04; armed, D2-66's MP hold
   * switch at the step's end `t_s`). */
  readonly accepted?: ((t_s: number) => void) | undefined
  /** RC-52's step (D2-42) at the current scan instant, on the part's local y: Carl-Gustaf's producers on or off line. */
  readonly step?: ((step: ProducerStep, y: Float64Array) => void) | undefined
  /** RC-52's end log (D2-42): each producer on line, its rate and target, choke regime and manifold-to-wellhead pressure ratio. */
  readonly wells?: (() => ReadonlyArray<{ readonly wellId: string; readonly rate_Sm3_per_s: number; readonly target_Sm3_per_s: number; readonly regime: string; readonly pressureRatio_fraction: number }>) | undefined
  /** The truth this platform's transmitters read (its own values and the connections'), given once at the start: `scan`
   * samples it, armed or not. `hand`: the valves of a connection that this platform's operator sets by hand. */
  readonly observe?: ((truth: ProcessValues, hand: ReadonlyArray<HandValve>) => void) | undefined
  /** interfaces-rc53: arm this part's safety nodes (`createPlatformSafety`) with `truth` (its own values and the
   * connections' `read`); its scan then runs them after the measurement sample. Records: nodes and on/off valves. */
  readonly arm?: ((arming: SafetyArming, truth: ProcessValues) => void) | undefined
  readonly safety?: (() => { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }) | undefined
  /** Armed Carl-Gustaf (plan-RC-14): each producer's smallest criticality margin x − x_cap over the scans, and the
   * first scan at which it was ≤ 0 (lost: flagged, W2-39 evidence). */
  readonly criticality?: (() => ReadonlyArray<{ readonly wellId: string; readonly minimum_fraction: number; readonly lost_s?: number | undefined }>) | undefined
}
/** A limit and the value it is compared with, both in the variable's unit. */
export interface LimitDistance { readonly variableId: string; readonly value: number; readonly limit: number }
/** A valve inside a connection, operated from the platform at its `to` end (the inlet choke 20HV5001 is the line's tail):
 * its travel at the last scan, and `move`, the opening it is sent to from this scan on. */
export interface HandValve { readonly valveTag: string; readonly itemId: string; readonly travel: () => number; readonly move: (opening_fraction: number) => void }
/** RC-52 (D2-42, OQ-52-3 (a)): the producer slots on line from the step on, an instantaneous change at t = 0⁺. */
export interface ProducerStep { readonly kind: 'producers'; readonly online: ReadonlyArray<boolean> }
export interface ValveRecords {
  readonly opening: { readonly valveTag: string; readonly runMin: number; readonly runMax: number; readonly now: number }
  readonly directionOnly: { readonly valveTag: string; readonly label: string; readonly setting: { readonly reopen_Pa: number; readonly label: string }; readonly open: boolean; readonly switches: number; readonly reverseBlocked: boolean }
  readonly mpGas_mol_per_s: number
  readonly heldDrops: Readonly<Record<string, number>>
  /** D2-29: the F0 per-node implied-heat log at the last F0 solve. */
  readonly f0HeatLog: ReadonlyArray<HeldHeatEntry>
  /** Armed runs (Q-PLAN53-5 (a)): 20LV5001's largest held-drop flow while 20XV5001 is open, against the page's capacity. */
  readonly condensateOutlet?: { readonly valveTag: string; readonly label: 'held-drop (W-17)'; readonly capacity_m3_per_s: number; readonly max_m3_per_s: number } | undefined
  /** Armed runs (D2-66, Q-RC53-HOLD): the direction-only MP hold's mode now, its switches, the highest p while floating,
   * and whether the 20VA002 PAHH row could be evaluated on the floating p. */
  readonly mpHold?: MpHoldRecord | undefined
}
export interface MpHoldRecord {
  readonly label: 'MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)'
  readonly boundaryLimited: true
  readonly setPoint_Pa: number
  readonly mode: 'held' | 'floating'
  readonly switches: ReadonlyArray<{ readonly t_s: number; readonly direction: 'held-to-floating' | 'floating-to-held'; readonly pressure_Pa: number; readonly rate_mol_per_s: number }>
  readonly floatingMax_Pa?: number | undefined
  readonly pahh: string
}
/** `derivedGamma` on the one molar basis (NUM-03); `derivedGammaMassRoute` the earlier mixed basis, both reported in
 * the NeqSim comparison until CR-37 (the comparison's pass rests on `derivedGamma`). */
export interface GammaState { readonly site: string; readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly gasMoleFraction: ReadonlyArray<number>; readonly derivedGamma: number; readonly derivedGammaMassRoute: number }
export type F2Platform = ConnectedPlatform & { readonly steady: F2Steady }

/** Field-wide row scales (plan-RC-47 Settings): N rows by the point's field inflow, U rows by Σ ṁ c_p × 1 K. */
export interface F2Scales { readonly inflow_mol_per_s: number; readonly heatCapacity_W_per_K: number }
export interface F2Context { readonly table: PropertyTableS2; readonly pointId: string; readonly flash: FlashSettings; readonly scales: F2Scales; /** The width within which a line's end link carries both sides' fluid at once; none: the page's law. */ readonly donorBlend_Pa?: number | undefined }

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
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const f2Idle = (plantId: string) => ({
  checkpoint: () => { throw new Error('unsupported: an F2 platform is saved with its whole field (field.ts `restorePoint`)') },
})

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
