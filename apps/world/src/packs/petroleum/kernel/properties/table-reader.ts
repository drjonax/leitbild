// The one way pack code reads the S1 property table (`calc/phase-properties-table-s1/table.json` in petroKB at the
// pin, receipt `receipt:phase-properties-table-s1`). Codegen (tools/generate-table.ts) writes the table bytes verbatim
// and the receipt fields AR-11 reads into blocks/phase-properties-table-s1.ts; this reader refuses text whose sha256
// differs from the receipt's `outputs[table.json].sha256`. Pure TS (kernel boundary: kernel/ and blocks/ only).
// Interface fixed by SE at repin-3 (xbuild 2026-12-09-s1); bodies by LB in code-property-table; moved from blocks/ (D-19..D-21).
import { phasePropertiesTableS1Receipt, phasePropertiesTableS1Text } from '../../blocks/phase-properties-table-s1.ts'
import { one } from '../../blocks/reader.ts'
import { ValidityEvent } from './validity.ts'
import { nullCaloricCells } from './null-caloric.ts'
export { assertNoNullCaloric, caloricFields } from './null-caloric.ts' // the reader's stencil guard (owner, 11 Dec 2026)

export type TablePhase = 'gas' | 'oil' | 'aqueous'

/** Bit of a phase in the node and cell bitmasks (`layout.nodeFlags`, `layout.cellFlags`). */
export const phaseBit: Readonly<Record<TablePhase, number>> = { gas: 1, oil: 2, aqueous: 4 } // xbuild:literal bitmask bits of layout.nodeFlags

/** `nodes.<field>[i][j]`: i pressure index, j temperature index. */
export type NodeGrid<T> = ReadonlyArray<ReadonlyArray<T>>

export interface FamilyNodes {
  /** Per phase: 1 present, 0 absent with an incipient stationary point, -1 stable-absent, -2 node flash failed. */
  readonly presence: Readonly<Record<TablePhase, NodeGrid<number>>>
  /** layout.props; null where stable-absent, at a validity-event node, and at S1 nodes without caloric values (CR-26). */
  readonly props: Readonly<Record<TablePhase, Readonly<Record<string, NodeGrid<number | null> | undefined>>>>
  /** ln(x_phase / x_gas) per component, for oil and aqueous; null where the phase or the gas has no composition. */
  readonly lnK: Readonly<Record<'oil' | 'aqueous', NodeGrid<ReadonlyArray<number> | null>>>
  /** ln(x_aq / x_oil) where the gas is stable-absent; null elsewhere. */
  readonly lnKVsOil: { readonly aqueous: NodeGrid<ReadonlyArray<number> | null> }
  readonly stableAbsent: NodeGrid<number>
  readonly belowFreezingAqueous: NodeGrid<number>
  readonly validityEvent: NodeGrid<number>
}

export interface ExtrapolatedCorner {
  /** [i, j, familyId]. */
  readonly node: readonly [number, number, string]
  readonly phase: 'oil' | 'aqueous' | 'gas'
  readonly reference: TablePhase
  readonly lnK: ReadonlyArray<number>
}

export interface FamilyCells {
  readonly held: NodeGrid<number>
  readonly forcedHold: NodeGrid<number>
  readonly extrapolated: NodeGrid<number>
  readonly validityEvent: NodeGrid<number>
  /** Keyed "i,j". */
  readonly validityEventReason: Readonly<Record<string, string>>
}

export interface TableFamily {
  readonly familyId: string
  /** Component order of every per-component array: op01-fluid-basis#components less Na+ and Cl-. */
  readonly components: ReadonlyArray<string>
  readonly moleFraction_mol_per_mol: ReadonlyArray<number>
  readonly nodes: FamilyNodes
  readonly lnKExtrapolated: ReadonlyArray<ExtrapolatedCorner>
  readonly cells: FamilyCells
}

export interface BoundaryDataRecord {
  readonly streamId: string
  readonly fieldLifePoint: string
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly [field: string]: unknown
}

export interface TableLayout {
  readonly grid: { readonly pressure_Pa: ReadonlyArray<number>; readonly temperature_K: ReadonlyArray<number> }
  readonly volumeFamilies: ReadonlyArray<{ readonly volumeId: string; readonly familyId: string; readonly note: string }>
  readonly boundaryDataRecords: ReadonlyArray<BoundaryDataRecord>
  /** Every other layout field (coordinates, families, phases, self-description strings, …) as the table states it; not read in S1. */
  readonly [field: string]: unknown
}

export interface PropertyTable {
  readonly id: string
  /** sha256 of the text the table was parsed from (checked against the receipt). */
  readonly sha256: string
  readonly layout: TableLayout
  readonly families: ReadonlyArray<TableFamily>
}

/** The receipt fields AR-11 V2 and V3 read (field/assembly-rules.md#ar-11-validity), copied at the pin (tools/generate-table.ts). */
export interface PropertyReceiptRecord {
  readonly receiptId: string
  readonly coveredEntries: ReadonlyArray<string>
  readonly consumedBlocks: ReadonlyArray<{ readonly fence: string; readonly sha256: string }>
  /** Every value the table was made from, and the paths it does not use (code trial row 1); a receipt without the list
   * is judged by the block hashes. */
  readonly usedValues?: ReadonlyArray<{ readonly fence: string; readonly path: string; readonly value: string | number | boolean | null }> | undefined
  readonly notUsed?: ReadonlyArray<{ readonly fence: string; readonly path: string }> | undefined
  readonly tableSha256: string
}

/** A table value the pack may not use (a NaN in the table, D-20); the read stops with the fields named. */
export class TableValueRefused extends ValidityEvent {
  readonly what: string
  readonly fields: ReadonlyArray<string>
  constructor(what: string, fields: ReadonlyArray<string>, volumeId?: string) {
    super('table-value-refused', `${what} holds NaN at ${fields.join(', ')}; the table carries no value there`, volumeId)
    this.name = 'TableValueRefused'
    this.what = what
    this.fields = fields
  }

  override located(volumeId: string): TableValueRefused {
    return new TableValueRefused(this.what, this.fields, volumeId)
  }
}

// SHA-256 (FIPS 180-4) over UTF-8 bytes, pure TS so kernel/ needs no node:crypto.
const roundConstants = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, // xbuild:literal FIPS 180-4 K
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, // xbuild:literal FIPS 180-4 K
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, // xbuild:literal FIPS 180-4 K
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2, // xbuild:literal FIPS 180-4 K
])
const initialHash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19] // xbuild:literal FIPS 180-4 H(0)

export const sha256Hex = (text: string): string => {
  const data = new TextEncoder().encode(text)
  const blocks = Math.ceil((data.length + 9) / 64) // xbuild:literal 64-byte blocks, 0x80 byte and 8-byte length
  const padded = new Uint8Array(blocks * 64) // xbuild:literal block bytes
  padded.set(data)
  padded[data.length] = 0x80 // xbuild:literal padding bit
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(data.length / 0x20000000)) // xbuild:literal bit length high word (8 * len / 2^32)
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0) // xbuild:literal bit length low word
  const h = Uint32Array.from(initialHash)
  const w = new Uint32Array(64) // xbuild:literal schedule length
  for (let offset = 0; offset < padded.length; offset += 64) { // xbuild:literal block bytes
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4) // xbuild:literal 16 words of 4 bytes
    for (let t = 16; t < 64; t += 1) { // xbuild:literal schedule bounds
      const x = w[t - 15]!, y = w[t - 2]! // xbuild:literal FIPS 180-4 schedule taps
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3) // xbuild:literal FIPS 180-4 sigma0
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10) // xbuild:literal FIPS 180-4 sigma1
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) | 0 // xbuild:literal FIPS 180-4 schedule taps
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]! // xbuild:literal eight working words
    for (let t = 0; t < 64; t += 1) { // xbuild:literal rounds
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)) // xbuild:literal FIPS 180-4 Sigma1
      const t1 = (k + S1 + ((e & f) ^ (~e & g)) + roundConstants[t]! + w[t]!) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)) // xbuild:literal FIPS 180-4 Sigma0
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = h[0]! + a; h[1] = h[1]! + b; h[2] = h[2]! + c; h[3] = h[3]! + d // xbuild:literal eight working words
    h[4] = h[4]! + e; h[5] = h[5]! + f; h[6] = h[6]! + g; h[7] = h[7]! + k // xbuild:literal eight working words
  }
  return [...h].map(word => word.toString(16).padStart(8, '0')).join('') // xbuild:literal hex digits per word
}

// The table is written by Python's json (allow_nan): a bare NaN token would stand for a value NeqSim did not return
// (none at the pin). JSON.parse refuses the token, so it is carried through as NaN, not nulled, and refused on read.
const nanToken = '\u0000NaN'

/** Every object and array of a parsed JSON value frozen: fields share one table, so none may change it (SE-27). */
const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

/** Parses table text after checking its sha256; refuses a mismatch. The table is deep-frozen and carries the sha256. */
export const parseCheckedTable = (text: string, wantedSha256: string): PropertyTable => {
  const found = sha256Hex(text)
  if (found !== wantedSha256) throw new Error(`property table text has sha256 ${found}, not the receipt's ${wantedSha256}; regenerate with tools/generate-table.ts`)
  const parsed = JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|\bNaN\b/g, token => token === 'NaN' ? JSON.stringify(nanToken) : token),
    (_, value: unknown) => value === nanToken ? Number.NaN : value) as Omit<PropertyTable, 'sha256'>
  const table = deepFreeze({ ...parsed, sha256: found })
  table.families.forEach(nullCaloricCells) // the guarded (cell, phase) pairs, derived at load
  return table
}

let cached: PropertyTable | undefined

/** The table at the pin, its text checked against the receipt's sha256 on first load; cached after (a cost, not an
 * identity: the kernel takes the table as an input, `TrainInputs.propertyTable`, never from here). */
export const loadPropertyTable = (): PropertyTable => {
  cached ??= parseCheckedTable(phasePropertiesTableS1Text, propertyReceiptRecord().tableSha256)
  return cached
}

/** The receipt record generated beside the table. */
export const propertyReceiptRecord = (): PropertyReceiptRecord => phasePropertiesTableS1Receipt

/** The family face a kernel volume reads (`layout.volumeFamilies`); raises when the volume has no row. */
export const familyOfVolume = (table: PropertyTable, volumeId: string): TableFamily => {
  const row = one(table.layout.volumeFamilies, entry => entry.volumeId === volumeId, `row of volume ${volumeId} in ${table.id} layout.volumeFamilies`)
  return one(table.families, family => family.familyId === row.familyId, `family ${row.familyId} (volume ${volumeId}) in ${table.id} families`)
}

const nanPaths = (value: unknown, path: string): string[] => {
  if (typeof value === 'number') return Number.isNaN(value) ? [path] : []
  if (Array.isArray(value)) return value.flatMap((item, i) => nanPaths(item, `${path}[${i}]`))
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => nanPaths(item, path === '' ? key : `${path}.${key}`))
  return []
}

/** The one way pack code reads a boundary-data record; refuses (TableValueRefused) a record holding any NaN. */
export const boundaryRecord = (table: PropertyTable, streamId: string, fieldLifePoint: string): BoundaryDataRecord => {
  const what = `boundary record ${streamId} at ${fieldLifePoint}`
  const record = one(table.layout.boundaryDataRecords, entry => entry.streamId === streamId && entry.fieldLifePoint === fieldLifePoint, `${what} in ${table.id} layout.boundaryDataRecords`)
  const refused = nanPaths(record, '')
  if (refused.length > 0) throw new TableValueRefused(what, refused)
  return record
}

