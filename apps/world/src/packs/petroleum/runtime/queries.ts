// The skeleton's one read-only query: a platform's kernel truth without flows, on the Run clock. Loop set points and
// ranges are in each loop's unit; held pressures and alarm limits in pascals.
import { z } from 'zod'
import { isoTimestampSchema, objectIdSchema } from '../../../core/model/index.ts'
import { rejectCapabilityTarget } from '../../../simulation/capability-rejection.ts'
import { defineSimulationQueryCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import type { RunTimeMapping } from './clock.ts'
import { platformStateQueryId } from './ids.ts'

const inputSchema = z.object({ objectId: objectIdSchema }).strict()
const finite = z.number().finite()
const outputSchema = z.object({
  objectId: z.string(),
  process: z.enum(['s1-train', 'none']),
  simulationTime: isoTimestampSchema,
  time_s: finite,
  pressures_Pa: z.record(z.string(), finite),
  setPoints: z.record(z.string(), finite),
  loops: z.array(z.object({ loopTag: z.string(), volumeId: z.string(), unit: z.string(), rangeLow: finite, rangeHigh: finite }).strict()),
  alarms: z.array(z.object({
    alarmId: z.string(), tag: z.string(), volumeId: z.string(), direction: z.enum(['high', 'low']),
    active: z.boolean(), since: isoTimestampSchema.optional(), limit_Pa: finite, priority: z.string(),
  }).strict()),
}).strict()
export type PlatformState = z.output<typeof outputSchema>

export const platformStateCapability = defineSimulationQueryCapability({
  id: platformStateQueryId,
  title: 'Read platform state',
  description: 'A platform\'s kernel state at its simulation time: held pressures by volume (Pa), loop set points with their unit and range, and alarms with limit (Pa), priority and since when active. Read-only, never advances the simulation.',
  readScope: 'object',
  input: inputSchema,
  output: outputSchema,
  inspectObjectIds: raw => [inputSchema.parse(raw).objectId],
})

/** A platform's process truth from the kernel, keyed by its plantId, at the simulation time of its last scan. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const platformState = (field: Field, plantId: string, time: RunTimeMapping): PlatformState => {
  const truth = field.truth(plantId)
  return {
    objectId: plantId,
    process: field.get(plantId).process,
    simulationTime: time.toRun(truth.time_s),
    time_s: truth.time_s,
    pressures_Pa: { ...truth.pressures_Pa },
    setPoints: Object.fromEntries(truth.loops.map(loop => [loop.loopTag, loop.setPoint])),
    loops: truth.loops.map(({ loopTag, volumeId, unit, rangeLow, rangeHigh }) => ({ loopTag, volumeId, unit, rangeLow, rangeHigh })),
    alarms: truth.alarms.map(({ alarmId, tag, volumeId, direction, active, since_s, limit, priority }) => ({
      alarmId, tag, volumeId, direction, active, ...(since_s === undefined ? {} : { since: time.toRun(since_s) }), limit_Pa: limit, priority,
    })),
  }
}

/** The query's answer; a platform the Run lacks is refused as an unknown target. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const answerPlatformState = (field: Field, time: RunTimeMapping, raw: unknown): PlatformState => {
  const { objectId } = inputSchema.parse(raw)
  if (!field.subsystems.some(item => item.plantId === objectId)) return rejectCapabilityTarget(`No platform ${objectId}; platform ids are this Run's objects of the petroleum category.`)
  return platformState(field, objectId, time)
}
