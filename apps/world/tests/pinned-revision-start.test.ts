import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { newWorkspaceId } from '@leitbild/contracts'
import { createWorldApplicationAssembly } from '../src/app-assembly.ts'
import { zodReason } from '../src/core/api/responses.ts'
import { scenarioAuthoringCatalogFor } from '../src/core/scenarios/authoring.ts'
import { compileScenarioDefinition } from '../src/core/scenarios/compiler.ts'
import type { ScenarioDefinition } from '../src/core/scenarios/definition.ts'
import { createLocalScenarioLibrary, type ScenarioLibrary } from '../src/core/scenarios/library.ts'
import { createScenarioRuntimeResolver } from '../src/core/scenarios/runtime-resolver.ts'
import { createSimulationRunRegistry, type SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { worldWorkspacePaths } from '../src/core/workspaces/paths.ts'
import { createDirectRoutingAdapter } from '../src/routing/direct-adapter.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'

const dataDir = await mkdtemp(join(tmpdir(), 'pinned-revision-start-'))
const workspaceId = newWorkspaceId()
let registry: SimulationRunRegistry
let library: ScenarioLibrary
let seed: Awaited<ReturnType<SimulationRunRegistry['currentScenario']>> & {}

beforeAll(async () => {
  const routing = createDirectRoutingAdapter()
  const assembly = createWorldApplicationAssembly({ routing })
  registry = createSimulationRunRegistry({
    dataDir, workspaceId,
    scenarioDefinitions: builtinScenarioDefinitions,
    compileScenarioDefinition: source => compileScenarioDefinition(source, assembly.packs, { routing }),
    scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(assembly.packs),
    runtimeAdapters: assembly.runtimeAdapters,
    scenarioRuntimeResolver: createScenarioRuntimeResolver({ packs: assembly.packs }),
  })
  await registry.listScenarios()
  seed = (await registry.currentScenario('halden-emergency'))!
  library = createLocalScenarioLibrary({ workspaceId, rootDir: worldWorkspacePaths(dataDir, workspaceId).scenarios })
})
afterAll(async () => {
  await registry.shutdown()
  await rm(dataDir, { recursive: true, force: true })
})

/** The bundled emergency exercise as an edit stored before every number had to be stated: a road speed factor left out. */
const leaning = (changes: Partial<ScenarioDefinition>): ScenarioDefinition => {
  const document: ScenarioDefinition = { ...structuredClone(seed.document), ...changes }
  const { unitTypes } = document.packs.find(selection => selection.id === 'einsatz')!.config as { unitTypes: Array<{ components: { mobility?: Record<string, unknown> } }> }
  delete unitTypes.find(type => type.components.mobility?.mode === 'road')!.components.mobility!.speedFactor
  return document
}
const refusalOf = (scenarioId: string, scenarioRevisionId: string) =>
  registry.create({ scenarioId, scenarioRevisionId: scenarioRevisionId as never }).then(() => undefined, (error: unknown) => error)
const speedFactor = 'speedFactor is not stated; state it, because no default decides it'

test('starting an older revision that no longer compiles is refused, naming the current revision to start', async () => {
  const pinned = await library.update(leaning({}), seed.id)
  const current = await library.update({ ...seed.document, title: `${seed.document.title} again` }, pinned.id)

  const refusal = await refusalOf('halden-emergency', pinned.id)
  expect(refusal).toBeInstanceOf(z.ZodError)
  const issues = (refusal as z.ZodError).issues
  expect(issues[0]).toMatchObject({ message: `Start the current revision ${current.id} instead: ${pinned.id} no longer compiles`, params: { code: 'scenario_revision_outdated' } })
  expect(issues.slice(1).map(issue => issue.message)).toContain(speedFactor)
})

test('when the current revision does not compile either, the refusal says so and lists what it needs, its id kept in the short reason', async () => {
  const id = `my-exercise-${'x'.repeat(116)}`
  const pinned = await library.create(leaning({ id }))
  const current = await library.update(leaning({ id, title: 'My exercise, renamed' }), pinned.id)

  const refusal = await refusalOf(id, pinned.id) as z.ZodError
  expect(refusal.issues[0]).toMatchObject({ message: `The current revision ${current.id} does not compile either: state what follows in it, then start it (${pinned.id} no longer compiles)`, params: { code: 'scenario_revision_outdated' } })
  expect(refusal.issues.slice(1).map(issue => issue.message)).toContain(speedFactor)
  expect(zodReason(refusal).split('; ')[0]).toContain(current.id)
})
