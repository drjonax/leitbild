import type { ModuleFeaturedDefinitionCollection } from '@leitbild/contracts'
import { externalScreensFor, type ExternalScreens } from './core/api/external-screens-api.ts'
import type { WorldPack } from './core/packs/protocol.ts'
import type { ScenarioDefinition } from './core/scenarios/definition.ts'
import { createScenarioRuntimeResolver } from './core/scenarios/runtime-resolver.ts'
import { builtinScenarioDefinitions } from './scenarios/definitions.ts'
import { builtinFeaturedScenarioDefinitionsFor } from './scenarios/featured.ts'
import { liveSurfaceItems } from './scenarios/live-surfaces.ts'

/**
 * What World starts with (`src/index.ts`): the bundled Scenarios published
 * once through the installed Packs, as every Workspace stores them, and the
 * featured list and the live screens, which name those exact revisions.
 */
export const builtinWorldStartup = (packs: ReadonlyArray<WorldPack>): {
  readonly scenarioDefinitions: ReadonlyArray<ScenarioDefinition>
  readonly featuredDefinitions: ModuleFeaturedDefinitionCollection
  readonly externalScreens: ExternalScreens
} => {
  const scenarioDefinitions = builtinScenarioDefinitions.map(createScenarioRuntimeResolver({ packs }).publish)
  return {
    scenarioDefinitions,
    featuredDefinitions: builtinFeaturedScenarioDefinitionsFor(scenarioDefinitions),
    externalScreens: externalScreensFor(liveSurfaceItems, scenarioDefinitions),
  }
}
