// The kernel's private checkpoint through the Run's runtime state store: every platform subsystem's time, set points
// and alarm state, saved at the Run's checkpoint boundaries and validated when a restored Run loads it.
import { z } from 'zod'
import type { PackRuntimeStateStore } from '../../../simulation/protocol.ts'
import type { Field } from '../kernel/network/field.ts'
import type { SubsystemCheckpoint } from '../kernel/network/subsystem.ts'

const subsystemCheckpointSchema = z.object({
  time_s: z.number().finite().nonnegative(),
  setPoints_Pa: z.record(z.string().min(1), z.number().finite()),
  alarms: z.array(z.object({
    alarmId: z.string().min(1),
    active: z.boolean(),
    since_s: z.number().finite().nonnegative().optional(),
  }).strict()),
}).strict()

export const fieldCheckpointSchema = z.object({
  kind: z.literal('petroleum.field-checkpoint'),
  subsystems: z.record(z.string().min(1), subsystemCheckpointSchema),
}).strict()
export type FieldCheckpoint = z.output<typeof fieldCheckpointSchema>

/** JSON drops an undefined `since_s`; the stored form omits it, so a restored checkpoint equals the saved one. */
const stored = (checkpoint: SubsystemCheckpoint): z.input<typeof subsystemCheckpointSchema> => ({
  time_s: checkpoint.time_s,
  setPoints_Pa: { ...checkpoint.setPoints_Pa },
  alarms: checkpoint.alarms.map(alarm => ({ alarmId: alarm.alarmId, active: alarm.active, ...(alarm.since_s === undefined ? {} : { since_s: alarm.since_s }) })),
})

export const checkpointOf = (field: Field): FieldCheckpoint => ({
  kind: 'petroleum.field-checkpoint',
  subsystems: Object.fromEntries(field.subsystems.map(subsystem => [subsystem.plantId, stored(subsystem.checkpoint())])),
})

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
