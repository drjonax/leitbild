// The shared table reader's stencil guard (owner, 11 Dec 2026): never interpolate across a null caloric value. 89
// (family, phase, node) triples of the S1 table at the pin carry a phase (presence 1 or 0) with a null enthalpy, entropy
// or c_p; the S2 table states the same rule. This is a guard, not a fill: the fill is CR-26 / Q-NANH. Derived per family
// at load (table-reader.ts parseCheckedTable); every stencil that reads the table (k-table.ts, phase-volume.ts) calls it.
import type { TableFamily, TablePhase } from './table-reader.ts'
import { ValidityEvent } from './validity.ts'

/** The caloric fields no stencil may interpolate across a null of. */
export const caloricFields = ['enthalpy_J_per_kg', 'entropy_J_per_kg_K', 'heatCapacityCp_J_per_kg_K'] as const

const phases: ReadonlyArray<TablePhase> = ['gas', 'oil', 'aqueous']

/** A phase is carried at a node where it is present (1) or incipient (0); -1 stable-absent, -2 flash failed. */
const carriesPhase = (presence: number): boolean => presence === 1 || presence === 0

const byFamily = new WeakMap<TableFamily, ReadonlyMap<string, string>>()

/** Every (cell, phase) of a family with a corner carrying the phase with a null or non-finite caloric value, keyed
 * "i,j,phase", the corners named. Derived once per family; absent presence or caloric fields raise unsupported. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const nullCaloricCells = (family: TableFamily): ReadonlyMap<string, string> => {
  const known = byFamily.get(family)
  if (known !== undefined) return known
  const found = new Map<string, string[]>()
  for (const phase of phases) {
    const presence = family.nodes.presence?.[phase]
    if (presence === undefined) throw new Error(`unsupported: family ${family.familyId} carries no nodes.presence.${phase}`)
    const fields = caloricFields.map(field => {
      const values = family.nodes.props?.[phase]?.[field]
      if (values === undefined) throw new Error(`unsupported: family ${family.familyId} carries no nodes.props.${phase}.${field}`)
      return [field, values] as const
    })
    presence.forEach((row, i) => row.forEach((carried, j) => {
      if (!carriesPhase(carried)) return
      const nulls = fields.filter(([, values]) => !Number.isFinite(values[i]?.[j])).map(([field]) => field)
      if (nulls.length === 0) return
      const corner = `corner [${i}][${j}] carries ${phase} (presence ${carried}) with null ${nulls.join(', ')}`
      // The node is a corner of the up to four cells [i-1..i, j-1..j] inside the grid.
      for (const ci of [i - 1, i]) for (const cj of [j - 1, j]) {
        if (ci < 0 || cj < 0 || ci >= presence.length - 1 || cj >= row.length - 1) continue
        found.set(`${ci},${cj},${phase}`, [...(found.get(`${ci},${cj},${phase}`) ?? []), corner])
      }
    }))
  }
  const cells: ReadonlyMap<string, string> = new Map([...found].map(([key, corners]) => [key, corners.join('; ')]))
  byFamily.set(family, cells)
  return cells
}

/** Raises `null-caloric-value` when a corner of cell [i, j] carries `phase` with a null caloric value: the cell is a
 * validity event for that phase, for every property any stencil reads there (no fallback, no interpolation through it). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const assertNoNullCaloric = (family: TableFamily, i: number, j: number, phase: TablePhase): void => {
  const corners = nullCaloricCells(family).get(`${i},${j},${phase}`)
  if (corners !== undefined) throw new ValidityEvent('null-caloric-value', `null caloric value (CR-26) in cell [${i},${j}, ${family.familyId}] for ${phase}: ${corners}`)
}
