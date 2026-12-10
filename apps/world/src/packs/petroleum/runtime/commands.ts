// The skeleton's one command: a loop's set point in the loop's own unit, written through the kernel's validated,
// queued write path with the issuing command's id. A refused write is answered with its reason id; nothing is clamped.
import { z } from 'zod'
import { commandResultSchema, objectIdSchema } from '../../../core/model/index.ts'
import { defineSimulationCommandCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import type { WriteResult } from '../kernel/network/subsystem.ts'
import { setLoopSetPointCommandId } from './ids.ts'

export const setLoopSetPointInputSchema = z.object({
  /** The platform object (op01-reference-configurations#rf1Instances plantId). */
  objectId: objectIdSchema,
  /** The loop's tag (op01-loops-separation#loops loopTag). */
  loopTag: z.string().min(1),
  /** In the loop's unit, as `world.petroleum.platform-state` states it (`loops[].unit`). */
  value: z.number().finite(),
}).strict()
export type SetLoopSetPointInput = z.output<typeof setLoopSetPointInputSchema>

export const setLoopSetPointCapability = defineSimulationCommandCapability({
  id: setLoopSetPointCommandId,
  title: 'Set a loop set point',
  description: 'Writes a platform loop set point in the loop\'s unit (platform-state `loops[].unit`). The write is validated against the loop\'s set-point range and applied at the next control-node scan; a value outside the range is refused with reason id `out-of-range`, never clamped.',
  input: setLoopSetPointInputSchema,
  output: commandResultSchema,
  idempotent: true,
  schedulable: true,
  buildCommand: raw => {
    const input = setLoopSetPointInputSchema.parse(raw)
    return { targetObjectIds: [input.objectId], payload: input }
  },
})

/** Validates the payload and hands it, with the command's id, to the platform's kernel write path; refusals carry a
 * reason id: the kernel's, or `invalid-command` and `unknown-platform`. */
// spec: interfaces/io-pack-contract.md#commands-io--plant
export const writeLoopSetPoint = (field: Field, payload: unknown, commandId: string): WriteResult => {
  const parsed = setLoopSetPointInputSchema.safeParse(payload)
  if (!parsed.success) return { ok: false, reasonId: 'invalid-command', message: `invalid set-point command: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}` }
  const subsystem = field.subsystems.find(item => item.plantId === parsed.data.objectId)
  if (subsystem === undefined) return { ok: false, reasonId: 'unknown-platform', message: `no platform ${parsed.data.objectId} in this Run` }
  return subsystem.write(parsed.data.loopTag, { kind: 'set-point', value: parsed.data.value, commandId })
}
