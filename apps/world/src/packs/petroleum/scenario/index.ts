// Scenario codec of the petroleum pack: the `platform` item (owner decision 1, the skeleton is field-shaped) and, from
// stage S2, the `connection` item (owner Q9 (a)).
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioSupport } from '../../../core/packs/protocol.ts'
import { checkField } from './assembly-rules.ts'
import { checkConnectedField, connectionItemSchema, connectionPackDataSchema, type ConnectedFieldCheck } from './connections.ts'
import { createConnectionObject, createPlatformObject } from './expand.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, petroleumPackId, platformItemSchema, platformPackDataSchema, type PetroleumConfig } from './model.ts'
import { z } from 'zod'
import { applyWaivers, refusalIssue, unusedWaiverIssues } from './refusals.ts'

/** Throws one z.ZodError with every unwaived whole-field refusal and every waiver that waived nothing (SE-29: item
 * expansion's waived entries plus the whole field's). S1 checks the platforms alone; S2 the platforms and the connection
 * items, and returns the field's compile log: the warnings (admitted, not counted) and the rows not evaluated. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const validatePlatforms = (objects: ReadonlyArray<OperationalObject>, config: PetroleumConfig, inputs: ScenarioInputs = readScenarioInputs()): Pick<ConnectedFieldCheck, 'warnings' | 'notEvaluated'> => {
  const data = objects.filter(object => object.packId === petroleumPackId).map(object => object.packData as Record<string, unknown>)
  const platforms = data.filter(packData => !('connection' in packData)).map(packData => platformPackDataSchema.parse(packData))
  const connections = data.filter(packData => 'connection' in packData).map(packData => connectionPackDataSchema.parse(packData).connection)
  const check = config.stage === 'S1' ? { ...checkField(platforms), warnings: [], notEvaluated: [] } : checkConnectedField({ platforms, connections }, inputs.s2, inputs.fluids)
  const { refused, waived } = applyWaivers(check.refusals, config)
  const issues = [...refused.map(refusalIssue), ...unusedWaiverIssues(config, [...platforms.flatMap(p => p.fieldCheck.waived), ...waived])]
  if (issues.length > 0) throw new z.ZodError(issues)
  return { warnings: check.warnings, notEvaluated: check.notEvaluated }
}

export const petroleumScenarioSupport: PackScenarioSupport = {
  itemSchemas: { platform: platformItemSchema, connection: connectionItemSchema },
  expandItem: (raw, context) => {
    const config = petroleumConfigSchema.parse(context.packConfigs[petroleumPackId])
    return {
      objects: [(raw as { type?: unknown }).type === 'connection'
        ? createConnectionObject(connectionItemSchema.parse(raw), context, readScenarioInputs(), config)
        : createPlatformObject(platformItemSchema.parse(raw), context, readScenarioInputs(), config)],
    }
  },
  validateInitialObjects: (objects, config) => { validatePlatforms(objects, petroleumConfigSchema.parse(config)) },
}
