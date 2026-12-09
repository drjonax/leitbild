// The skeleton's one read-only query: a platform's kernel truth without flows, on the Run clock.
import { z } from 'zod'
import { isoTimestampSchema, objectIdSchema } from '../../../core/model/index.ts'
import { rejectCapabilityTarget } from '../../../simulation/capability-rejection.ts'
import { defineSimulationQueryCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import { platformStateQueryId } from './ids.ts'
import { platformState, type PlatformCatalogue } from './projection.ts'
import type { RunTimeMapping } from './clock.ts'

const inputSchema = z.object({ objectId: objectIdSchema }).strict()
const pressures = z.record(z.string(), z.number().finite())
const outputSchema = z.object({
  objectId: z.string(),
  process: z.enum(['s1-train', 'none']),
  simulationTime: isoTimestampSchema,
  time_s: z.number().finite(),
  pressures_Pa: pressures,
  setPoints_Pa: pressures,
  loops: z.array(z.object({ loopTag: z.string(), volumeId: z.string(), rangeLow_Pa: z.number().finite(), rangeHigh_Pa: z.number().finite() }).strict()),
  alarms: z.array(z.object({
    alarmId: z.string(), tag: z.string(), volumeId: z.string(), direction: z.enum(['high', 'low']),
    active: z.boolean(), since: isoTimestampSchema.optional(), limit_Pa: z.number().finite(), priority: z.string(),
  }).strict()),
}).strict()

export const platformStateCapability = defineSimulationQueryCapability({
  id: platformStateQueryId,
  title: 'Read platform state',
  description: 'A platform\'s kernel state at its simulation time: held pressures by volume, pressure-loop set points with their ranges, and alarms with limit, priority and since when active. Pascals; read-only, never advances the simulation.',
  readScope: 'object',
  input: inputSchema,
  output: outputSchema,
  inspectObjectIds: raw => [inputSchema.parse(raw).objectId],
})

export const answerPlatformState = (
  field: Field,
  catalogues: ReadonlyMap<string, PlatformCatalogue>,
  time: RunTimeMapping,
  raw: unknown,
): unknown => {
  const { objectId } = inputSchema.parse(raw)
  const catalogue = catalogues.get(objectId)
  const subsystem = field.subsystems.find(item => item.plantId === objectId)
  if (catalogue === undefined || subsystem === undefined) return rejectCapabilityTarget(`No platform ${objectId}; platform ids are this Run's objects of the petroleum category.`)
  return platformState(subsystem, catalogue, time)
}
