// Liquid phase molar volumes on a volume's family face (NUM; interface by SE at plan-RC-03, body in code-phase-volume).
// Levels need phase volumes only at F1-RC03: oil v̄ bilinear on the face (molarVolume), aqueous ρ bilinear with
// v̄^aq = M_aq / ρ_aq at the runtime M, corners renormalised. Z and gas density are RC-05's.
import type { BoundaryDataRecord, PropertyTable, TableFamily } from './table-reader.ts'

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

/** On `family` at (p, T); the aqueous molar mass is the runtime one of the split's aqueous composition. A NaN or null
 * corner raises `TableValueRefused` (D-20); never coerced. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const phaseMolarVolumesAt = (family: TableFamily, pressure_Pa: number, temperature_K: number, aqueousMolarMass_kg_per_mol: number): PhaseMolarVolumes => {
  throw new Error('unsupported: phaseMolarVolumesAt is built in code-phase-volume')
}

/** The oil and aqueous phases of a boundary stream at a field-life point, from its `boundaryRecord` (the RC-03 surge
 * input, item 3). A refused table value (`TableValueRefused`) leaves the keys that need it absent (SE-31). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const boundaryLiquidPhases = (table: PropertyTable, record: BoundaryDataRecord): { readonly oil: BoundaryLiquidPhase; readonly aqueous: BoundaryLiquidPhase } => {
  throw new Error('unsupported: boundaryLiquidPhases is built in code-phase-volume')
}
