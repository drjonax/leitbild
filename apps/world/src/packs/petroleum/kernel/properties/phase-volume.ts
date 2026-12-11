// Liquid phase molar volumes on a volume's family face (NUM; interface by SE at plan-RC-03, body in code-phase-volume).
// Levels need phase volumes only at F1-RC03: oil v̄ bilinear on the face (molarVolume), aqueous ρ bilinear with
// v̄^aq = M_aq / ρ_aq at the runtime M, corners renormalised. Z and gas density are RC-05's.
import { familyOfVolume, phaseBit, TableValueRefused, type BoundaryDataRecord, type PropertyTable, type TableFamily, type TableLayout } from './table-reader.ts'
import { ValidityEvent } from './validity.ts'

/** Molar volumes of the liquid phases at (p, T), m3/mol. */
export interface PhaseMolarVolumes {
  readonly oil_m3_per_mol: number
  readonly aqueous_m3_per_mol: number
}

/** One liquid phase of a boundary stream: its composition (the family's component order) and density. */
export interface BoundaryLiquidPhase {
  readonly moleFraction_mol_per_mol: ReadonlyArray<number>
  readonly density_kg_per_m3: number
}

type PropGrid = ReadonlyArray<ReadonlyArray<number | null>>
type LiquidProps = Readonly<Record<'oil' | 'aqueous', Readonly<Record<string, PropGrid | undefined>> | undefined>>

/** Lower grid index of the interval holding x (the top node in the last interval); outside the grid raises. */
const interval = (grid: ReadonlyArray<number>, x: number, what: string): number => {
  const last = grid.length - 1
  if (!(x >= grid[0]! && x <= grid[last]!)) throw new ValidityEvent('outside-table', `${what} ${x} outside the table grid [${grid[0]}, ${grid[last]}]`)
  let i = 0
  while (i < last - 1 && x > grid[i + 1]!) i++
  return i
}

/** One liquid property bilinear in (ln p, T) over the cell corners that carry the phase (not flagged stable-absent),
 * weights renormalised over them. A NaN or null at a carrying corner is refused (D-20). */
const faceProperty = (family: TableFamily, grid: TableLayout['grid'], phase: 'oil' | 'aqueous', field: string, pressure_Pa: number, temperature_K: number): number => {
  const i = interval(grid.pressure_Pa, pressure_Pa, 'pressure_Pa')
  const j = interval(grid.temperature_K, temperature_K, 'temperature_K')
  if (family.cells.validityEvent[i]![j]! !== 0) throw new ValidityEvent('validity-event-cell', `cell [${i},${j}, ${family.familyId}]: ${family.cells.validityEventReason[`${i},${j}`] ?? 'no reason recorded in the table'}`)
  const values = (family.nodes as unknown as { readonly props?: LiquidProps }).props?.[phase]?.[field]
  if (values === undefined) throw new Error(`unsupported: family ${family.familyId} carries no nodes.props.${phase}.${field}`)
  const u = Math.log(pressure_Pa / grid.pressure_Pa[i]!) / Math.log(grid.pressure_Pa[i + 1]! / grid.pressure_Pa[i]!)
  const w = (temperature_K - grid.temperature_K[j]!) / (grid.temperature_K[j + 1]! - grid.temperature_K[j]!)
  const corners = [[i, j, (1 - u) * (1 - w)], [i + 1, j, u * (1 - w)], [i, j + 1, (1 - u) * w], [i + 1, j + 1, u * w]] as const
  const carrying = corners.filter(([ci, cj]) => (family.nodes.stableAbsent[ci]![cj]! & phaseBit[phase]) === 0)
  const refused = carrying.filter(([ci, cj]) => !Number.isFinite(values[ci]![cj]))
  if (refused.length > 0) throw new TableValueRefused(`${family.familyId} nodes.props.${phase}.${field}`, refused.map(([ci, cj]) => `[${ci}][${cj}] (${values[ci]![cj]})`))
  const total = carrying.reduce((sum, [, , weight]) => sum + weight, 0)
  if (!(total > 0)) throw new Error(`unsupported: no weighted corner of cell [${i},${j}, ${family.familyId}] carries ${phase} at (${pressure_Pa}, ${temperature_K})`)
  return carrying.reduce((sum, [ci, cj, weight]) => sum + weight * values[ci]![cj]!, 0) / total
}

/** On `family` (with the table's `layout.grid`) at (p, T); the aqueous molar mass is the runtime one of the split's
 * aqueous composition. A NaN or null corner raises `TableValueRefused` (D-20); never coerced. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const phaseMolarVolumesAt = (family: TableFamily, grid: TableLayout['grid'], pressure_Pa: number, temperature_K: number, aqueousMolarMass_kg_per_mol: number): PhaseMolarVolumes => {
  if (!(aqueousMolarMass_kg_per_mol > 0)) throw new Error(`unsupported: aqueous molar mass ${aqueousMolarMass_kg_per_mol}`)
  return {
    oil_m3_per_mol: faceProperty(family, grid, 'oil', 'molarVolume_m3_per_mol', pressure_Pa, temperature_K),
    aqueous_m3_per_mol: aqueousMolarMass_kg_per_mol / faceProperty(family, grid, 'aqueous', 'density_kg_per_m3', pressure_Pa, temperature_K),
  }
}

type RecordPhase = { readonly x_mol_per_mol?: ReadonlyArray<number | null> | null; readonly density_kg_per_m3?: number | null }

/** The oil and aqueous phases of a boundary stream at a field-life point, from its `boundaryRecord` (the RC-03 surge
 * input, item 3). A refused table value (`TableValueRefused`) leaves the keys that need it absent (SE-31). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const boundaryLiquidPhases = (table: PropertyTable, record: BoundaryDataRecord): { readonly oil: BoundaryLiquidPhase; readonly aqueous: BoundaryLiquidPhase } => {
  const what = `boundary record ${record.streamId} at ${record.fieldLifePoint}`
  const family = familyOfVolume(table, `boundary:${record.streamId}`)
  if (JSON.stringify(record.components) !== JSON.stringify(family.components)) throw new Error(`unsupported: ${what} components differ from family ${family.familyId}'s`)
  const phases = record.phases as Partial<Record<'oil' | 'aqueous', RecordPhase>> | undefined
  const read = (phase: 'oil' | 'aqueous'): BoundaryLiquidPhase => {
    const x = phases?.[phase]?.x_mol_per_mol
    const density = phases?.[phase]?.density_kg_per_m3
    const refused = [...(Array.isArray(x) ? x.flatMap((v, c) => (Number.isFinite(v) ? [] : [`phases.${phase}.x_mol_per_mol[${c}]`])) : [`phases.${phase}.x_mol_per_mol`]),
      ...(Number.isFinite(density) ? [] : [`phases.${phase}.density_kg_per_m3`])]
    if (refused.length > 0) throw new TableValueRefused(what, refused)
    return { moleFraction_mol_per_mol: x as ReadonlyArray<number>, density_kg_per_m3: density as number }
  }
  return { oil: read('oil'), aqueous: read('aqueous') }
}
