import { scenarioDefinitionSchema, type ScenarioDefinition } from '../../../core/scenarios/definition.ts'
import { createScenarioRuntimeResolver } from '../../../core/scenarios/runtime-resolver.ts'
import { einsatzPack } from '../pack.ts'

const { publish } = createScenarioRuntimeResolver({ packs: [einsatzPack] })

/** A Definition as World stores it once published: its unit types' library types written out. Tests read built-in files so. */
export const publishedDefinition = (raw: unknown): ScenarioDefinition => publish(scenarioDefinitionSchema.parse(raw))
