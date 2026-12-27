// AR-11 V3 by values (code trial row 1, lead 26 Dec 2026; words in petroKB rows-trial.md, not on a page yet): a property
// receipt that lists every value its table was made from (`usedValues`) is compared with the carried fluid blocks value by
// value, exactly, without a band. A value that is changed, missing on either side, or new refuses the table and is named.
// Only the paths on the receipt's own `notUsed` list are left out.
// A path is written as in `fluids[2].id`; a `notUsed` pattern may hold `[]` (any element) and `[key=value]` (the elements
// whose field has that value), and leaves out everything below the place it names.
export type LeafValue = string | number | boolean | null
export interface UsedValue { readonly fence: string; readonly path: string; readonly value: LeafValue }
export interface UnusedPath { readonly fence: string; readonly path: string }

type Step = { readonly name: string } | { readonly index: number; readonly of: unknown }
interface Leaf { readonly path: string; readonly steps: ReadonlyArray<Step>; readonly value: LeafValue }

const leavesOf = (value: unknown, path = '', steps: ReadonlyArray<Step> = []): Leaf[] => {
  // An empty list or object is a value too: filling it, or emptying a filled one, is a change.
  if (Array.isArray(value)) return value.length === 0 ? [{ path, steps, value: '[]' }] : value.flatMap((item, index) => leavesOf(item, `${path}[${index}]`, [...steps, { index, of: item }]))
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
    return entries.length === 0 ? [{ path, steps, value: '{}' }] : entries.flatMap(([name, item]) => leavesOf(item, path === '' ? name : `${path}.${name}`, [...steps, { name }]))
  }
  return [{ path, steps, value: value as LeafValue }]
}

const patternSteps = (path: string): ReadonlyArray<string> => {
  const parts = path.match(/[^.[\]]+|\[[^\]]*\]/g) ?? []
  if (parts.length === 0) throw new Error(`unsupported: an empty path in a property receipt's notUsed`)
  return parts
}
const stepMatches = (pattern: string, step: Step): boolean => {
  if (!pattern.startsWith('[')) return 'name' in step && step.name === pattern
  if (!('index' in step)) return false
  const inner = pattern.slice(1, -1), equals = inner.indexOf('=')
  if (inner === '') return true
  if (equals < 0) return String(step.index) === inner
  const element = step.of
  return element !== null && typeof element === 'object' && String((element as Record<string, unknown>)[inner.slice(0, equals)]) === inner.slice(equals + 1)
}
const under = (pattern: ReadonlyArray<string>, steps: ReadonlyArray<Step>): boolean => pattern.length <= steps.length && pattern.every((p, k) => stepMatches(p, steps[k]!))

/** What differs between the receipt's values and the block, each named; empty: the table is current for the block. */
// spec: field/assembly-rules.md#ar-11-validity
export const valueDifferences = (fence: string, block: unknown, usedValues: ReadonlyArray<UsedValue>, notUsed: ReadonlyArray<UnusedPath>): string[] => {
  const patterns = notUsed.filter(entry => entry.fence === fence).map(entry => patternSteps(entry.path))
  const recorded = new Map<string, LeafValue>(), found: string[] = []
  for (const { path, value } of usedValues.filter(entry => entry.fence === fence)) {
    if (recorded.has(path)) found.push(`${fence}#${path} stands twice in the receipt`)
    recorded.set(path, value)
  }
  for (const leaf of leavesOf(block)) {
    const known = recorded.has(leaf.path), before = recorded.get(leaf.path)
    recorded.delete(leaf.path)
    if (patterns.some(pattern => under(pattern, leaf.steps))) continue
    if (!known) found.push(`${fence}#${leaf.path} is new (${JSON.stringify(leaf.value)})`)
    else if (!Object.is(before, leaf.value)) found.push(`${fence}#${leaf.path} was ${JSON.stringify(before)}, is ${JSON.stringify(leaf.value)}`)
  }
  for (const path of recorded.keys()) found.push(`${fence}#${path} is missing in the block`)
  return found
}
