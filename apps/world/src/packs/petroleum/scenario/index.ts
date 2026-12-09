// Scenario codec of the petroleum pack: the `platform` item (owner decision 1, the skeleton is field-shaped).
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioSupport } from '../../../core/packs/protocol.ts'
import { checkField } from './assembly-rules.ts'
import { createPlatformObject } from './expand.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, petroleumPackId, platformItemSchema, platformPackDataSchema, type PetroleumConfig } from './model.ts'
import { applyWaivers, refusalError } from './refusals.ts'

/** Throws one z.ZodError with every unwaived whole-field refusal of the placed platforms. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const validatePlatforms = (objects: ReadonlyArray<OperationalObject>, config: PetroleumConfig, inputs: ScenarioInputs): void => {
  const platforms = objects
    .filter(object => object.packId === petroleumPackId)
    .map(object => platformPackDataSchema.parse(object.packData))
  const { refused } = applyWaivers(checkField(platforms, inputs).refusals, config)
  if (refused.length > 0) throw refusalError(refused)
}

export const petroleumScenarioSupport: PackScenarioSupport = {
  itemSchemas: { platform: platformItemSchema },
  expandItem: (raw, context) => ({
    objects: [createPlatformObject(platformItemSchema.parse(raw), context, readScenarioInputs(), petroleumConfigSchema.parse(context.packConfigs[petroleumPackId]))],
  }),
  validateInitialObjects: (objects, config) => validatePlatforms(objects, petroleumConfigSchema.parse(config), readScenarioInputs()),
}
