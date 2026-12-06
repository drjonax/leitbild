// What a display keeps of what it drew: a sample, a row, a look the same as
// the one before keeps the one before's object, so nothing drawn from it is
// drawn again (Svelte and the OpenBridge elements compare by object).

/**
 * `next`, each part of it equal to `before`'s at the same place taken from `before`, and `before` itself where all of
 * it is. Plain values only (JSON's, as samples and rows are): any other object (a Map) is compared by reference.
 */
export const kept = <T>(before: T, next: T): T => {
  if (before === next || typeof before !== 'object' || typeof next !== 'object' || before === null || next === null) return next
  if (Array.isArray(before) && Array.isArray(next)) {
    const parts = next.map((part: unknown, index) => kept(before[index], part))
    return (parts.length === before.length && parts.every((part, index) => part === before[index]) ? before : parts) as T
  }
  if (Object.getPrototypeOf(before) !== Object.prototype || Object.getPrototypeOf(next) !== Object.prototype) return next
  const was = before as Record<string, unknown>
  const entries = Object.entries(next as Record<string, unknown>).map(([key, part]) => [key, kept(was[key], part)] as const)
  return (entries.length === Object.keys(was).length && entries.every(([key, part]) => part === was[key] && key in was) ? before : Object.fromEntries(entries)) as T
}
