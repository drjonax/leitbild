// A split node's K-value set and the outlets its phases leave by (NUM, code-kset-table; D-17). At F0 the node holds
// (p, T) at its hot-reference outlet streams of the feed's field-life point; the set is the table's at that state on the
// node's family face. Each outlet takes the table phases its hot-reference stream carries.
import type { TableFamily, TableLayout, TablePhase } from './table-reader.ts'
import { splitOnline, type Split } from './split.ts'
import { type StateKSet, tableKSet } from './k-table.ts'

/** The hot-reference fields of an outlet stream the node reads. */
export interface OutletStream {
  readonly streamId: string
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly vapourFraction_mol_per_mol: number
  readonly oilMassFlow_kg_per_s: number
  readonly aqueousMassFlow_kg_per_s: number
}

export interface NodeKSet {
  readonly kset: StateKSet
  /** Per outlet, in the order given, the table phases it takes. */
  readonly outletPhases: ReadonlyArray<ReadonlyArray<TablePhase>>
}

const liquids: ReadonlyArray<TablePhase> = ['oil', 'aqueous']

/** Gas outlet (vapour fraction 1) ← gas. A node's one liquid outlet ← oil and aqueous (a mixed liquid). Of two liquid
 * outlets each takes the liquids its hot-reference stream carries, and one carrying nothing at the point takes the
 * other liquid; anything but one outlet per liquid is refused. */
// spec: model/phase-properties.md#stream-families
export const outletPhases = (outlets: ReadonlyArray<OutletStream>): ReadonlyArray<ReadonlyArray<TablePhase>> => {
  const gas = outlets.filter(outlet => outlet.vapourFraction_mol_per_mol === 1)
  if (gas.length > 1) throw new Error(`unsupported: ${gas.length} gas outlets (${gas.map(outlet => outlet.streamId).join(', ')})`)
  const liquid = outlets.filter(outlet => !gas.includes(outlet))
  if (liquid.length > 2) throw new Error(`unsupported: ${liquid.length} liquid outlets`)
  const carries = liquid.map(outlet => liquids.filter(phase => (phase === 'oil' ? outlet.oilMassFlow_kg_per_s : outlet.aqueousMassFlow_kg_per_s) > 0))
  const taken = liquid.length === 1 ? [liquids] : carries.map((own, k) => (own.length > 0 ? own : liquids.filter(phase => !carries[1 - k]!.includes(phase))))
  if (liquid.length === 2 && (taken.flat().length !== 2 || new Set(taken.flat()).size !== 2)) {
    throw new Error(`unsupported: liquid outlets ${liquid.map(outlet => outlet.streamId).join(', ')} do not take oil and aqueous one each`)
  }
  return outlets.map(outlet => (gas.includes(outlet) ? ['gas'] : taken[liquid.indexOf(outlet)]!))
}

/** The node's K-value set at the (p, T) of its outlets (all must agree), on its family's face. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const nodeKSet = (family: TableFamily, grid: TableLayout['grid'], components: ReadonlyArray<string>, outlets: ReadonlyArray<OutletStream>): NodeKSet => {
  const [first, ...rest] = outlets
  if (first === undefined) throw new Error('a split node needs outlet streams')
  const other = rest.find(outlet => outlet.pressure_Pa !== first.pressure_Pa || outlet.temperature_K !== first.temperature_K)
  if (other !== undefined) throw new Error(`unsupported: outlets ${first.streamId} and ${other.streamId} disagree on (p, T): (${first.pressure_Pa}, ${first.temperature_K}) and (${other.pressure_Pa}, ${other.temperature_K})`)
  return { kset: tableKSet(family, grid, components, first.pressure_Pa, first.temperature_K), outletPhases: outletPhases(outlets) }
}

/** The online split of `feed` with the node's set, its phases summed into the outlets that take them. A phase with
 * moles that no outlet takes, or an ion in the feed with no aqueous phase in the split, is refused. */
// spec: model/phase-properties.md#online-phase-split
export const splitToOutlets = (feed: Float64Array, node: NodeKSet): Split => {
  const { kset } = node
  const stray = kset.ions.find(c => feed[c]! > 0 && !kset.carried.has(c))
  if (stray !== undefined) throw new Error(`unsupported: component ${stray} has no K-value and the aqueous phase is held in cell [${kset.cell.join(', ')}, ${kset.familyId}]`)
  // Ions the feed does not carry leave the carried map, so that an absent aqueous phase can leave the split.
  const carried = new Map([...kset.carried].filter(([c]) => feed[c]! > 0))
  const split = kset.phases.length === 1 ? whole(feed) : splitOnline(feed, { ...kset, carried })
  const amounts = new Float64Array(node.outletPhases.length)
  const moles = node.outletPhases.map(() => new Float64Array(feed.length))
  kset.phases.forEach((phase, j) => {
    const k = node.outletPhases.findIndex(taken => taken.includes(phase))
    const present = split.moles[j]!.some(value => value > 0)
    if (k < 0) {
      if (present) throw new Error(`unsupported: the split finds ${phase} present in cell [${kset.cell.join(', ')}, ${kset.familyId}] and no outlet takes it`)
      return
    }
    if (present) amounts[k]! += split.amounts[j]!
    split.moles[j]!.forEach((value, i) => { moles[k]![i]! += value })
  })
  return { amounts, moles, iterations: split.iterations }
}

const whole = (feed: Float64Array): Split => ({ amounts: Float64Array.of(feed.reduce((sum, value) => sum + value, 0)), moles: [Float64Array.from(feed)], iterations: 0 })
