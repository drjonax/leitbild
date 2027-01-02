// The operator's side of an F2 platform (shared by Silvia and Carl-Gustaf): what the operator sends waits in one queue
// and acts at the next scan, as at F1 (never mid-step), after the platform's measurement has sampled and before its
// logic runs; the platform's alarms are scanned after that logic. With nothing sent, a scan here changes nothing the
// process reads. A command is tested when it is sent, so that a refusal comes at once with its reason, and again at the
// scan: one that a trip has overtaken meanwhile is dropped.
import type { AlarmList, AlarmReads, SavedAlarms } from '../logic/alarm-list.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import type { ShutdownCommands } from '../logic/safety-node.ts'
import type { VariableId } from '../measurement/measurement.ts'
import type { PlatformElements } from './subsystem-f2-safety.ts'
import type { PetroleumRefusalId, ValveTruth, WriteCommand, WriteResult } from './subsystem.ts'

type Emit = (transition: AlarmTransition) => void
type Queued = { readonly alarmId: string; readonly commandId?: string | undefined } | { readonly target: string; readonly command: WriteCommand }
/** Something the operator can send a command to. `apply` gives the variable the command moves, where there is one: an
 * alarm on it at that scan names the command as its cause. */
export interface OperatorTarget {
  readonly validate: (command: WriteCommand) => WriteResult
  readonly apply: (command: WriteCommand, t_s: number) => VariableId | undefined
}
export interface SavedOperator { readonly queued: ReadonlyArray<Queued>; readonly alarms: SavedAlarms }
export interface OperatorSide {
  readonly write: (target: string, command: WriteCommand) => WriteResult
  readonly acknowledge: (alarmId: string, commandId?: string) => WriteResult
  /** The queue taken at the scan `t_s`. */
  readonly take: (t_s: number, emit: Emit) => void
  /** The alarms at the scan `t_s`, after the platform's logic. */
  readonly scan: (t_s: number, reads: AlarmReads, emit: Emit) => void
  readonly saveState: () => SavedOperator
  readonly loadState: (saved: SavedOperator) => void
}

// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const refuseWrite = (reasonId: PetroleumRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })

// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const createOperatorSide = (plantId: string, alarms: AlarmList, target: (tag: string) => OperatorTarget | undefined): OperatorSide => {
  const queued: Queued[] = []
  let causes = new Map<string, string>()
  return {
    write: (tag, command) => {
      const result = target(tag)?.validate(command) ?? refuseWrite('unknown-target', `nothing on ${plantId} takes a command as ${tag}`)
      if (result.ok) queued.push({ target: tag, command })
      return result
    },
    // AS-2; a second acknowledgement before the scan is refused, as at F1.
    acknowledge: (alarmId, commandId) => {
      const no = alarms.refusal(alarmId)
      if (no !== undefined) return refuseWrite(no.reasonId, no.message)
      if (queued.some(item => 'alarmId' in item && item.alarmId === alarmId)) return refuseWrite('not-unacknowledged', `${alarmId}: its acknowledgement is already queued`)
      queued.push({ alarmId, commandId })
      return { ok: true }
    },
    take: (t_s, emit) => {
      causes = new Map()
      for (const item of queued.splice(0)) {
        if ('alarmId' in item) { const done = alarms.acknowledge(item.alarmId, t_s, item.commandId); if (done !== undefined) emit(done); continue }
        const at = target(item.target)
        if (at === undefined || !at.validate(item.command).ok) continue
        const variableId = at.apply(item.command, t_s)
        if (variableId !== undefined && item.command.commandId !== undefined) causes.set(variableId, item.command.commandId)
      }
    },
    scan: (t_s, reads, emit) => { for (const transition of alarms.scan(t_s, reads, causes)) emit(transition) },
    saveState: () => ({ queued: [...queued], alarms: alarms.saveState() }),
    loadState: s => { queued.splice(0, queued.length, ...s.queued); alarms.loadState(s.alarms) },
  }
}

/** An on/off valve or the heater as the operator's target. To its safe position (a blowdown valve: open, any other: shut) a
 * valve always goes, and a drive always stops. The other way is
 * refused while a latched shutdown holds the element (`holding`: rank 1 of the SCD library's precedence), and where the
 * valve's own permissive isn't met (`permissive`: the tag of the term that is false). A reset takes away the valve's conflicts. */
// spec: control/scd-library.md#precedence
export const elementTarget = (elements: PlatformElements, tag: string, holding: (tag: string) => ReadonlyArray<string>, permissive: (tag: string) => string | undefined = () => undefined): OperatorTarget | undefined => {
  if (!elements.port.models(tag)) return undefined
  const drive = elements.isHeater(tag), safe = elements.failAction(tag) === 'fail-open' ? 'open' : 'closed'
  return {
    validate: command => {
      if (command.kind === 'reset' && !drive) return elements.conflicts(tag).length > 0 ? { ok: true } : refuseWrite('not-latched', `${tag} has no conflict to reset`)
      if (command.kind !== (drive ? 'drive' : 'valve')) return refuseWrite('mode-not-allowed', `${tag} takes no ${command.kind} command`)
      if (command.kind === 'drive' ? !command.running : command.kind === 'valve' && command.position === safe) return { ok: true }
      const latched = holding(tag), term = latched.length > 0 || safe === 'open' ? undefined : permissive(tag)
      if (latched.length > 0) return refuseWrite('held-by-shutdown', `${tag} is held in its safe position by ${latched.join(', ')}; reset that first`)
      return term === undefined ? { ok: true } : refuseWrite('open-permissive-false', `${tag} may not open: ${term} is not where its permissive needs it`)
    },
    apply: (command, t_s) => {
      if (command.kind === 'reset') elements.resetConflicts(tag)
      if (command.kind === 'drive') elements.runHeater(command.running, t_s)
      if (command.kind === 'valve') elements.port.demand(tag, command.position === 'open' ? 'open' : 'close', t_s)
      return undefined
    },
  }
}

/** What the operator sees of a platform's on/off valves: travel, last order, limit switches, a fault, the latched shutdowns that hold them, and the
 * flow through an open blowdown valve with the volume it empties (`emptying`), or that it isn't calculated. */
// spec: control/scd-library.md#precedence
export const elementTruths = (elements: PlatformElements, holding: (tag: string) => ReadonlyArray<string>, emptying: (tag: string) => Pick<ValveTruth, 'flow_kg_per_s' | 'empties'> | undefined = () => undefined): ReadonlyArray<ValveTruth> =>
  elements.valves().map(({ tag }) => ({ tag, travel_fraction: elements.travel(tag), command: elements.ordered(tag), ...(elements.feedback(tag) === undefined ? {} : { feedback: elements.feedback(tag) }), moving: elements.moving(tag), ...(elements.fault(tag) === undefined ? {} : { fault: elements.fault(tag) }), heldBy: holding(tag), ...(elements.openWithoutFlow(tag) ? emptying(tag) ?? { flow: 'not-calculated' as const } : {}) }))

/** A latched level or single shutdown to reset, or a shutdown pushbutton, as the operator's target. A reset moves nothing.
 * Where the command
 * comes from (`resetLocations`, the location in command, the AI's authority) isn't checked: no location state is built. */
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
export const shutdownTarget = (shutdown: ShutdownCommands | undefined, tag: string): OperatorTarget | undefined => {
  const kind = shutdown?.has(tag)
  if (shutdown === undefined || kind === undefined) return undefined
  return {
    validate: command => {
      if (command.kind !== (kind === 'latch' ? 'reset' : 'press')) return refuseWrite('mode-not-allowed', `${tag} takes no ${command.kind} command`)
      return kind === 'latch' ? shutdown.mayReset(tag) : { ok: true }
    },
    apply: (_, t_s) => { if (kind === 'latch') shutdown.reset(tag); else shutdown.press(tag, t_s); return undefined },
  }
}
/** The latched bits for the operator's list. */
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
export const shutdownTruths = (shutdown: ShutdownCommands | undefined) => (shutdown?.latched() ?? []).map(({ tag, at_s, firstOut, activatedBy }) => ({ tag, at_s, firstOut, activatedBy }))
