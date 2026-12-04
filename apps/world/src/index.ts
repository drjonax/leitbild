import { createWorldApplicationAssembly } from './app-assembly.ts'
import { createGuidePromptEvidenceReader } from './core/guides/prompt-evidence.ts'
import { createServer } from './core/api/server.ts'
import { scenarioAuthoringCatalogFor } from './core/scenarios/authoring.ts'
import { compileScenarioDefinition } from './core/scenarios/compiler.ts'
import { createScenarioRuntimeResolver } from './core/scenarios/runtime-resolver.ts'
import { createWorldModuleState } from './core/workspaces/module-state.ts'
import { createWorldWorkspaceRuntimeRegistry } from './core/workspaces/runtime-registry.ts'
import { createConfiguredProcedureSourceService } from './procedure-sources.ts'
import { createRoutingAdapterFromEnv } from './routing/config.ts'
import { builtinScenarioDefinitions } from './scenarios/definitions.ts'
import { builtinFeaturedScenarioDefinitions } from './scenarios/featured.ts'
import { liveSurfaceItems } from './scenarios/live-surfaces.ts'
import { externalScreensFor } from './core/api/external-screens-api.ts'
import { startExternalRunSweep } from './core/workspaces/external-run-sweep.ts'
import { builtUiPath, readServedUiBuild } from './core/api/served-ui.ts'

const routing = createRoutingAdapterFromEnv()
const assembly = createWorldApplicationAssembly({ routing })
const worldPacks = assembly.packs
const scenarioRuntimeResolver = createScenarioRuntimeResolver({ packs: worldPacks })

const dataDir = process.env.LEITBILD_DATA_DIR ?? 'data'
const workspaceHostUrl = process.env.WORKSPACE_HOST_URL
if (workspaceHostUrl === undefined) {
  throw new Error('WORKSPACE_HOST_URL is required: World is entered through the Workspace Host')
}
// The UI this process serves, read once: every page learns it, and a page that runs another reloads (core/ui-build.ts).
const uiBuild = await readServedUiBuild(builtUiPath)
if (uiBuild === null) console.warn(`World serves no pages: no UI is built in ${builtUiPath}`)
const moduleState = createWorldModuleState({ dataDir })
const workspaces = createWorldWorkspaceRuntimeRegistry({
  dataDir,
  readGuidePromptEvidence: createGuidePromptEvidenceReader(workspaceHostUrl),
  moduleState,
  scenarioRuntimeResolver,
  scenarioDefinitions: builtinScenarioDefinitions,
  compileScenarioDefinition: source => compileScenarioDefinition(source, worldPacks, { routing }),
  scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(worldPacks),
  runtimeAdapters: assembly.runtimeAdapters,
  workspaceCapabilities: worldPacks.flatMap(pack => pack.workspaceCapabilities ?? []),
  procedureSourceService: createConfiguredProcedureSourceService({ dataDir }),
})

const server = createServer({
  workspaces, featuredDefinitions: builtinFeaturedScenarioDefinitions, workspaceHostUrl, ...(uiBuild === null ? {} : { uiBuild }),
  externalScreens: externalScreensFor(liveSurfaceItems, builtinScenarioDefinitions),
})
const stopExternalRunSweep = startExternalRunSweep({ workspaces })

let shuttingDown = false
const shutdown = (): void => {
  if (shuttingDown) return
  shuttingDown = true
  stopExternalRunSweep()
  void server.stop().then(() => process.exit(0), error => {
    console.error('World shutdown failed:', error)
    process.exit(1)
  })
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

console.log(`Leitbild running at http://localhost:${server.port}`)
