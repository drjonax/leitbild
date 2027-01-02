// Rows of one register spread over several blocks. Two cases, told apart by the rows themselves:
//  - a row that carries `replaces` (one reference or a list) takes the place of the rows it names, whatever their id;
//  - rows with one id and no `replaces` are parts of one element and are read together.
// Nothing is merged field by field into a successor: a field it does not carry is absent, never taken from the old row.
import { unsupported } from '../unsupported.ts'

type Row = Readonly<Record<string, unknown>>
export interface RowSource { readonly fence: string; readonly rows: ReadonlyArray<Row> }

const reference = /^(op01-[a-z0-9-]+)#(\w+)\[(\w+)=(.+)\]$/

/** The rows in force over `sources` (oldest first): every row that no other row replaces. Refused: a reference that finds
 * no row, a row replaced twice, and two rows in force under one id. */
// spec: control/master-alarm-database.md#s5-sequence-closure-and-system-records
export const liveRows = <T extends object>(sources: ReadonlyArray<RowSource>, list: string, idKey: string): ReadonlyArray<T> => {
  const keyOf = (fence: string, id: unknown): string => `${fence}#${list}[${idKey}=${String(id)}]`
  const known = new Set(sources.flatMap(({ fence, rows }) => rows.map(row => keyOf(fence, row[idKey]))))
  const replacedBy = new Map<string, string>()
  for (const { fence, rows } of sources) for (const row of rows) {
    const named = row.replaces === undefined ? [] : Array.isArray(row.replaces) ? row.replaces : [row.replaces]
    for (const target of named) {
      const own = keyOf(fence, row[idKey])
      if (typeof target !== 'string' || !reference.test(target) || !known.has(target)) return unsupported('a CR on the page', `${own}.replaces: ${JSON.stringify(target)} (names no row of the blocks read)`)
      if (replacedBy.has(target)) return unsupported('a CR on the page', `${target}: replaced by both ${replacedBy.get(target)} and ${own}`)
      replacedBy.set(target, own)
    }
  }
  const live = sources.flatMap(({ fence, rows }) => rows.filter(row => !replacedBy.has(keyOf(fence, row[idKey]))))
  const seen = new Set<unknown>()
  for (const row of live) {
    if (seen.has(row[idKey])) return unsupported('a CR on the page', `${list}[${idKey}=${String(row[idKey])}]: two rows in force and none replaces the other`)
    seen.add(row[idKey])
  }
  return live as unknown as ReadonlyArray<T>
}

/** The ids of an element split over `sources`, in order of first appearance. */
// spec: control/icss-architecture.md#s5-nodes-failures-and-interlocks
export const splitIds = (sources: ReadonlyArray<RowSource>, idKey: string): ReadonlyArray<string> =>
  [...new Set(sources.flatMap(({ rows }) => rows.map(row => String(row[idKey]))))]

/** One field of a split element: the value of the parts that carry it. Refused: no part carries it, or two differ. */
// spec: control/icss-architecture.md#s5-nodes-failures-and-interlocks
export const splitField = (sources: ReadonlyArray<RowSource>, idKey: string, id: string, field: string): unknown => {
  const held = sources.flatMap(({ fence, rows }) => rows.filter(row => row[idKey] === id && row[field] !== undefined).map(row => ({ fence, value: row[field] })))
  if (held.length === 0) return unsupported('a CR on the page', `${id}.${field} (absent in ${sources.map(s => s.fence).join(', ')})`)
  if (new Set(held.map(part => JSON.stringify(part.value))).size !== 1) return unsupported('a CR on the page', `${id}.${field} (different in ${held.map(part => part.fence).join(', ')})`)
  return held[0]!.value
}
