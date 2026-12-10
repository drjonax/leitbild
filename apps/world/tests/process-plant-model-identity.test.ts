import { describe, expect, test } from 'bun:test'
import { compileProcessPlant, createProcessPlantRuntime, createPwrReferencePlantDefinition } from '../src/packs/process-plant/index.ts'
import { canonicalJson } from '../src/core/model/canonical-json.ts'
import { processPlantModelDigest, processPlantSourceDigest, readableKindDefaults } from '../src/packs/process-plant/model-identity.ts'
import { kindDefaultsOf } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { processPlantAutomationDigest } from '../src/packs/process-plant/evidence-frame.ts'
import type { CompiledPlantGraph } from '../src/packs/process-plant/graph/index.ts'

const plant = compileProcessPlant(createPwrReferencePlantDefinition({ id: 'plant:identity', loopCount: 4 }))
const source = processPlantSourceDigest(plant.sourceGraph)
const digest = (graph: CompiledPlantGraph): string => processPlantModelDigest(source, graph, 'ts')

describe('resolved Process Plant model identity', () => {
  test('covers the resolved variable table, including changes without a source graph edit', () => {
    const changed = {
      ...plant.graph,
      variables: plant.graph.variables.map((entry, index) => index === 0
        ? { ...entry, descriptor: { ...entry.descriptor, writable: !entry.descriptor.writable } }
        : entry),
    }
    expect(digest(plant.graph)).toBe(plant.modelDigest)
    expect(digest(changed)).not.toBe(plant.modelDigest)
    expect(digest({ ...plant.graph, variables: [...plant.graph.variables].reverse() })).not.toBe(plant.modelDigest)
    expect(digest({ ...plant.graph, variables: plant.graph.variables.slice(1) })).not.toBe(plant.modelDigest)
  })

  test('includes component defaults, ports and compiled semantic contribution', () => {
    const changed = (replace: (component: CompiledPlantGraph['components'][number]) => CompiledPlantGraph['components'][number]) => ({
      ...plant.graph, components: plant.graph.components.map((component, index) => index === 0 ? replace(component) : component),
    })
    expect(digest(changed(component => ({ ...component, parameters: { ...(component.parameters as object), changedDefault: 1 } })))).not.toBe(plant.modelDigest)
    expect(digest(changed(component => ({ ...component, ports: {} })))).not.toBe(plant.modelDigest)
    expect(digest(changed(component => ({ ...component, semantics: { ...component.semantics, keyValues: [] } })))).not.toBe(plant.modelDigest)
  })

  test('keeps operator wording outside numerical identity', () => {
    const renamed = { ...plant.sourceGraph, components: plant.sourceGraph.components.map(component => ({
      ...component, metadata: { ...component.metadata, presentation: { ...component.metadata?.presentation, shortLabel: 'Operator wording' } },
    })) }
    expect(processPlantSourceDigest(renamed)).toBe(source)
    expect(digest({ ...plant.graph, components: plant.graph.components.map(component => ({ ...component, label: 'Operator wording' })) })).toBe(plant.modelDigest)
    const physical = { ...plant.sourceGraph, timestep: { ...plant.sourceGraph.timestep, fixedStepMs: plant.sourceGraph.timestep.fixedStepMs + 1 } }
    expect(processPlantSourceDigest(physical)).not.toBe(source)
  })

  test('is the same whichever order an object\'s keys were written in, and differs with any value (step 8)', () => {
    // Every object rebuilt with its keys in reverse order, lists kept as they are.
    const reversed = <T>(value: T): T => (Array.isArray(value) ? value.map(reversed)
      : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reversed(inner)])) : value) as T
    expect(JSON.stringify(reversed(plant.sourceGraph))).not.toBe(JSON.stringify(plant.sourceGraph))
    expect(processPlantSourceDigest(reversed(plant.sourceGraph))).toBe(source)
    expect(digest(reversed(plant.graph))).toBe(plant.modelDigest)
    expect(processPlantAutomationDigest(reversed(plant.automation))).toBe(processPlantAutomationDigest(plant.automation))
    const pressurizer = plant.sourceGraph.components.findIndex(component => component.id === 'pressurizer')
    const changed = { ...plant.sourceGraph, components: plant.sourceGraph.components.map((component, index) => index === pressurizer ? { ...component, parameters: { ...(component.parameters as object), reliefSetpointMPa: 16.3 } } : component) }
    expect(processPlantSourceDigest(changed)).not.toBe(source)
    expect(canonicalJson({ b: 1, a: { d: [2, { f: 3, e: undefined }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"f":3}]},"b":1}')
  })

  test('holds the library defaults the graph can read: of kinds present, keys some component of the kind does not state (step 8)', () => {
    const readable = readableKindDefaults(plant.graph, 'ts')
    const kinds = new Set(plant.graph.components.map(component => String(component.kind)))
    expect(Object.keys(readable).sort()).toEqual([...kinds].sort())
    for (const kind of kinds) {
      const stated = plant.graph.components.filter(component => String(component.kind) === kind).map(component => component.parameters as Record<string, unknown>)
      for (const [key, entry] of kindDefaultsOf(kind)) {
        expect(readable[kind]![key]).toBe(stated.some(parameters => parameters[key] === undefined) ? entry.value : undefined)
      }
    }
    // A default some component reads, and one every component overrides, both exist in the reference plant.
    expect(Object.values(readable).some(defaults => Object.keys(defaults).length > 0)).toBe(true)
    expect([...kinds].some(kind => Object.keys(readable[kind]!).length < kindDefaultsOf(kind).size)).toBe(true)
    // Every component of a kind stating a key takes that key's default out.
    const [kind, key] = Object.entries(readable).flatMap(([kind, defaults]) => Object.keys(defaults).map(key => [kind, key] as const))[0]!
    const stating = { ...plant.graph, components: plant.graph.components.map(component => String(component.kind) === kind ? { ...component, parameters: { ...(component.parameters as object), [key]: 1 } } : component) }
    expect(readableKindDefaults(stating, 'ts')[kind]![key]).toBeUndefined()
  })

  test('refuses a checkpoint with a changed library identity before assigning its slots', () => {
    const runtime = createProcessPlantRuntime({ system: plant })
    const changedGraph = { ...plant.graph, variables: plant.graph.variables.slice(1) }
    const changedPlant = { ...plant, graph: changedGraph, modelDigest: digest(changedGraph) }
    expect(() => createProcessPlantRuntime({ system: changedPlant, restoredCheckpoint: runtime.checkpoint() })).toThrow('does not match Plant model')
    const restored = createProcessPlantRuntime({ system: plant, restoredCheckpoint: runtime.checkpoint() })
    expect(restored.checkpoint()).toEqual(runtime.checkpoint())
  })
})
