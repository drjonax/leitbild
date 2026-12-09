import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newWorkspaceId } from '@leitbild/contracts'
import { z } from 'zod'
import { createWorldApplicationAssembly } from '../src/app-assembly.ts'
import { scenarioAuthoringCatalogFor } from '../src/core/scenarios/authoring.ts'
import { compileScenarioDefinition } from '../src/core/scenarios/compiler.ts'
import type { ScenarioDefinition } from '../src/core/scenarios/definition.ts'
import { createScenarioRuntimeResolver } from '../src/core/scenarios/runtime-resolver.ts'
import { createSimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { createDirectRoutingAdapter } from '../src/routing/direct-adapter.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const unitTypesOf = (definition: ScenarioDefinition | undefined) =>
  (definition!.packs.find(selection => selection.id === 'einsatz')!.config as { readonly unitTypes: ReadonlyArray<Record<string, unknown>> }).unitTypes
const supply = builtinScenarioDefinitions.find(definition => definition.id === 'supply-run')!
const authored = (id: string, unitTypes: ReadonlyArray<Record<string, unknown>>): ScenarioDefinition => ({
  ...supply, id, packs: supply.packs.map(selection => selection.id === 'einsatz' ? { ...selection, config: { ...selection.config as object, unitTypes } } : selection),
})

test('a Definition is stored published when it is seeded, created, previewed and updated: every library type written out and noted', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'scenario-publish-'))
  const routing = createDirectRoutingAdapter(), assembly = createWorldApplicationAssembly({ routing })
  const registry = createSimulationRunRegistry({
    dataDir, workspaceId: newWorkspaceId(), scenarioDefinitions: [supply], runtimeAdapters: assembly.runtimeAdapters,
    compileScenarioDefinition: source => compileScenarioDefinition(source, assembly.packs, { routing }),
    scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(assembly.packs), scenarioRuntimeResolver: createScenarioRuntimeResolver({ packs: assembly.packs }),
  })
  cleanups.push(async () => { await registry.shutdown(); await rm(dataDir, { recursive: true, force: true }) })

  const seeded = unitTypesOf((await registry.currentScenario('supply-run'))?.document)
  expect(seeded.map(type => [type.id, type.is, type['expanded-from'], type.label])).toEqual([['depot', undefined, 'depot', 'Depot'], ['supply-truck', undefined, 'supply-truck', 'Supply truck']])

  const written = (types: ReadonlyArray<Record<string, unknown>>) => types.map(type => [type.id, type.is, type['expanded-from']])
  const created = await registry.createScenario(authored('publish-example', [...unitTypesOf(supply), { id: 'slow-truck', is: 'supply-truck', components: { mobility: { speedFactor: 0.5 } } }]))
  expect(written(unitTypesOf(created.document)).at(-1)).toEqual(['slow-truck', undefined, 'supply-truck'])
  expect((await registry.previewScenario(authored('publish-preview', unitTypesOf(supply)))).initialInventory.length).toBeGreaterThan(0)
  const updated = await registry.updateScenario(authored('publish-example', [...unitTypesOf(supply), { id: 'fast-truck', is: 'supply-truck' }]), created.id)
  expect(written(unitTypesOf(updated.document)).at(-1)).toEqual(['fast-truck', undefined, 'supply-truck'])

  const refused = await registry.createScenario(authored('publish-refused', [{ id: 'odd', is: 'no-such-type' }])).catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(z.ZodError)
  expect((refused as z.ZodError).issues.map(issue => [issue.path.join('.'), issue.message.split(':')[0]])).toEqual([['packs.0.config.unitTypes.0', 'library_type_refused']])
})
