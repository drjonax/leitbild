import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { newWorkspaceId } from '@leitbild/contracts'
import { createWorldApplicationAssembly } from '../src/app-assembly.ts'
import { scenarioAuthoringCatalogFor } from '../src/core/scenarios/authoring.ts'
import { compileScenarioDefinition } from '../src/core/scenarios/compiler.ts'
import type { ScenarioDefinition } from '../src/core/scenarios/definition.ts'
import { createLocalScenarioLibrary } from '../src/core/scenarios/library.ts'
import { createScenarioRuntimeResolver } from '../src/core/scenarios/runtime-resolver.ts'
import { createSimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { worldWorkspacePaths } from '../src/core/workspaces/paths.ts'
import { createDirectRoutingAdapter } from '../src/routing/direct-adapter.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'

const dataDir = await mkdtemp(join(tmpdir(), 'pinned-revision-start-'))
afterAll(() => rm(dataDir, { recursive: true, force: true }))

test('starting an older revision that no longer compiles is refused, naming the current revision to start', async () => {
  const routing = createDirectRoutingAdapter()
  const assembly = createWorldApplicationAssembly({ routing })
  const workspaceId = newWorkspaceId()
  const registry = createSimulationRunRegistry({
    dataDir, workspaceId,
    scenarioDefinitions: builtinScenarioDefinitions,
    compileScenarioDefinition: source => compileScenarioDefinition(source, assembly.packs, { routing }),
    scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(assembly.packs),
    runtimeAdapters: assembly.runtimeAdapters,
    scenarioRuntimeResolver: createScenarioRuntimeResolver({ packs: assembly.packs }),
  })
  try {
    await registry.listScenarios()
    const seed = (await registry.currentScenario('halden-emergency'))!
    // An older revision as an edit stored before every number had to be stated: a road speed factor left out.
    const older: ScenarioDefinition = structuredClone(seed.document)
    const { unitTypes } = older.packs.find(selection => selection.id === 'einsatz')!.config as { unitTypes: Array<{ components: { mobility?: Record<string, unknown> } }> }
    const road = unitTypes.find(type => type.components.mobility?.mode === 'road')!
    delete road.components.mobility!.speedFactor
    const library = createLocalScenarioLibrary({ workspaceId, rootDir: worldWorkspacePaths(dataDir, workspaceId).scenarios })
    const pinned = await library.update(older, seed.id)
    const current = await library.update({ ...seed.document, title: `${seed.document.title} again` }, pinned.id)

    const refusal = await registry.create({ scenarioId: 'halden-emergency', scenarioRevisionId: pinned.id }).then(() => undefined, (error: unknown) => error)
    expect(refusal).toBeInstanceOf(z.ZodError)
    const issues = (refusal as z.ZodError).issues
    expect(issues[0]!.message).toBe(`Scenario Revision ${pinned.id} of "halden-emergency" no longer compiles; start its current revision ${current.id} instead`)
    expect(issues.slice(1).map(issue => issue.message)).toContain('speedFactor is not stated; state it, because no default decides it')
  } finally {
    await registry.shutdown()
  }
})
