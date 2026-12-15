// Scenario codec of the petroleum pack: the `platform` item (owner decision 1, the skeleton is field-shaped) and, from
// stage S2, the `connection` item (owner Q9 (a)).
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioSupport } from '../../../core/packs/protocol.ts'
import { checkField } from './assembly-rules.ts'
import { checkConnectedField, connectionItemSchema, fieldConnectionOf, petroleumObjectData, type ConnectedFieldCheck } from './connections.ts'
import { createConnectionObject, createPlatformObject } from './expand.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, petroleumPackId, platformItemSchema, type PetroleumConfig, type PlatformPackData } from './model.ts'
import { z } from 'zod'
import { applyWaivers, refusalIssue, unusedWaiverIssues } from './refusals.ts'

const petroleumData = (objects: ReadonlyArray<OperationalObject>) => objects.filter(object => object.packId === petroleumPackId).map(object => petroleumObjectData(object.packData))
const platformsOf = (objects: ReadonlyArray<OperationalObject>): PlatformPackData[] => petroleumData(objects).flatMap(entry => entry.kind === 'platform' ? [entry.data] : [])

/** Throws one z.ZodError with every unwaived whole-field refusal and every waiver that waived nothing (SE-29: item
 * expansion's waived entries plus the whole field's). S1 checks the platforms alone; S2 the platforms and the connection
 * items, and returns the field's compile log: the warnings (admitted, not counted; each also on its connection object's
 * packData), the rows not evaluated, and the values derived where no block states them (SE-02: tag prefixes). */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const validatePlatforms = (objects: ReadonlyArray<OperationalObject>, config: PetroleumConfig, inputs: ScenarioInputs = readScenarioInputs()): Pick<ConnectedFieldCheck, 'warnings' | 'notEvaluated'> & { readonly derived: ReadonlyArray<{ readonly plantId: string; readonly field: 'tagPrefix'; readonly value: string; readonly source: string }> } => {
  const platforms = platformsOf(objects)
  const connections = petroleumData(objects).flatMap(entry => entry.kind === 'connection' ? [fieldConnectionOf(entry.data)] : [])
  const check = config.stage === 'S1' ? { ...checkField(platforms), warnings: [], notEvaluated: [] } : checkConnectedField({ platforms, connections }, inputs.s2, inputs.fluids)
  const { refused, waived } = applyWaivers(check.refusals, config)
  const issues = [...refused.map(refusalIssue), ...unusedWaiverIssues(config, [...platforms.flatMap(p => p.fieldCheck.waived), ...waived])]
  if (issues.length > 0) throw new z.ZodError(issues)
  const derived = platforms.flatMap(({ definition, tagPrefix }) => tagPrefix?.source.startsWith('derived') ? [{ plantId: definition.id, field: 'tagPrefix' as const, ...tagPrefix }] : [])
  return { warnings: check.warnings, notEvaluated: check.notEvaluated, derived }
}

export const petroleumScenarioSupport: PackScenarioSupport = {
  itemSchemas: { platform: platformItemSchema, connection: connectionItemSchema },
  /** A connection item expands after its two platforms: its warnings are read on them (SE-01). */
  referencedObjects: spec => { const item = connectionItemSchema.safeParse(spec); return item.success ? [item.data.from.plantId, item.data.to.plantId] : [] },
  expandItem: (raw, context) => {
    const config = petroleumConfigSchema.parse(context.packConfigs[petroleumPackId])
    return {
      objects: [(raw as { type?: unknown }).type === 'connection'
        ? createConnectionObject(connectionItemSchema.parse(raw), context, readScenarioInputs(), config, platformsOf(context.objects))
        : createPlatformObject(platformItemSchema.parse(raw), context, readScenarioInputs(), config)],
    }
  },
  validateInitialObjects: (objects, config) => { validatePlatforms(objects, petroleumConfigSchema.parse(config)) },
}
