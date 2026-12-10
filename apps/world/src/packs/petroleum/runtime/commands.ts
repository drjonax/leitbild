// The skeleton's one command: a pressure loop's set point, written through the kernel's validated, queued write
// path. A refused write is answered with the kernel's reason; nothing is clamped.
import { z } from 'zod'
import { commandResultSchema, objectIdSchema } from '../../../core/model/index.ts'
import { defineSimulationCommandCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import type { WriteResult } from '../kernel/network/subsystem.ts'
import { setLoopSetPointCommandId } from './ids.ts'

export const setLoopSetPointInputSchema = z.object({
  /** The platform object (op01-reference-configurations#rf1Instances plantId). */
  objectId: objectIdSchema,
  /** The pressure loop's tag (op01-loops-separation#loops loopTag). */
  loopTag: z.string().min(1).max(64),
  value_Pa: z.number().finite(),
}).strict()
export type SetLoopSetPointInput = z.output<typeof setLoopSetPointInputSchema>

export const setLoopSetPointCapability = defineSimulationCommandCapability({
  id: setLoopSetPointCommandId,
  title: 'Set a pressure loop set point',
  description: 'Writes a platform pressure loop set point in pascals. The write is validated against the loop\'s set-point range and applied at the next control-node scan; a value outside the range is refused with the reason, never clamped.',
  input: setLoopSetPointInputSchema,
  output: commandResultSchema,
  idempotent: true,
  schedulable: true,
  buildCommand: raw => {
    const input = setLoopSetPointInputSchema.parse(raw)
    return { targetObjectIds: [input.objectId], payload: input }
  },
})

/** Parses the payload and hands it to the platform's kernel write path; a platform the field lacks is refused. */
export const writeLoopSetPoint = (field: Field, payload: unknown): WriteResult => {
  const parsed = setLoopSetPointInputSchema.safeParse(payload)
  if (!parsed.success) return { ok: false, reasonId: 'invalid-command', message: `invalid set-point command: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}` }
  const subsystem = field.subsystems.find(item => item.plantId === parsed.data.objectId)
  if (subsystem === undefined) return { ok: false, reasonId: 'unknown-platform', message: `no platform ${parsed.data.objectId} in this Run` }
  return subsystem.write(parsed.data.loopTag, { kind: 'set-point', value: parsed.data.value_Pa })
}
