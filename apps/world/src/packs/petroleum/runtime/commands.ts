// The petroleum commands: a loop's set point in the loop's own unit, a level loop's mode (with a manual output), and an
// alarm's acknowledgement (AS-2, F1), each through the kernel's validated, queued write path with the issuing command's
// id. A refused write is answered with its reason id; nothing is clamped. Where a command may come from (the location in
// command) is checked in unit 6 (D-10), not here.
import { z } from 'zod'
import { commandResultSchema, objectIdSchema } from '../../../core/model/index.ts'
import { defineSimulationCommandCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import type { PlatformSubsystem, WriteResult } from '../kernel/network/subsystem.ts'
import { acknowledgeAlarmCommandId, setLoopModeCommandId, setLoopSetPointCommandId } from './ids.ts'

/** The platform object (op01-reference-configurations#rf1Instances plantId). */
const objectId = objectIdSchema
export const setLoopSetPointInputSchema = z.object({
  objectId,
  /** The loop's tag (op01-loops-separation#loops loopTag). */
  loopTag: z.string().min(1),
  /** In the loop's unit, as `world.petroleum.platform-state` states it (`loops[].unit`). */
  value: z.number().finite(),
}).strict()
export type SetLoopSetPointInput = z.output<typeof setLoopSetPointInputSchema>
/** `output` (fraction of the controller's range) only with `manual`; both transfers are bumpless. */
export const setLoopModeInputSchema = z.object({ objectId, loopTag: z.string().min(1), mode: z.enum(['auto', 'manual']), output: z.number().finite().optional() }).strict()
/** An alarm by its op01-alarms id, as `world.petroleum.platform-state` lists it (`alarms[].alarmId`). */
export const acknowledgeAlarmInputSchema = z.object({ objectId, alarmId: z.string().min(1) }).strict()

const capability = (id: string, title: string, description: string, input: z.ZodObject<{ objectId: typeof objectId }>, idempotent: boolean) => defineSimulationCommandCapability({
  id, title, description, input, output: commandResultSchema, idempotent, schedulable: true,
  buildCommand: raw => {
    const parsed = input.parse(raw)
    return { targetObjectIds: [parsed.objectId], payload: parsed }
  },
})
export const setLoopSetPointCapability = capability(setLoopSetPointCommandId, 'Set a loop set point', 'Writes a platform loop set point in the loop\'s unit (platform-state `loops[].unit`). The write is validated against the loop\'s set-point range and applied at the next control-node scan; a value outside the range is refused with reason id `out-of-range`, never clamped.', setLoopSetPointInputSchema, true)
export const setLoopModeCapability = capability(setLoopModeCommandId, 'Set a loop mode', 'Puts a level loop in auto or manual (F1 only); a manual output is a fraction 0 to 1 of the controller output. Applied at the next control-node scan, bumpless; refused with the kernel\'s reason id (`mode-not-allowed`, `out-of-range`, `unknown-target`).', setLoopModeInputSchema, true)
export const acknowledgeAlarmCapability = capability(acknowledgeAlarmCommandId, 'Acknowledge an alarm', 'Acknowledges an unacknowledged alarm (F1; AS-2) at the next control-node scan; refused with `not-unacknowledged` or `unknown-alarm`.', acknowledgeAlarmInputSchema, false)
export const petroleumCommandCapabilities = [setLoopSetPointCapability, setLoopModeCapability, acknowledgeAlarmCapability]

const writer = <S extends z.ZodType<{ objectId: string }>>(schema: S, apply: (subsystem: PlatformSubsystem, input: z.output<S>, commandId: string) => WriteResult) => (field: Pick<Field, 'subsystems'>, payload: unknown, commandId: string): WriteResult => {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) return { ok: false, reasonId: 'invalid-command', message: `invalid command: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}` }
  const subsystem = field.subsystems.find(item => item.plantId === parsed.data.objectId)
  if (subsystem === undefined) return { ok: false, reasonId: 'unknown-platform', message: `no platform ${parsed.data.objectId} in this Run` }
  return apply(subsystem, parsed.data, commandId)
}

/** Each command's write: the payload validated, then handed with the command's id to the platform's kernel write path;
 * refusals carry a reason id: the kernel's, or `invalid-command`, `unknown-platform`, `no-process` and
 * `acknowledgement-not-built` (an F0 alarm has no AS-2 state). */
// spec: interfaces/io-pack-contract.md#commands-io--plant
export const petroleumWrites: Readonly<Record<string, (field: Pick<Field, 'subsystems'>, payload: unknown, commandId: string) => WriteResult>> = {
  [setLoopSetPointCommandId]: writer(setLoopSetPointInputSchema, (s, input, commandId) => s.write(input.loopTag, { kind: 'set-point', value: input.value, commandId })),
  [setLoopModeCommandId]: writer(setLoopModeInputSchema, (s, { loopTag, mode, output }, commandId) => s.write(loopTag, { kind: 'mode', mode, ...(output === undefined ? {} : { output }), commandId })),
  [acknowledgeAlarmCommandId]: writer(acknowledgeAlarmInputSchema, (s, input, commandId) => s.acknowledge?.(input.alarmId, commandId)
    ?? (s.process === 'none' ? { ok: false, reasonId: 'no-process', message: `${s.plantId} has no process in this stage` } : { ok: false, reasonId: 'acknowledgement-not-built', message: `${s.plantId} runs at F0, whose alarms have no acknowledgement (AS-2 is F1)` })),
}
