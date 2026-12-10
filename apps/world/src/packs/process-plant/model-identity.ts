import { createHash } from 'node:crypto'
import type { CompiledPlantGraph, PlantGraphSpec } from './graph/index.ts'
import { kindDefaultsOf } from './runtime/kind-defaults.ts'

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
 * The library defaults a compiled graph can read (component library programme, step 8): for each kind present, each
 * default whose key some component of that kind does not state. A default every component of its kind overrides, or
 * one of a kind the graph does not have, is never read, so it is not part of the model. Only values count, not class
 * or evidence.
 */
export const readableKindDefaults = (graph: CompiledPlantGraph): Readonly<Record<string, Readonly<Record<string, number>>>> => {
  const byKind = new Map<string, Array<Readonly<Record<string, unknown>>>>()
  for (const component of graph.components) {
    const kind = String(component.kind)
    byKind.set(kind, [...(byKind.get(kind) ?? []), (component.parameters ?? {}) as Readonly<Record<string, unknown>>])
  }
  return Object.fromEntries([...byKind].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([kind, parameters]) => [kind,
    Object.fromEntries([...kindDefaultsOf(kind)].filter(([key]) => parameters.some(stated => stated[key] === undefined)).map(([key, stated]) => [key, stated.value]))]))
}

/**
 * A source graph alone does not describe the runtime variable table: reusable
 * component definitions add variables, parsed defaults, ports and semantics.
 * Include their resolved contribution so a changed table cannot retain an old
 * checkpoint/layout/evidence identity. Code revision remains separate provenance.
 * The library defaults the graph can read are part of it too (readableKindDefaults): the solver reads them where a
 * component does not state a key, so a changed default it reads is a changed model.
 */
export const processPlantModelDigest = (sourceDigest: string, graph: CompiledPlantGraph): string => {
  let libraryDigest = libraryDigests.get(graph)
  if (libraryDigest === undefined) {
    libraryDigest = hash({
      components: graph.components.map(({ id, kind, parameters, ports, semantics }) => ({ id, kind, parameters, ports, semantics })),
      variables: graph.variables,
      kindDefaults: readableKindDefaults(graph),
    })
    libraryDigests.set(graph, libraryDigest)
  }
  return hash({ sourceDigest, libraryDigest })
}
