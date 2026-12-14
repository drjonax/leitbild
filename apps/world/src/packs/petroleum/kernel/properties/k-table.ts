// The per-state K-value set from the S1 property table (NUM, code-kset-table; D-17). A state reads the face of its
// volume's family: the cell of (p, T), ln K bilinear in (ln p, T) over its four corners, phases held in the cell left out
// of the split. Leaving the grid or entering a validity-event cell raises; nothing is clamped. Na+ and Cl- (in the
// component set, not in the table) are carried wholly by the aqueous phase.
import { assertNoNullCaloric, phaseBit, type TableFamily, type TableLayout, type TablePhase } from './table-reader.ts'
import type { KSet } from './k-set.ts'
import { ValidityEvent } from './validity.ts'
import { unsupported } from '../unsupported.ts'

/** A K-value set whose rows are table phases (`outletIds` are phase names), with the face and cell it was read from. */
export interface StateKSet extends KSet {
  readonly phases: ReadonlyArray<TablePhase>
  readonly familyId: string
  readonly cell: readonly [number, number]
  /** Components of the state with no K-value in the table (the ions), in component-set index. */
  readonly ions: ReadonlyArray<number>
  /** The state's temperature, and whether a corner of its cell carries a `belowFreezingAqueous` tag (freezing.ts). */
  readonly temperature_K: number
  readonly belowFreezingAqueousCorner: boolean
  /** Component-set index of water; undefined where the set has none. */
  readonly water: number | undefined
}

const tablePhases: ReadonlyArray<TablePhase> = ['gas', 'oil', 'aqueous']

/** Lower index of the grid interval holding x; a value on the top node lies in the last interval. Outside: raises. */
const interval = (grid: ReadonlyArray<number>, x: number, what: string): number => {
  const last = grid.length - 1
  if (!(x >= grid[0]! && x <= grid[last]!)) throw new ValidityEvent('outside-table', `${what} ${x} outside the table grid [${grid[0]}, ${grid[last]}]`)
  for (let i = 0; i < last; i++) if (x <= grid[i + 1]!) return i
  return last - 1
}

/** ln K of `phase` against the reference at one corner. Gas reference: the node's ln K, or at a corner where the phase
 * or the gas is flagged stable-absent, the extrapolated entry (mixed cell). Oil reference (gas held): ln(x_aq/x_oil). */
const cornerLnK = (family: TableFamily, phase: 'oil' | 'aqueous', reference: TablePhase, i: number, j: number): ReadonlyArray<number> => {
  const where = `[${i}, ${j}, ${family.familyId}]`
  if (reference === 'oil') {
    const value = family.nodes.lnKVsOil.aqueous[i]![j]
    if (value == null) throw new ValidityEvent('corner-without-k', `no ln K of aqueous against oil at node ${where}`)
    return value
  }
  const flagged = (family.nodes.stableAbsent[i]![j]! & (phaseBit[phase] | phaseBit.gas)) !== 0
  const value = flagged
    ? family.lnKExtrapolated.find(entry => entry.node[0] === i && entry.node[1] === j && entry.phase === phase && entry.reference === 'gas')?.lnK
    : family.nodes.lnK[phase][i]![j]
  if (value == null) throw new ValidityEvent('corner-without-k', `no ${flagged ? 'extrapolated ' : ''}ln K of ${phase} at node ${where}`)
  return value
}

/** The K-value set at (p, T) on a family face, over `components` (op01-fluid-basis#components order). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const tableKSet = (family: TableFamily, grid: TableLayout['grid'], components: ReadonlyArray<string>, pressure_Pa: number, temperature_K: number): StateKSet => {
  const i = interval(grid.pressure_Pa, pressure_Pa, 'pressure_Pa')
  const j = interval(grid.temperature_K, temperature_K, 'temperature_K')
  const key = `${i},${j}`
  if (family.cells.validityEvent[i]![j]! !== 0) throw new ValidityEvent('validity-event-cell', `cell [${key}, ${family.familyId}]: ${family.cells.validityEventReason[key] ?? 'no reason recorded in the table'}`)
  const held = family.cells.held[i]![j]! | family.cells.forcedHold[i]![j]!
  const phases = tablePhases.filter(phase => (held & phaseBit[phase]) === 0)
  if (phases.length === 0) unsupported('a later case (a cell with every phase held)', `a state in cell [${key}, ${family.familyId}], every phase held`)
  // A null caloric value at a corner makes the cell a validity event for that phase (CR-26): every phase the split carries.
  for (const phase of phases) assertNoNullCaloric(family, i, j, phase)
  const reference = phases[0]!
  const index = componentIndex(family, components)
  const ions = components.flatMap((_, c) => (index[c] === undefined ? [c] : []))
  // Bilinear weights in (ln p, T) over the corners [i, j], [i+1, j], [i, j+1], [i+1, j+1].
  const u = Math.log(pressure_Pa / grid.pressure_Pa[i]!) / Math.log(grid.pressure_Pa[i + 1]! / grid.pressure_Pa[i]!)
  const w = (temperature_K - grid.temperature_K[j]!) / (grid.temperature_K[j + 1]! - grid.temperature_K[j]!)
  const corners = [[i, j, (1 - u) * (1 - w)], [i + 1, j, u * (1 - w)], [i, j + 1, (1 - u) * w], [i + 1, j + 1, u * w]] as const
  const K = phases.map(phase => {
    const row = new Float64Array(components.length)
    // Gas, when in the split, is always phases[0], the reference: only oil and aqueous reach cornerLnK.
    if (phase === reference) { components.forEach((_, c) => { if (index[c] !== undefined) row[c] = 1 }); return row }
    const lnK = new Float64Array(family.components.length)
    for (const [ci, cj, weight] of corners) cornerLnK(family, phase as 'oil' | 'aqueous', reference, ci, cj).forEach((value, t) => { lnK[t]! += weight * value })
    components.forEach((_, c) => { if (index[c] !== undefined) row[c] = Math.exp(lnK[index[c]!]!) })
    return row
  })
  const aqueous = phases.indexOf('aqueous')
  const carried = new Map(aqueous < 0 ? [] : ions.map(c => [c, aqueous] as const))
  const tags = family.nodes.belowFreezingAqueous
  const belowFreezingAqueousCorner = (tags[i]![j]! | tags[i + 1]![j]! | tags[i]![j + 1]! | tags[i + 1]![j + 1]!) !== 0
  const water = components.indexOf('water')
  return { outletIds: phases, phases, reference: 0, K, carried, familyId: family.familyId, cell: [i, j], ions, temperature_K, belowFreezingAqueousCorner, water: water < 0 ? undefined : water }
}

/** Each table component's place in the component set; the set's components the table lacks are the ions. */
const componentIndex = (family: TableFamily, components: ReadonlyArray<string>): ReadonlyArray<number | undefined> => {
  const index = components.map(name => {
    const at = family.components.indexOf(name)
    return at < 0 ? undefined : at
  })
  const missing = family.components.filter(name => !components.includes(name))
  if (missing.length > 0) throw new Error(`unsupported: table family ${family.familyId} components ${missing.join(', ')} are not in the component set`)
  return index
}
