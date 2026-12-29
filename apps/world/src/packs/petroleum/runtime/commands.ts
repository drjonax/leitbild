// The petroleum commands. The operator's: a loop's set point in the loop's own unit, a loop's mode (with a manual
// output), an on/off valve open or closed, a hand-set valve's opening, a drive on or off, a shutdown button pressed, a
// shutdown reset (all F2), and an alarm's acknowledgement (AS-2). The instructor's: a fault put on a transmitter or a
// valve, or taken away (F2). Each goes through the kernel's validated, queued write path with the issuing command's id. A
// refused write is answered with its reason id; nothing is clamped. Where a command may come from (the location in
// command) is checked in unit 6 (D-10), not here.
import { z } from 'zod'
import { commandResultSchema, objectIdSchema } from '../../../core/model/index.ts'
import { defineSimulationCommandCapability } from '../../../simulation/capabilities.ts'
import type { Field } from '../kernel/network/field.ts'
import type { PlatformSubsystem, WriteResult } from '../kernel/network/subsystem.ts'
import { acknowledgeAlarmCommandId, injectFaultCommandId, removeFaultCommandId, pressButtonCommandId, resetShutdownCommandId, setDriveCommandId, setOpeningCommandId, setValveCommandId, setLoopModeCommandId, setLoopSetPointCommandId } from './ids.ts'

/** The platform object (op01-reference-configurations#rf1Instances plantId). */
const objectId = objectIdSchema
export const setLoopSetPointInputSchema = z.object({
  objectId,
  /** The loop's tag (op01-loops-separation#loops loopTag). */
  loopTag: z.string().min(1),
  /** In the loop's unit, as `world.petroleum.platform-state` states it (`loops[].unit`). */
  value: z.number().finite(),
}).strict()
/** `output` (fraction of the controller's range) only with `manual`; both transfers are bumpless. */
export const setLoopModeInputSchema = z.object({ objectId, loopTag: z.string().min(1), mode: z.enum(['auto', 'manual', 'cascade']), output: z.number().finite().optional() }).strict()
/** F2: an on/off valve, a valve set by hand (fraction of travel) and a drive, by the tags platform-state lists. */
export const setValveInputSchema = z.object({ objectId, tag: z.string().min(1), position: z.enum(['open', 'closed']) }).strict()
export const setOpeningInputSchema = z.object({ objectId, tag: z.string().min(1), value: z.number().finite() }).strict()
export const setDriveInputSchema = z.object({ objectId, tag: z.string().min(1), running: z.boolean() }).strict()
/** F2: a latched shutdown (LB or SB tag, `shutdowns[].tag`) or a shutdown pushbutton (HS tag of the cause and effect matrix). */
export const shutdownInputSchema = z.object({ objectId, tag: z.string().min(1) }).strict()
/** F2, the instructor's: `size` for a drift (signed fraction of span per second) or a bias (signed fraction of span), the travel a valve that
 * `stops-short` doesn't pass, or the truth of a `given` signal (a gas detector: share of the lower flammable limit; a status: 0 or 1). */
export const injectFaultInputSchema = z.object({ objectId, tag: z.string().min(1), fault: z.enum(['frozen', 'drift', 'bias', 'unavailable', 'stuck', 'no-signal', 'stops-short', 'given']), size: z.number().finite().optional() }).strict()
export const removeFaultInputSchema = z.object({ objectId, tag: z.string().min(1), fault: injectFaultInputSchema.shape.fault.optional() }).strict()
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
export const setLoopModeCapability = capability(setLoopModeCommandId, 'Set a loop mode', 'Puts a control loop in auto or manual (F1 and F2), or in cascade where a sequence has written its external set point; a manual output is a fraction 0 to 1 of the controller output. Applied at the next control-node scan, bumpless; refused with the kernel\'s reason id (`mode-not-allowed`, `out-of-range`, `unknown-target`).', setLoopModeInputSchema, true)
export const setValveCapability = capability(setValveCommandId, 'Open or close a valve', 'Sends an on/off valve open or closed (F2) at the next control-node scan. Closing always passes (a blowdown valve: opening), the other way is refused with `held-by-shutdown` while a latched shutdown holds the valve, and with `open-permissive-false` where its permissive is not met.', setValveInputSchema, true)
export const setOpeningCapability = capability(setOpeningCommandId, 'Set a valve opening', 'Sends a hand-set valve (F2: the inlet choke) to an opening, a fraction 0 to 1 of its travel, at the next control-node scan; refused with `out-of-range` or `ramp-permissive-false`.', setOpeningInputSchema, true)
export const setDriveCapability = capability(setDriveCommandId, 'Start or stop a drive', 'Starts or stops a drive (F2: the condensate heater) at the next control-node scan; a start is refused with `held-by-shutdown` while a latched trip holds it.', setDriveInputSchema, true)
export const resetShutdownCapability = capability(resetShutdownCommandId, 'Reset a shutdown', 'Resets one latched shutdown level or single shutdown, or the travel and feedback conflicts of one valve (F2), at the next control-node scan. It moves no valve. A shutdown\'s is refused with `higher-level-latched` while a level above it stands, and with `cause-active` while one of its causes is still true; a valve\'s with `not-latched` where it has no conflict.', shutdownInputSchema, true)
export const pressButtonCapability = capability(pressButtonCommandId, 'Press a shutdown button', 'Presses a shutdown pushbutton (F2: PSD, ESD, APS, blowdown of a fire area or a machine trip), read at the next scan.', shutdownInputSchema, false)
export const injectFaultCapability = capability(injectFaultCommandId, 'Put a fault on a transmitter or valve', 'For the instructor (F2). Transmitters: `frozen`, `drift` or `bias` (without a size, the default size, reading low), or `unavailable`. Gas detectors and status inputs that the model does not calculate: `given` with its value as size, or `unavailable`. Valves: `stuck` where it is, or `no-signal`, which sends it to its fail position, or `stops-short` of the travel given as size. It acts from the next scan; no alarm announces the fault itself.', injectFaultInputSchema, false)
export const removeFaultCapability = capability(removeFaultCommandId, 'Take a fault away', 'For the instructor (F2). Removes one fault of a transmitter or valve, or all of them; a valve then follows its last order.', removeFaultInputSchema, true)
export const acknowledgeAlarmCapability = capability(acknowledgeAlarmCommandId, 'Acknowledge an alarm', 'Acknowledges an unacknowledged alarm (F1 and F2; AS-2) at the next control-node scan; refused with `not-unacknowledged` or `unknown-alarm`.', acknowledgeAlarmInputSchema, false)
export const petroleumCommandCapabilities = [setLoopSetPointCapability, setLoopModeCapability, setValveCapability, setOpeningCapability, setDriveCapability, resetShutdownCapability, pressButtonCapability, injectFaultCapability, removeFaultCapability, acknowledgeAlarmCapability]

const writer = <S extends z.ZodType<{ objectId: string }>>(schema: S, apply: (subsystem: PlatformSubsystem, input: z.output<S>, commandId: string) => WriteResult) => (field: Pick<Field, 'subsystems'>, payload: unknown, commandId: string): WriteResult => {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) return { ok: false, reasonId: 'invalid-command', message: `invalid command: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}` }
  const subsystem = field.subsystems.find(item => item.plantId === parsed.data.objectId)
  if (subsystem === undefined) return { ok: false, reasonId: 'unknown-platform', message: `no platform ${parsed.data.objectId} in this Run` }
  return apply(subsystem, parsed.data, commandId)
}

const noFaults = (s: PlatformSubsystem): WriteResult => ({ ok: false, reasonId: 'not-built', message: `${s.plantId} takes faults at F2 only` })
/** Each command's write: the payload validated, then handed with the command's id to the platform's kernel write path;
 * refusals carry a reason id: the kernel's, or `invalid-command`, `unknown-platform`, `no-process` and
 * `acknowledgement-not-built` (an F0 alarm has no AS-2 state). */
// spec: interfaces/io-pack-contract.md#commands-io--plant
export const petroleumWrites: Readonly<Record<string, (field: Pick<Field, 'subsystems'>, payload: unknown, commandId: string) => WriteResult>> = {
  [setLoopSetPointCommandId]: writer(setLoopSetPointInputSchema, (s, input, commandId) => s.write(input.loopTag, { kind: 'set-point', value: input.value, commandId })),
  [setLoopModeCommandId]: writer(setLoopModeInputSchema, (s, { loopTag, mode, output }, commandId) => s.write(loopTag, { kind: 'mode', mode, ...(output === undefined ? {} : { output }), commandId })),
  [setValveCommandId]: writer(setValveInputSchema, (s, input, commandId) => s.write(input.tag, { kind: 'valve', position: input.position, commandId })),
  [setOpeningCommandId]: writer(setOpeningInputSchema, (s, input, commandId) => s.write(input.tag, { kind: 'opening', value: input.value, commandId })),
  [setDriveCommandId]: writer(setDriveInputSchema, (s, input, commandId) => s.write(input.tag, { kind: 'drive', running: input.running, commandId })),
  [resetShutdownCommandId]: writer(shutdownInputSchema, (s, input, commandId) => s.write(input.tag, { kind: 'reset', commandId })),
  [pressButtonCommandId]: writer(shutdownInputSchema, (s, input, commandId) => s.write(input.tag, { kind: 'press', commandId })),
  [injectFaultCommandId]: writer(injectFaultInputSchema, (s, { tag, fault, size }) => s.fault?.({ tag, fault, size }) ?? noFaults(s)),
  [removeFaultCommandId]: writer(removeFaultInputSchema, (s, { tag, fault }) => s.fault?.({ tag, fault, remove: true }) ?? noFaults(s)),
  [acknowledgeAlarmCommandId]: writer(acknowledgeAlarmInputSchema, (s, input, commandId) => s.acknowledge?.(input.alarmId, commandId)
    ?? (s.process === 'none' ? { ok: false, reasonId: 'no-process', message: `${s.plantId} has no process in this stage` } : { ok: false, reasonId: 'acknowledgement-not-built', message: `${s.plantId} runs at F0, whose alarms have no acknowledgement (AS-2 is F1)` })),
}
