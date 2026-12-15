/**
 * A value as JSON with every object's keys sorted, all the way down; lists keep their order. An identity digested from
 * it is what the value says, not the order its keys were written or built in (component library programme, step 8):
 * the process plant's model and automation digests and a physical layout's targets digest. Otherwise as
 * JSON.stringify: toJSON is honoured, and a key whose value is undefined or a function is left out.
 */
export const canonicalJson = (value: unknown): string => JSON.stringify(sortedKeys(value))
const sortedKeys = (value: unknown): unknown => {
  const plain = value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function' ? (value as { toJSON: () => unknown }).toJSON() : value
  if (Array.isArray(plain)) return plain.map(sortedKeys)
  if (plain === null || typeof plain !== 'object') return plain
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(plain).sort()) {
    const inner = (plain as Record<string, unknown>)[key]
    if (inner !== undefined && typeof inner !== 'function') out[key] = sortedKeys(inner)
  }
  return out
}
