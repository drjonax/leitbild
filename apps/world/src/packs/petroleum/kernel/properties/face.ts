// The property face (SE, xbuild 2026-12-12-s2, unit `interfaces`; bodies in the S2 adapter, case-RC-47): what one kernel
// volume reads of a property table, the same for the S1 adapter (table-reader.ts, node-split.ts VolumeFace) and the S2
// adapter (table-s2/adapter.ts). Route: ln K bilinear in (ln p, T) on the family face; properties bilinear over the
// corners that carry the phase, weights renormalised (S2: incipient corners dropped), ln mu for viscosity. Every read
// either returns a finite value or raises a `ValidityEvent`: `outside-table`, `validity-event-cell`, `failed-node` (a
// failed corner makes the cell an event for every phase), `null-caloric-value` (D-31: a null caloric field the read
// needs, never interpolated), `table-value-refused` (D-20), `corner-without-k`. Nothing is clamped or defaulted.
import type { StateKSet } from './k-table.ts'
import type { TablePhase } from './table-reader.ts'

/** Which adapter stands behind a face. */
export type FaceAdapter = 'table-s1' | 'table-s2'

/** Node presence of a phase (table `presence`): 1 present, 0 incipient, -1 stable-absent, -2 failed node. */
export type PresenceFlag = 'present' | 'incipient' | 'stable-absent' | 'failed-node'

/** The fields a face may read per phase. The S2 table carries no Cp, Cv or gamma (W2-05): reading one is refused;
 * the derived caloric values below take their place (D2-13). */
export type FaceField =
  | 'density_kg_per_m3'
  | 'molarMass_kg_per_mol'
  | 'molarVolume_m3_per_mol'
  | 'compressibility_fraction'
  | 'enthalpy_J_per_kg'
  | 'entropy_J_per_kg_K'
  | 'viscosity_Pa_s'

/** The caloric fields the D-31 guard covers on a read (S2: h and s; the guard runs only on fields a law reads). */
export type CaloricField = Extract<FaceField, 'enthalpy_J_per_kg' | 'entropy_J_per_kg_K'>

/** The cell a state reads and each corner's presence per phase, corners in [i,j], [i+1,j], [i,j+1], [i+1,j+1] order. */
export interface FacePresence {
  readonly familyId: string
  readonly cell: readonly [number, number]
  readonly corners: Readonly<Record<TablePhase, readonly [PresenceFlag, PresenceFlag, PresenceFlag, PresenceFlag]>>
}

/** D2-13 (OQ-1): the label every derived c_v and γ carries until CR-37 tabulates them. */
export const derivedGammaLabel = 'derived γ (W2-05)'

/** c_p of one phase, J/(kg K): ∂h/∂T of the face's own bilinear route (differencing the enthalpy rows). The energy
 * key's denominator sums ṁ c_p over phases (rc47). */
export interface HeatCapacity { readonly phase: TablePhase; readonly cp_J_per_kg_K: number }

/** The gas phase's derived caloric values (D2-13): from the gas phase's own h and v on the face, never the mixture's,
 * on one basis (NUM-03): per mole of the node's gas, v = Z R T/p, c_p = ∂(h M)/∂T on the route, c_v = c_p − T v α_p²/κ_T
 * with α_p, κ_T from v. Per kg: divide by the state's gas M. Admissible only with c_v > 0, c_p > c_v and γ ≤
 * `propertyDerivationBasis.gammaUpperBound` (blocks/property-derivation-basis.ts); outside, the read raises
 * `gamma-out-of-bound`, never clamped. `gammaMassRoute`: the earlier mixed basis (c_p = ∂h/∂T per kg, v at the node M),
 * reported in the γ comparison until CR-37, never used by a law. */
export interface DerivedGamma {
  readonly cp_J_per_mol_K: number
  readonly cv_J_per_mol_K: number
  readonly gamma: number
  readonly gammaMassRoute: number
  readonly label: typeof derivedGammaLabel
}

/** One kernel volume's face on one table. S2: the salt axis has one node (0 mol/kg); the face reads it and AR-11 V4
 * judges the molality, so no read takes a salt argument. */
export interface PropertyFace {
  readonly volumeId: string
  readonly familyId: string
  readonly adapter: FaceAdapter
  /** sha256 of the table text the adapter checked (the receipt's), for the case receipt. */
  readonly tableSha256: string
  /** R the table's Z was formed with: `loadPropertyTable().layout.gasConstant_J_per_mol_K` (S1 layout, D-21) on both
   * adapters; D2-10: the S2 table's receipt records the same generating model (codegen asserts it). */
  readonly gasConstant_J_per_mol_K: number
  /** The fields this adapter carries; a read of any other raises `unsupported`. */
  readonly fields: ReadonlySet<FaceField>
  /** K-value set at (p, T); the split itself stays online (split.ts). */
  readonly ksetAt: (pressure_Pa: number, temperature_K: number) => StateKSet
  readonly presenceAt: (pressure_Pa: number, temperature_K: number) => FacePresence
  /** One field of one phase at (p, T), at the table's node compositions. The guard runs on this field only. */
  readonly propertyAt: (phase: TablePhase, field: FaceField, pressure_Pa: number, temperature_K: number) => number
  /** field(a) − field(b) of one phase, a and b each (p, T), on `propertyAt`'s own route but subtracted term by term, so
   * that it keeps its digits where a and b are close; undefined where the route has no common edge (the caller then
   * subtracts the values). Optional: a face without it is subtracted by value. */
  readonly differenceAt?: (phase: TablePhase, field: CaloricField, a: readonly [number, number], b: readonly [number, number]) => number | undefined
  /** c_p of `phase` at (p, T); the D-31 guard covers the enthalpy corners it differences. */
  readonly heatCapacityAt: (phase: TablePhase, pressure_Pa: number, temperature_K: number) => HeatCapacity
  /** The gas phase's derived c_p, c_v and γ at (p, T) (every F2 gas flow law's γ). */
  readonly gasGammaAt: (pressure_Pa: number, temperature_K: number) => DerivedGamma
}
