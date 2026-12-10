// The kernel's private checkpoint through the Run's runtime state store: the field's time, integrator state and every
// platform's inventories and logic, saved at the Run's checkpoint boundaries and validated when a restored Run loads it.
import { z } from 'zod'
import type { PackRuntimeStateStore } from '../../../simulation/protocol.ts'
import type { Field, FieldCheckpoint as KernelFieldCheckpoint } from '../kernel/network/field.ts'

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
    queued: z.array(z.object({ target: z.string().min(1), command: z.object({ kind: z.literal('set-point'), value: finite }).strict() }).strict()),
  }).strict(),
}).strict()

/** The kernel's field checkpoint (Field.checkpoint()), validated when a restored Run loads it. */
export const fieldCheckpointSchema = z.object({
  kind: z.literal('petroleum.field-checkpoint'),
  version: z.literal(1),
  fidelity: z.enum(['F0', 'F1']),
  time_s: finite.nonnegative(),
  integrator: z.object({ id: z.string().min(1), state: z.array(finite) }).strict(),
  subsystems: z.record(z.string().min(1), subsystemCheckpointSchema),
}).strict()
export type FieldCheckpoint = z.output<typeof fieldCheckpointSchema>

// The kernel's checkpoint omits an undefined since_s, so the stored form equals the saved one.
const checkpointOf = (field: Field): KernelFieldCheckpoint => field.checkpoint()

export interface FieldJournal {
  /** The stored checkpoint, validated, or null where the store holds none (or there is no store). */
  readonly load: () => Promise<FieldCheckpoint | null>
  /** Saves are serialised: a later save never lands before an earlier one. */
  readonly save: (field: Field) => Promise<void>
}

export const createFieldJournal = (store: PackRuntimeStateStore | undefined): FieldJournal => {
  let saving: Promise<void> = Promise.resolve()
  return {
    load: async () => {
      const raw = await store?.load()
      return raw === undefined || raw === null ? null : fieldCheckpointSchema.parse(raw)
    },
    save: async field => {
      if (store === undefined) return
      const checkpoint = structuredClone(checkpointOf(field))
      const previous = saving
      saving = (async () => {
        await previous.catch(() => undefined) // the earlier save's own caller saw its failure
        await store.save(checkpoint)
      })()
      await saving
    },
  }
}

/** A restored Run's checkpoint must name exactly the Run's platforms; anything else cannot be reconstructed. */
export const assertCheckpointCovers = (checkpoint: FieldCheckpoint, plantIds: ReadonlyArray<string>): void => {
  const saved = Object.keys(checkpoint.subsystems).sort()
  const placed = [...plantIds].sort()
  if (JSON.stringify(saved) !== JSON.stringify(placed)) {
    throw new Error(`Petroleum kernel checkpoint names platforms ${saved.join(', ') || 'none'}, but the Run holds ${placed.join(', ') || 'none'}. Create a new run.`)
  }
}
