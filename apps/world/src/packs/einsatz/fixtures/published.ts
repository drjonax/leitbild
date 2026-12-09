import { scenarioDefinitionSchema, type ScenarioDefinition } from '../../../core/scenarios/definition.ts'
import { publishScenarioDefinition } from '../../../core/scenarios/publish.ts'
import { einsatzPackId } from '../ids.ts'
import { einsatzPack } from '../pack.ts'

/** A Definition as World stores it once published: its unit types' library types written out. Tests read built-in files so. */
export const publishedDefinition = (raw: unknown): ScenarioDefinition =>
  publishScenarioDefinition(scenarioDefinitionSchema.parse(raw), new Map([[einsatzPackId, einsatzPack]]))
