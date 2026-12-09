import { createHash } from 'node:crypto'
import type { CompiledPlantGraph, PlantGraphSpec } from './graph/index.ts'

/**
 * A value as JSON with every object's keys sorted, all the way down; lists keep their order. The model's identity is
 * what it says, not the order its keys were written or built in: the same graph and library give the same digest
 * whichever way an object was assembled (component library programme, step 8). Otherwise as JSON.stringify: toJSON
 * is honoured, and a key whose value is undefined or a function is left out.
 */
export const canonicalModelJson = (value: unknown): string => JSON.stringify(sortedKeys(value))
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

const hash = (value: unknown): string => createHash('sha256').update(canonicalModelJson(value)).digest('hex')

// Operator wording is deliberately outside numerical/model identity.
const withoutPresentation = <T extends { readonly metadata?: { readonly presentation?: unknown } | undefined }>(item: T): T => {
  if (item.metadata?.presentation === undefined) return item
  const { presentation: _presentation, ...metadata } = item.metadata
  if (Object.keys(metadata).length > 0) return { ...item, metadata }
  const { metadata: _metadata, ...rest } = item
  return rest as T
}

/** Cache key for compiling one authored graph against this process's component library. */
export const processPlantSourceDigest = (graph: PlantGraphSpec): string => hash({
  ...graph,
  components: graph.components.map(withoutPresentation),
  connections: graph.connections.map(withoutPresentation),
})

const libraryDigests = new WeakMap<CompiledPlantGraph, string>()

/**
 * A source graph alone does not describe the runtime variable table: reusable
 * component definitions add variables, parsed defaults, ports and semantics.
 * Include their resolved contribution so a changed table cannot retain an old
 * checkpoint/layout/evidence identity. Code revision remains separate provenance.
 */
export const processPlantModelDigest = (sourceDigest: string, graph: CompiledPlantGraph): string => {
  let libraryDigest = libraryDigests.get(graph)
  if (libraryDigest === undefined) {
    libraryDigest = hash({
      components: graph.components.map(({ id, kind, parameters, ports, semantics }) => ({ id, kind, parameters, ports, semantics })),
      variables: graph.variables,
    })
    libraryDigests.set(graph, libraryDigest)
  }
  return hash({ sourceDigest, libraryDigest })
}
