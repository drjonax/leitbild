// A split node's phases and the outlets they leave by (NUM, code-kset-table; D-17; PRC-23 to PRC-25 at repin-3). The
// phases each outlet takes are a nozzle fact, the node's block routes; the hot-reference outlet streams are checked
// against the routes and give the F0 state (p, T) at which the node's K-value set is read.
import { familyOfVolume, type PropertyTable, type TableFamily, type TablePhase } from './table-reader.ts'
import { splitOnline, type Split } from './split.ts'
import { tableKSet, type StateKSet } from './k-table.ts'
import { assertFreezingRule } from './freezing.ts'
import { traceRule, type LeftOut } from './traces.ts'
import { inVolume } from './validity.ts'
import { unsupported } from '../unsupported.ts'

/** The hot-reference fields of an outlet stream the node reads. */
export interface OutletStream {
  readonly streamId: string
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly gasMassFlow_kg_per_s: number
  readonly oilMassFlow_kg_per_s: number
  readonly aqueousMassFlow_kg_per_s: number
}

/** A route out of a node (stage gasTo/oilTo/waterTo, scrubber gas/liquidTo) and the table phases it takes. */
export interface OutletRoute<T> {
  readonly phases: ReadonlyArray<TablePhase>
  readonly to: T
}

/** A vessel's property face (PRC-23): what F0 and F1 read of the table for one kernel volume. */
export interface VolumeFace {
  /** The kernel volume (its row in the table's layout.volumeFamilies). */
  readonly volumeId: string
  /** The table family face the volume reads. */
  readonly family: TableFamily
  /** The K-value set on the face at (p, T); a validity event it raises names the volume. */
  readonly ksetAt: (pressure_Pa: number, temperature_K: number) => StateKSet
  /** F0: ksetAt at the hot-reference outlets' (p, T), read once when the face is built. */
  readonly kset: StateKSet
}

/** The face of `volumeId` on `table`, its F0 set read at the (p, T) its hot-reference outlet streams share. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const volumeFace = (table: PropertyTable, components: ReadonlyArray<string>, volumeId: string, outlets: ReadonlyArray<OutletStream>): VolumeFace => {
  const family = familyOfVolume(table, volumeId)
  const ksetAt = (pressure_Pa: number, temperature_K: number) => inVolume(volumeId, () => tableKSet(family, table.layout.grid, components, pressure_Pa, temperature_K))
  const state = hotReferenceState(outlets)
  return { volumeId, family, ksetAt, kset: ksetAt(state.pressure_Pa, state.temperature_K) }
}

/** A vessel's liquid routes (stage oilTo/waterTo, scrubber liquidTo): one per named liquid outlet; the only one takes both liquids. */
// spec: model/phase-properties.md#stream-families
export const liquidRoutes = <T>(oilTo: T | undefined, waterTo: T | undefined): Array<OutletRoute<T>> => {
  const named = [['oil', oilTo], ['aqueous', waterTo]] as const
  const routes = named.flatMap(([phase, to]) => (to === undefined ? [] : [{ phases: [phase] as ReadonlyArray<TablePhase>, to }]))
  return routes.length === 1 ? [{ ...routes[0]!, phases: ['oil', 'aqueous'] }] : routes
}

/** What the F0 split of a node reads: its volume, its cached K-value set, the phases each outlet takes. */
export interface SplitOutlets {
  readonly volumeId: string
  readonly kset: StateKSet
  readonly outletPhases: ReadonlyArray<ReadonlyArray<TablePhase>>
}

/** A split's phases, in `kset.phases` order. */
export interface PhaseSplit extends Split {
  readonly phases: ReadonlyArray<TablePhase>
}

/** The phases a hot-reference stream carries. A phase below the rounding floor of the stream's mass flow (√ε of it, the
 * network solve's tolerance) is the reference flash's rounding, not a carried phase: 27VG001-liquid at early and late
 * life holds 1e-13 kg/s of gas in 0.2 kg/s. */
const carriedPhases = (outlet: OutletStream): ReadonlyArray<TablePhase> => {
  const flows: ReadonlyArray<readonly [TablePhase, number]> = [['gas', outlet.gasMassFlow_kg_per_s], ['oil', outlet.oilMassFlow_kg_per_s], ['aqueous', outlet.aqueousMassFlow_kg_per_s]]
  const floor = Math.sqrt(Number.EPSILON) * flows.reduce((sum, [, flow]) => sum + flow, 0)
  return flows.filter(([, flow]) => flow > floor).map(([phase]) => phase)
}

/** Each hot-reference outlet stream, in the order given, paired with the route that takes every phase it carries; an
 * outlet carrying nothing at the point takes the one route left. Refused: a stream carrying a phase no route takes,
 * two streams on one route, or streams and routes that do not pair one to one. */
// spec: model/phase-properties.md#stream-families
export const routeOutlets = <T>(outlets: ReadonlyArray<OutletStream>, routes: ReadonlyArray<OutletRoute<T>>): ReadonlyArray<OutletRoute<T>> => {
  const names = outlets.map(outlet => outlet.streamId).join(', ')
  if (outlets.length !== routes.length) throw new Error(`unsupported: ${outlets.length} outlet streams (${names}) for ${routes.length} routes`)
  const taken = outlets.map(outlet => {
    const carried = carriedPhases(outlet)
    if (carried.length === 0) return undefined
    const route = routes.find(candidate => carried.every(phase => candidate.phases.includes(phase)))
    if (route === undefined) throw new Error(`unsupported: ${outlet.streamId} carries ${carried.join(' and ')}, which no route of its node takes`)
    return route
  })
  const used = taken.filter(route => route !== undefined)
  if (new Set(used).size !== used.length) throw new Error(`unsupported: outlet streams ${names} share a route`)
  const left = routes.filter(route => !used.includes(route))
  if (left.length > 1) throw new Error(`unsupported: ${left.length} idle outlet streams of ${names} for as many routes`)
  return taken.map(route => route ?? left[0]!)
}

/** The node's F0 state: the (p, T) its hot-reference outlets share (all must agree). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const hotReferenceState = (outlets: ReadonlyArray<OutletStream>): { readonly pressure_Pa: number; readonly temperature_K: number } => {
  const [first, ...rest] = outlets
  if (first === undefined) throw new Error('a split node needs outlet streams')
  const other = rest.find(outlet => outlet.pressure_Pa !== first.pressure_Pa || outlet.temperature_K !== first.temperature_K)
  if (other !== undefined) throw new Error(`unsupported: outlets ${first.streamId} and ${other.streamId} disagree on (p, T): (${first.pressure_Pa}, ${first.temperature_K}) and (${other.pressure_Pa}, ${other.temperature_K})`)
  return { pressure_Pa: first.pressure_Pa, temperature_K: first.temperature_K }
}

/** The online split of `feed` with a state's set, per phase and before any outlet takes it (an F1 inventory draws its
 * outlets by valve). An ion in the feed with no aqueous phase in the split (the cell holds none; a D-8-absent aqueous
 * phase stays in the split, D2-70) is refused as unbuilt (`UnsupportedError`: the page gives no carrier, and the cell is no validity event; a
 * trial iterate backtracks, D2-33); a state the freezing rule catches raises (freezing.ts). A substance below the trace
 * limit is left out of the split and counted, sign included, with the phase that holds most moles (traces.ts): the ones
 * in `leftOut`, the time step's choice, or, without one, those below the limit in this feed; a negative amount of any
 * other (a trial iterate's) is counted the same way, never dropped. */
// spec: model/phase-properties.md#online-phase-split
export const splitPhases = (feed: Float64Array, kset: StateKSet, leftOut?: LeftOut): PhaseSplit => {
  const stray = kset.ions.find(c => feed[c]! > 0 && !kset.carried.has(c))
  if (stray !== undefined) unsupported('a later case (an ion with no aqueous phase; D2-27, Q-REBASE)', `component ${stray} has no K-value and no aqueous phase carries it in cell [${kset.cell.join(', ')}, ${kset.familyId}] (the cell holds no aqueous phase)`)
  // Ions the feed does not carry leave the carried map: only an ion in the feed holds the aqueous phase in the split.
  const carried = new Map([...kset.carried].filter(([c]) => feed[c]! > 0))
  const out = kset.phases.length === 1 ? [] : tracesIn(feed, kset, leftOut)
  const inSplit = out.length === 0 ? feed : Float64Array.from(feed)
  for (const i of out) inSplit[i] = 0
  const split = { phases: kset.phases, ...(kset.phases.length === 1 ? whole(feed) : splitOnline(inSplit, { ...kset, carried })) }
  if (out.length > 0) {
    let most = 0
    for (let j = 1; j < split.amounts.length; j++) if (split.amounts[j]! > split.amounts[most]!) most = j
    const water = split.phases.indexOf('aqueous')
    for (const i of out) {
      const j = kset.ions.includes(i) && water >= 0 && split.amounts[water]! > -feed[i]! ? water : most // a negative ion: the water phase, where there is one
      split.moles[j]![i]! += feed[i]!; split.amounts[j]! += feed[i]!
    }
  }
  assertFreezingRule(feed, kset, split)
  return split
}

/** The substances of `feed` that the split leaves out; of the ions only a negative amount, which no phase would count. */
const tracesIn = (feed: Float64Array, kset: StateKSet, leftOut: LeftOut | undefined): number[] => {
  const bar = leftOut === undefined ? traceRule().limit * feed.reduce((sum, value) => sum + value, 0) : 0
  const out: number[] = []
  for (let i = 0; i < feed.length; i++) {
    const n = feed[i]!
    if (n !== 0 && (n < 0 || (!kset.ions.includes(i) && (leftOut === undefined ? n < bar : leftOut[i] === 1)))) out.push(i)
  }
  return out
}

/** F0: the split of `feed` at the node's set, its phases summed into the outlets that take them. A phase with moles
 * that no outlet takes is refused; a validity event of the split is raised at the node's volume. */
// spec: model/phase-properties.md#online-phase-split
export const splitToOutlets = (feed: Float64Array, node: SplitOutlets): Split => {
  const { kset } = node
  const split = inVolume(node.volumeId, () => splitPhases(feed, kset))
  const amounts = new Float64Array(node.outletPhases.length)
  const moles = node.outletPhases.map(() => new Float64Array(feed.length))
  split.phases.forEach((phase, j) => {
    const k = node.outletPhases.findIndex(taken => taken.includes(phase))
    const present = split.moles[j]!.some(value => value > 0)
    if (k < 0) {
      if (present) unsupported('a later case (an outlet route for a split phase)', `the split finds ${phase} present in cell [${kset.cell.join(', ')}, ${kset.familyId}] and no outlet takes it`)
      return
    }
    if (present) amounts[k]! += split.amounts[j]!
    split.moles[j]!.forEach((value, i) => { moles[k]![i]! += value })
  })
  return { amounts, moles, iterations: split.iterations }
}

const whole = (feed: Float64Array): Split => ({ amounts: Float64Array.of(feed.reduce((sum, value) => sum + value, 0)), moles: [Float64Array.from(feed)], iterations: 0 })
