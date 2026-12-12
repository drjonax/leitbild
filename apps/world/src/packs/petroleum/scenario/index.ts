// Scenario codec of the petroleum pack: the `platform` item (owner decision 1, the skeleton is field-shaped).
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioSupport } from '../../../core/packs/protocol.ts'
import { checkField } from './assembly-rules.ts'
import { unsupported } from '../kernel/unsupported.ts'
import { createPlatformObject } from './expand.ts'
import { readScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, petroleumPackId, platformItemSchema, platformPackDataSchema, type PetroleumConfig } from './model.ts'
import { z } from 'zod'
import { applyWaivers, refusalIssue, unusedWaiverIssues } from './refusals.ts'

/** Throws one z.ZodError with every unwaived whole-field refusal of the placed platforms and every waiver that waived
 * nothing (SE-29: item expansion's waived entries plus the whole field's). */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const validatePlatforms = (objects: ReadonlyArray<OperationalObject>, config: PetroleumConfig): void => {
  if (config.stage !== 'S1') return unsupported('assembly-s2', `the whole-field check of stage ${config.stage}`)
  const platforms = objects
    .filter(object => object.packId === petroleumPackId)
    .map(object => platformPackDataSchema.parse(object.packData))
  const { refused, waived } = applyWaivers(checkField(platforms).refusals, config)
  const issues = [...refused.map(refusalIssue), ...unusedWaiverIssues(config, [...platforms.flatMap(p => p.fieldCheck.waived), ...waived])]
  if (issues.length > 0) throw new z.ZodError(issues)
}

export const petroleumScenarioSupport: PackScenarioSupport = {
  itemSchemas: { platform: platformItemSchema },
  expandItem: (raw, context) => ({
    objects: [createPlatformObject(platformItemSchema.parse(raw), context, readScenarioInputs(), petroleumConfigSchema.parse(context.packConfigs[petroleumPackId]))],
  }),
  validateInitialObjects: (objects, config) => validatePlatforms(objects, petroleumConfigSchema.parse(config)),
}
