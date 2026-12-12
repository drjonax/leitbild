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

/** The fields a face may read per phase. The S2 table carries no Cp, Cv or gamma (W2-05): reading one is refused. */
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

/** One kernel volume's face on one table. S2: the salt axis has one node (0 mol/kg); the face reads it and AR-11 V4
 * judges the molality, so no read takes a salt argument. */
export interface PropertyFace {
  readonly volumeId: string
  readonly familyId: string
  readonly adapter: FaceAdapter
  /** sha256 of the table text the adapter checked (the receipt's), for the case receipt. */
  readonly tableSha256: string
  /** R the table's Z was formed with (S1: `layout.gasConstant_J_per_mol_K`, D-21); never a separate constant. The
   * generated S2 table carries none yet: open (interfaces.md), the S2 adapter refuses until it has a source. */
  readonly gasConstant_J_per_mol_K: number
  /** The fields this adapter carries; a read of any other raises `unsupported`. */
  readonly fields: ReadonlySet<FaceField>
  /** K-value set at (p, T); the split itself stays online (split.ts). */
  readonly ksetAt: (pressure_Pa: number, temperature_K: number) => StateKSet
  readonly presenceAt: (pressure_Pa: number, temperature_K: number) => FacePresence
  /** One field of one phase at (p, T), at the table's node compositions. The guard runs on this field only. */
  readonly propertyAt: (phase: TablePhase, field: FaceField, pressure_Pa: number, temperature_K: number) => number
}
