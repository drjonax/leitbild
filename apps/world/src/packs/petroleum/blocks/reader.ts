// The one way pack code reads an OP-01 strict block. Generated fence modules call
// `defineBlock`; every reader records the pin, page and hashes it was generated from.

export type AccuracyClass = 'A' | 'B' | 'C' | 'R'

export interface BlockKeyContract {
  readonly type: string
  readonly unit?: string
  readonly class: AccuracyClass
}

export interface BlockMeta<Key extends string> {
  readonly fence: string
  readonly pin: string
  readonly page: string
  readonly pageSha256: string
  readonly blockSha256: string
  readonly keys: Readonly<Record<Key, BlockKeyContract>>
  readonly absent: ReadonlyArray<Key>
}

/** A key the contract names that the block at the pin does not hold. Never defaulted. */
export class BlockKeyAbsentError extends Error {
  readonly fence: string
  readonly key: string
  constructor(fence: string, key: string, need: string) {
    super(`unsupported: ${fence}#${key} is absent at the pin; needed for ${need}`)
    this.name = 'BlockKeyAbsentError'
    this.fence = fence
    this.key = key
  }
}

export interface BlockReader<Data extends object, Key extends string> {
  readonly meta: BlockMeta<Key>
  readonly has: (key: Key) => boolean
  readonly get: <K extends keyof Data & Key>(key: K) => Data[K]
  /** A contract key that may be absent at the pin: raises with the stated need when it is. */
  readonly require: (key: Key, need: string) => unknown
}

export const defineBlock = <Data extends object, Key extends string>(meta: BlockMeta<Key>, data: Data): BlockReader<Data, Key> => {
  const present = (key: string): boolean => Object.prototype.hasOwnProperty.call(data, key)
  return {
    meta,
    has: key => present(key),
    get: key => {
      if (!present(key)) throw new BlockKeyAbsentError(meta.fence, key, 'a typed read')
      return data[key]
    },
    require: (key, need) => {
      if (!present(key)) throw new BlockKeyAbsentError(meta.fence, key, need)
      return (data as Record<string, unknown>)[key]
    },
  }
}

/** Select exactly one element of a block array; refuses zero or several matches. */
export const one = <T>(items: ReadonlyArray<T>, match: (item: T) => boolean, what: string): T => {
  const found = items.filter(match)
  if (found.length !== 1) throw new Error(`expected exactly one ${what}, found ${found.length}`)
  return found[0]!
}

// SHA-256 (FIPS 180-4) over UTF-8 bytes, pure TS (blocks/ imports nothing else): the generated S2 table module checks
// its payload with it. Same algorithm as kernel/properties/table-reader.ts#sha256Hex (which could re-export this one).
const roundConstants = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const initialHash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]

export const sha256Hex = (text: string): string => {
  const data = new TextEncoder().encode(text)
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64)
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(data.length / 0x20000000))
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0)
  const h = Uint32Array.from(initialHash)
  const w = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4)
    for (let t = 16; t < 64; t += 1) {
      const x = w[t - 15]!, y = w[t - 2]!
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) | 0
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!
    for (let t = 0; t < 64; t += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const t1 = (k + S1 + ((e & f) ^ (~e & g)) + roundConstants[t]! + w[t]!) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = h[0]! + a; h[1] = h[1]! + b; h[2] = h[2]! + c; h[3] = h[3]! + d
    h[4] = h[4]! + e; h[5] = h[5]! + f; h[6] = h[6]! + g; h[7] = h[7]! + k
  }
  return [...h].map(word => word.toString(16).padStart(8, '0')).join('')
}

// The S2 property table, pre-shaped by tools/generate-table.ts (D2-04): node n = i * temperatures + j (pressure-major),
// salt node 0 only. Rows hold values only where the table carries them: `rowOf[n]` is the row of node n, or -1 where
// the node carries none (never a filled value). The face adapter (kernel/properties/table-s2/) is the only reader.
export type TablePhaseS2 = 'gas' | 'oil' | 'aqueous'

export interface PackedRows { readonly width: number; readonly rowOf: Int32Array; readonly values: Float64Array }

export interface ShapedCellsS2 {
  /** Receipt heldCells: lower corner [i, j], phase, re-flash points and those where the phase was present. */
  readonly held: ReadonlyArray<{ readonly i: number; readonly j: number; readonly phase: TablePhaseS2; readonly reFlashPoints: number; readonly phasePresent: number }>
  /** Receipt extrapolatedCorners: cell and corner [i, j], phase, and the three nodes [i, j] the extrapolation used. */
  readonly extrapolatedCorners: ReadonlyArray<{ readonly cell: readonly [number, number]; readonly corner: readonly [number, number]; readonly phase: TablePhaseS2; readonly fromNodes: ReadonlyArray<readonly [number, number]> }>
  /** Receipt validityEventCells: phase 'all' where a corner is a failed node. */
  readonly validityEvent: ReadonlyArray<{ readonly i: number; readonly j: number; readonly phase: TablePhaseS2 | 'all'; readonly reason: string }>
}

export interface ShapedFamilyS2 {
  readonly familyId: string
  readonly base: string
  /** Base composition, `components` order. */
  readonly z: ReadonlyArray<number>
  /** Per node: 1 present, 0 incipient (absent with a stationary point), -1 stable-absent (`flag`), -2 failed node. */
  readonly presence: Readonly<Record<TablePhaseS2, Int8Array>>
  /** Phase mole fraction (`present`), width 1, rows at presence 1. */
  readonly beta: Readonly<Record<TablePhaseS2, PackedRows>>
  /** Phase properties (`props`, fields in meta.propFields order), rows at presence 1. */
  readonly props: Readonly<Record<TablePhaseS2, PackedRows>>
  /** ln(x_phase / x_gas) per component (`lnK`), rows where the phase and the gas are present or incipient. */
  readonly lnK: Readonly<Record<'oil' | 'aqueous', PackedRows>>
  /** `x` (present) or `incipient` (incipient) per component, rows only at nodes where the gas is stable-absent. */
  readonly composition: Readonly<Record<TablePhaseS2, PackedRows>>
  /** Node index to the guard's code (`failedNode`). */
  readonly failedNode: Readonly<Record<string, string>>
  readonly repaired: ReadonlyArray<{ readonly node: number; readonly pressure_Pa: number; readonly temperature_K: number; readonly enhancedMultiPhaseCheck: boolean }>
  /** `<field>Source` and `<field>NullReason` entries, as the table states them. */
  readonly caloricNotes: ReadonlyArray<{ readonly node: number; readonly phase: TablePhaseS2; readonly field: string; readonly source?: string; readonly nullReason?: string }>
  readonly cells: ShapedCellsS2
}

type Packed = { readonly width: number; readonly rows: string; readonly values: string }
type ShapedPayload = ReadonlyArray<Omit<ShapedFamilyS2, 'presence' | 'beta' | 'props' | 'lnK' | 'composition'> & {
  readonly presence: Readonly<Record<TablePhaseS2, string>>
  readonly beta: Readonly<Record<TablePhaseS2, Packed>>; readonly props: Readonly<Record<TablePhaseS2, Packed>>
  readonly lnK: Readonly<Record<'oil' | 'aqueous', Packed>>; readonly composition: Readonly<Record<TablePhaseS2, Packed>>
}>

const bytesOf = (base64: string): DataView => {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  return new DataView(bytes.buffer)
}
const unpack = ({ width, rows, values }: Packed): PackedRows => {
  const r = bytesOf(rows), v = bytesOf(values)
  return {
    width,
    rowOf: Int32Array.from({ length: r.byteLength / 4 }, (_, n) => r.getInt32(n * 4, true)),
    values: Float64Array.from({ length: v.byteLength / 8 }, (_, n) => v.getFloat64(n * 8, true)),
  }
}
const each = <K extends string, A, B>(record: Readonly<Record<K, A>>, f: (a: A) => B): Record<K, B> =>
  Object.fromEntries(Object.entries(record).map(([k, a]) => [k, f(a as A)])) as Record<K, B>

/** The typed loader: refuses a payload whose sha256 differs from the one generated beside it; decodes the rows. */
export const loadShapedTableS2 = (payloadSha256: string, payload: string): ReadonlyArray<ShapedFamilyS2> => {
  const found = sha256Hex(payload)
  if (found !== payloadSha256) throw new Error(`S2 property table payload has sha256 ${found}, not ${payloadSha256}; regenerate with tools/generate-table.ts`)
  return (JSON.parse(payload) as ShapedPayload).map(family => ({
    ...family,
    presence: each(family.presence, text => Int8Array.from(Uint8Array.from(atob(text), c => c.charCodeAt(0)))),
    beta: each(family.beta, unpack), props: each(family.props, unpack), lnK: each(family.lnK, unpack), composition: each(family.composition, unpack),
  }))
}
