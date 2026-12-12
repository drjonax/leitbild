// The S2 table adapter (NUM, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2). Reads the generated S2 table
// (D2-04: a pre-shaped module, checked by the receipt's sha256 over the source table.json) behind the shared
// `PropertyFace`. Records keyed by family over a (p, T, salt) grid; the salt axis has one node, 0, and is read
// degenerate. Phase flags from each node record (`flag`, `present`); incipient corners dropped from the property
// weights; extrapolated-corner K formed from the receipt's `fromNodes`; a failed node makes its cells validity events
// for every phase; a null caloric value the read needs is a validity event (D-31). The S1 reader is not changed.
import type { ShapedFamilyS2 } from '../../../blocks/reader.ts'
import type { PropertyFace } from '../face.ts'
import { unsupported } from '../../unsupported.ts'

/** The S2 table as the adapter holds it: the generated payload (blocks/phase-properties-table-s2.ts, families as
 * `ShapedFamilyS2`) and the volume-to-family map of `op01-property-method-s2#streamFamilies` (W2-06). The adapter is
 * the only reader of `families`. */
export interface PropertyTableS2 {
  readonly id: string
  /** sha256 of the source table.json (the receipt's), as the generated module records it. */
  readonly sha256: string
  readonly components: ReadonlyArray<string>
  readonly grid: { readonly pressure_Pa: ReadonlyArray<number>; readonly temperature_K: ReadonlyArray<number>; readonly aqueousNaClMolality_mol_per_kg: ReadonlyArray<number> }
  readonly volumeFamilies: ReadonlyArray<{ readonly volumeId: string; readonly familyId: string }>
  readonly families: ReadonlyArray<ShapedFamilyS2>
}

/** The checked S2 table (sha256 against `receipt:phase-properties-table-s2`), loaded once per caller (SE-27). */
// spec: model/phase-properties.md#s2-on-the-s12-basis
export const loadPropertyTableS2 = (): PropertyTableS2 => unsupported('case-RC-47 (table-s2 adapter)', 'loadPropertyTableS2')

/** The face of `volumeId` on the S2 table, over `components` (op01-fluid-basis#components order). */
// spec: model/phase-properties.md#phase-properties-at-runtime
// spec: model/phase-properties.md#s2-stream-families
export const s2PropertyFace = (table: PropertyTableS2, components: ReadonlyArray<string>, volumeId: string): PropertyFace =>
  unsupported('case-RC-47 (table-s2 adapter)', `s2PropertyFace(${table.id}, ${components.length} components, ${volumeId})`)
