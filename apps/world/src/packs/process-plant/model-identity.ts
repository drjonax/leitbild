import { createHash } from 'node:crypto'
import { canonicalJson } from '../../core/model/canonical-json.ts'
import type { CompiledPlantGraph, PlantGraphSpec } from './graph/index.ts'
import type { ProcessPlantEngineKind } from './engine/port.ts'
import { kindDefaultsOf } from './runtime/kind-defaults.ts'

// The model's identity is what it says, not the order its keys were written or built in: the same graph and library
// give the same digest whichever way an object was assembled (component library programme, step 8).
const hash = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex')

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

const libraryDigests = { ts: new WeakMap<CompiledPlantGraph, string>(), native: new WeakMap<CompiledPlantGraph, string>() }

/**
 * The library defaults a compiled graph can read (component library programme, step 8): for each kind present, each
 * default whose key some component of that kind does not state. A default every component of its kind overrides, or
 * one of a kind the graph does not have, is never read, so it is not part of the model. Only values count, not class
 * or evidence. A Plant on the native engine reads none: its engine solves it, not the TS solver that reads the library,
 * so its table is empty and the library is not read for it at all (a library that does not read clean cannot refuse it).
 */
export const readableKindDefaults = (graph: CompiledPlantGraph, engine: ProcessPlantEngineKind): Readonly<Record<string, Readonly<Record<string, number>>>> => {
  if (engine !== 'ts') return {}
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
export const processPlantModelDigest = (sourceDigest: string, graph: CompiledPlantGraph, engine: ProcessPlantEngineKind): string => {
  let libraryDigest = libraryDigests[engine].get(graph)
  if (libraryDigest === undefined) {
    libraryDigest = hash({
      components: graph.components.map(({ id, kind, parameters, ports, semantics }) => ({ id, kind, parameters, ports, semantics })),
      variables: graph.variables,
      kindDefaults: readableKindDefaults(graph, engine),
    })
    libraryDigests[engine].set(graph, libraryDigest)
  }
  return hash({ sourceDigest, libraryDigest })
}
