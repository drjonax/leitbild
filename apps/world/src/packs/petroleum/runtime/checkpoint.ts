// The kernel's private checkpoint through the Run's runtime state store: the field's time, integrator state and every
// platform's inventories and logic, saved at the Run's checkpoint boundaries and validated when a restored Run loads it.
// It is not an event log: commands, results and signals live in World's Run journal (LB-13).
import { deserialize, serialize } from 'node:v8'
import { z } from 'zod'
import type { PackRuntimeStateStore } from '../../../simulation/protocol.ts'
import type { ConnectedField, F2RestorePoint, Field } from '../kernel/network/field.ts'

const finite = z.number().finite()
const subsystemCheckpointSchema = z.object({
  inventories: z.record(z.string().min(1), z.object({ pressure_Pa: finite }).strict()),
  logic: z.object({
    setPoints: z.record(z.string().min(1), finite),
    alarms: z.array(z.object({
      alarmId: z.string().min(1),
      active: z.boolean(),
      since_s: finite.nonnegative().optional(),
    }).strict()),
    queued: z.array(z.object({
      target: z.string().min(1),
      command: z.object({ kind: z.literal('set-point'), value: finite, commandId: z.string().min(1).optional() }).strict(),
    }).strict()),
  }).strict(),
}).strict()

/** The kernel's field checkpoint (Field.checkpoint()), validated when a restored Run loads it. */
export const fieldCheckpointSchema = z.object({
  kind: z.literal('petroleum.field-checkpoint'),
  version: z.literal(2),
  fidelity: z.enum(['F0', 'F1']),
  /** The property table and K model the field ran on (SE-27); the kernel refuses a start under another. */
  properties: z.object({ tableId: z.string().min(1), tableSha256: z.string().regex(/^[0-9a-f]{64}$/), kset: z.literal('table-per-state') }).strict(),
  time_s: finite.nonnegative(),
  integrator: z.object({ id: z.string().min(1), state: z.array(finite) }).strict(),
  subsystems: z.record(z.string().min(1), subsystemCheckpointSchema),
}).strict()
export type FieldCheckpoint = z.output<typeof fieldCheckpointSchema>

/** A connected field's restore point (RC-45), its state in one text: it holds maps, typed arrays and NaN. `objects`: the
 * Run's platforms and connections. */
const connectedCheckpointSchema = z.object({ kind: z.literal('petroleum.connected-field-checkpoint'), version: z.literal(1), objects: z.array(z.string().min(1)), time_s: finite.nonnegative(), state: z.string().min(1) }).strict()

export interface CheckpointStore {
  /** The stored checkpoint, validated and naming exactly the Run's platforms, or null where the store holds none. */
  readonly load: (objectIds: ReadonlyArray<string>) => Promise<FieldCheckpoint | F2RestorePoint | null>
  readonly save: (field: Field | ConnectedField, objectIds: ReadonlyArray<string>) => Promise<void>
}

/** Persists the field's state and its pending writes; a checkpoint that does not name the Run's platforms is refused. */
// spec: model/computational-design-review.md#restore-rc-45
export const createCheckpointStore = (store: PackRuntimeStateStore | undefined): CheckpointStore => ({
  load: async plantIds => {
    const raw = await store?.load()
    if (raw === undefined || raw === null) return null
    const connected = z.object({ kind: z.literal('petroleum.connected-field-checkpoint') }).safeParse(raw).success ? connectedCheckpointSchema.parse(raw) : undefined
    // SE-27: a version 1 checkpoint names no property table or K model, so it cannot be continued on this one.
    if (connected === undefined && z.object({ version: z.literal(1) }).safeParse(raw).success) throw new Error('Petroleum kernel checkpoint is version 1 and names no property table or K model. Create a new run.')
    const checkpoint = connected === undefined ? fieldCheckpointSchema.parse(raw) : deserialize(Buffer.from(connected.state, 'base64')) as F2RestorePoint
    const saved = connected?.objects ?? Object.keys((checkpoint as FieldCheckpoint).subsystems).sort()
    const placed = [...plantIds].sort()
    if (JSON.stringify(saved) !== JSON.stringify(placed)) {
      throw new Error(`Petroleum kernel checkpoint names platforms ${saved.join(', ') || 'none'}, but the Run holds ${placed.join(', ') || 'none'}. Create a new run.`)
    }
    return checkpoint
  },
  save: async (field, objectIds) => {
    await store?.save('restorePoint' in field
      ? { kind: 'petroleum.connected-field-checkpoint', version: 1, objects: [...objectIds].sort(), time_s: field.time_s(), state: serialize(field.restorePoint()).toString('base64') }
      : structuredClone(field.checkpoint()))
  },
})
