// The read-only queries: a platform's kernel truth without flows, on the Run clock (every value, set point, range and
// alarm limit with its variable id and unit; held pressures also in pascals), and its component flows in mol/s (LB-10).
import { z } from 'zod'
import { isoTimestampSchema, objectIdSchema } from '../../../core/model/index.ts'
import { rejectCapabilityTarget } from '../../../simulation/capability-rejection.ts'
import { defineSimulationQueryCapability } from '../../../simulation/capabilities.ts'
import { op01FluidBasis } from '../blocks/op01-fluid-basis.ts'
import { runningFieldClosure } from '../kernel/case/rc47.ts'
import type { ConnectedField, Field } from '../kernel/network/field.ts'
import { platformProcesses } from '../scenario/model.ts'
import { quantityOf, volumeOf } from '../kernel/network/variables.ts'
import type { RunTimeMapping } from './clock.ts'
import { fieldClosureQueryId, platformStateQueryId, streamFlowsQueryId } from './ids.ts'

const inputSchema = z.object({ objectId: objectIdSchema }).strict()
const finite = z.number().finite()
const outputSchema = z.object({
  objectId: z.string(),
  process: z.enum(platformProcesses),
  simulationTime: isoTimestampSchema,
  time_s: finite,
  pressures_Pa: z.record(z.string(), finite),
  /** Every read-port variable the platform holds (F1 adds the entry vessel's levels), in its unit (HF-14). */
  values: z.array(z.object({ variableId: z.string(), volumeId: z.string(), quantity: z.enum(['pressure', 'level', 'travel', 'status', 'mass', 'temperature', 'speed', 'flow', 'volume-flow']), unit: z.string(), value: finite }).strict()),
  setPoints: z.record(z.string(), finite),
  loops: z.array(z.object({ loopTag: z.string(), variableId: z.string(), volumeId: z.string(), unit: z.string(), rangeLow: finite, rangeHigh: finite, externalSetPoint: finite.optional(), mode: z.string().optional(), output_fraction: finite.optional() }).strict()),
  /** F2: each valve's travel, an on/off valve's last order and the latched shutdowns that hold it; the drives. A blowdown valve
   * that is open: `flow_kg_per_s` to the flare from the volume it `empties`, whose pressure falls in `pressures_Pa`; or, where
   * the model passes nothing through it, `flow`, so that a pressure that stays up isn't read as a valve that failed. */
  valves: z.array(z.object({ tag: z.string(), travel_fraction: finite, command: z.string().optional(), feedback: z.enum(['open', 'closed', 'between']).optional(), moving: z.boolean().optional(), fault: z.enum(['stuck', 'no-signal', 'stops-short']).optional(), heldBy: z.array(z.string()).optional(), flow: z.literal('not-calculated').optional(), flow_kg_per_s: finite.optional(), empties: z.string().optional() }).strict()).optional(),
  /** F2: the latched shutdown levels and single shutdowns, with the causes that latched each first. */
  shutdowns: z.array(z.object({ tag: z.string(), at_s: finite.optional(), firstOut: z.array(z.string()), activatedBy: z.string().optional() }).strict()).optional(),
  drives: z.array(z.object({ tag: z.string(), running: z.boolean(), heldBy: z.array(z.string()) }).strict()).optional(),
  alarms: z.array(z.object({
    alarmId: z.string(), tag: z.string(), variableId: z.string(), volumeId: z.string(), unit: z.string(), direction: z.enum(['high', 'low']),
    active: z.boolean(), since: isoTimestampSchema.optional(), limit: finite, priority: z.string(),
    /** F1: the AS-1 phase (`clearedAcknowledged` is `normal`); F0 alarms have none. */
    phase: z.enum(['normal', 'activeUnacknowledged', 'activeAcknowledged', 'clearedUnacknowledged', 'suppressed']).optional(),
    /** F2: the causes that latched a shutdown level first, on its alarm while it stands. */
    firstOutCauseIds: z.array(z.string()).optional(),
  }).strict()),
}).strict()
export type PlatformState = z.output<typeof outputSchema>

export const platformStateCapability = defineSimulationQueryCapability({
  id: platformStateQueryId,
  title: 'Read platform state',
  description: 'A platform\'s kernel state at its simulation time: held pressures by volume (Pa), every value it holds with its variable id, quantity and unit (F1: the entry vessel\'s levels in m), loop set points with their variable, unit and range, and alarms with their variable, unit, limit, priority, since when active and (F1) their phase. Read-only, never advances the simulation.',
  readScope: 'object',
  input: inputSchema,
  output: outputSchema,
  inspectObjectIds: raw => [inputSchema.parse(raw).objectId],
})

/** A platform's process truth from the kernel, keyed by its plantId, at the simulation time of its last scan. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const platformState = (field: Pick<Field, 'truth' | 'get'>, plantId: string, time: RunTimeMapping): PlatformState => {
  const truth = field.truth(plantId)
  return {
    objectId: plantId,
    process: field.get(plantId).process,
    simulationTime: time.toRun(truth.time_s),
    time_s: truth.time_s,
    pressures_Pa: { ...truth.pressures_Pa },
    values: truth.values.map(({ variableId, unit, value }) => ({ variableId, volumeId: volumeOf(variableId), quantity: quantityOf(variableId).quantity, unit, value })),
    setPoints: Object.fromEntries(truth.loops.map(loop => [loop.loopTag, loop.setPoint])),
    loops: truth.loops.map(({ loopTag, variableId, volumeId, unit, rangeLow, rangeHigh, externalSetPoint, mode, output_fraction }) => ({ loopTag, variableId, volumeId, unit, rangeLow, rangeHigh, ...(externalSetPoint === undefined ? {} : { externalSetPoint }), ...(mode === undefined ? {} : { mode }), ...(output_fraction === undefined ? {} : { output_fraction }) })),
    ...(truth.valves === undefined ? {} : { valves: truth.valves.map(({ heldBy, command, ...v }) => ({ ...v, ...(command === undefined ? {} : { command }), ...(heldBy === undefined ? {} : { heldBy: [...heldBy] }) })) }),
    ...(truth.shutdowns === undefined ? {} : { shutdowns: truth.shutdowns.map(({ tag, at_s, firstOut, activatedBy }) => ({ tag, firstOut: [...firstOut], ...(at_s === undefined ? {} : { at_s }), ...(activatedBy === undefined ? {} : { activatedBy }) })) }),
    ...(truth.drives === undefined ? {} : { drives: truth.drives.map(d => ({ ...d, heldBy: [...d.heldBy] })) }),
    alarms: truth.alarms.map(({ alarmId, tag, variableId, volumeId, unit, direction, active, since_s, limit, priority, phase, firstOutCauseIds }) => ({
      alarmId, tag, variableId, volumeId, unit, direction, active, ...(since_s === undefined ? {} : { since: time.toRun(since_s) }), limit, priority, ...(phase === undefined ? {} : { phase }), ...(firstOutCauseIds === undefined ? {} : { firstOutCauseIds: [...firstOutCauseIds] }),
    })),
  }
}

/** The queried platform id; a platform the Run lacks is refused as an unknown target. */
const platformOf = (field: Pick<Field, 'subsystems'>, raw: unknown): string => {
  const { objectId } = inputSchema.parse(raw)
  return field.subsystems.some(item => item.plantId === objectId) ? objectId : rejectCapabilityTarget(`No platform ${objectId}; platform ids are this Run's objects of the petroleum category.`)
}

/** The query's answer. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const answerPlatformState = (field: Pick<Field, 'subsystems' | 'truth' | 'get'>, time: RunTimeMapping, raw: unknown): PlatformState => platformState(field, platformOf(field, raw), time)

const flowsSchema = z.record(z.string(), z.array(finite))
const streamFlowsSchema = z.object({
  objectId: z.string(), simulationTime: isoTimestampSchema, time_s: finite, componentOrder: z.array(z.string()),
  entry: z.array(finite), streams: flowsSchema, boundaries: flowsSchema,
  imposed: z.array(z.object({ streamId: z.string(), drawnFrom: z.string() }).strict()),
}).strict()
export type StreamFlows = z.output<typeof streamFlowsSchema>

export const streamFlowsCapability = defineSimulationQueryCapability({
  id: streamFlowsQueryId,
  title: 'Read platform stream flows',
  description: 'A platform\'s process truth as component molar flows, mol/s, in componentOrder (op01-fluid-basis#components): per outlet stream id and internal edge id, per boundary it leaves at, and the entry stream, at its simulation time; the edges whose flow the kernel imposed. A platform without a process is refused. Read-only, never advances the simulation.',
  readScope: 'object',
  input: inputSchema,
  output: streamFlowsSchema,
  inspectObjectIds: raw => [inputSchema.parse(raw).objectId],
})

/** The kernel's flows of the last scan as plain arrays; a platform with no process carries none and is refused. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const answerStreamFlows = (field: Pick<Field, 'subsystems' | 'truth'>, time: RunTimeMapping, raw: unknown): StreamFlows => {
  const objectId = platformOf(field, raw)
  const { flows, ...truth } = field.truth(objectId)
  if (flows === undefined) return rejectCapabilityTarget(`Platform ${objectId} has no process in this stage, so it carries no stream flows.`)
  const plain = (map: ReadonlyMap<string, Float64Array>) => Object.fromEntries([...map].map(([id, n]) => [id, [...n]]))
  return {
    objectId, simulationTime: time.toRun(truth.time_s), time_s: truth.time_s, componentOrder: [...op01FluidBasis.get('components')],
    entry: [...flows.entry], streams: plain(flows.streams), boundaries: plain(flows.boundaries),
    imposed: flows.imposed.map(({ streamId, drawnFrom }) => ({ streamId, drawnFrom })),
  }
}

const fieldClosureSchema = z.object({ simulationTime: isoTimestampSchema, time_s: finite, steady: z.boolean(), maxScaledResidual: finite, iterations: z.number().int(),
  elements: z.array(z.object({ element: z.string(), mass_fraction: finite, energy_K: finite }).strict()) }).strict()

export const fieldClosureCapability = defineSimulationQueryCapability({
  id: fieldClosureQueryId,
  title: 'Read field closure',
  description: 'The connected field\'s RC-47 closure from its state at its simulation time: the steady solve from that state (steady, largest scaled residual, iterations) and, at the steady state, each segment\'s and the field\'s mass closure |out − in|/in and energy closure (H_out − H_in − Q)/Σ_in ṁ c_p in K. A Run without connection items is refused. Read-only: the solve runs on a copy and the field is left at its state; it never advances the simulation.',
  readScope: 'collection',
  input: z.object({}).strict(),
  output: fieldClosureSchema,
})

// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const answerFieldClosure = (field: Field | ConnectedField, time: RunTimeMapping): z.output<typeof fieldClosureSchema> => {
  if (field.fidelity !== 'F2') return rejectCapabilityTarget('This Run has no connection items, so it has no connected field to close.')
  const { steadiness: { steady, maxScaledResidual, iterations }, closure } = runningFieldClosure(field)
  return { simulationTime: time.toRun(field.time_s()), time_s: field.time_s(), steady, maxScaledResidual, iterations, elements: closure.map(item => ({ ...item })) }
}
