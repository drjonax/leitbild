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
