// Faults on demand on an F2 platform: a transmitter frozen, drifting or biased or unavailable (measurement/faults.ts), a valve stuck
// where it is, not reaching its end, or without power or signal, which sends it to its fail end whatever it is told. A fault asked for between
// two scans acts from the next one, before that scan's sample. While a valve is faulted the orders to it are kept, and
// it follows the last one when the fault is taken away. The signals the model doesn't calculate (given-signals.ts) are
// given here too. With no fault nothing here changes a value.
import type { FailAction } from '../equipment/on-off-valve.ts'
import { createSignalFaults, type SavedFaults, type SignalFaultClass } from '../measurement/faults.ts'
import { votesWithOthers } from '../logic/ce.ts'
import type { GivenSignals } from '../logic/given-signals.ts'
import type { Measurement } from '../measurement/measurement.ts'
import type { FaultCommand, ValveFault, WriteResult } from './subsystem.ts'
import { refuseWrite } from './subsystem-f2-operator.ts'

export interface SavedFaultSide { readonly queued: ReadonlyArray<FaultCommand>; readonly signals: SavedFaults; readonly valves: ReadonlyArray<readonly [string, FaultedValve]>; readonly given?: ReturnType<GivenSignals['saveState']> | undefined }
interface FaultedValve { readonly fault: ValveFault; readonly travel: number }
export interface FaultSide {
  readonly command: (command: FaultCommand) => WriteResult
  readonly take: (t_s: number) => void
  readonly on: (measurement: Measurement) => Measurement
  /** The opening a control valve is driven to: its demand, or where its fault holds or sends it. */
  readonly demand: (tag: string, demand_fraction: number) => number
  readonly saveState: () => SavedFaultSide
  readonly loadState: (saved: SavedFaultSide) => void
}
/** A valve's travel, its fail action, and, where it isn't a control valve on `demand`, how it takes a fault. */
export interface FaultableValve { readonly travel: () => number; readonly failAction: FailAction; readonly set?: ((fault: ValveFault | undefined, t_s: number, travel_fraction?: number) => void) | undefined; readonly stopsShort?: true | undefined }

const isValveFault = (fault: string | undefined): fault is ValveFault => fault === 'stuck' || fault === 'no-signal' || fault === 'stops-short'
const valveRefusal = ({ tag, fault, size, remove }: FaultCommand, { stopsShort }: FaultableValve): string | undefined => {
  if ((fault !== undefined || !remove) && !isValveFault(fault) || (fault === 'stops-short' && stopsShort !== true)) return `${tag} is a valve; its faults are stuck and no-signal${stopsShort ? ', and stops-short' : ''}`
  if (fault === 'stops-short' && !remove) return size !== undefined && size > 0 && size < 1 ? undefined : `${tag}: stops-short needs the travel it doesn't pass, between 0 and 1`
  return size === undefined ? undefined : `${tag}: this valve fault takes no size`
}

/** `measurement`: the one the platform reads now. `valve`: a valve of the platform by its tag. */
// spec: model/valves-and-actuators.md#failure-modes
// spec: model/instrumentation.md#failures-that-can-be-injected
export const createFaultSide = (plantId: string, measurement: () => Measurement, valve: (tag: string) => FaultableValve | undefined, given?: GivenSignals): FaultSide => {
  const signals = createSignalFaults(), queued: FaultCommand[] = []
  let faulted = new Map<string, FaultedValve>()
  const refusal = ({ tag, fault, size, remove }: FaultCommand): string | undefined => {
    const at = valve(tag)
    if (at !== undefined) return valveRefusal({ tag, fault, size, remove }, at)
    if (given?.has(tag) === true) return fault !== undefined && fault !== 'given' && fault !== 'unavailable' || fault === undefined && !remove ? `${tag} is given its value; its faults are given and unavailable` : fault === 'given' && !remove ? given.refusal(tag, size) : undefined
    if (!measurement().has(tag)) return `${tag} is neither a valve nor a transmitter that ${plantId} reads`
    if (remove) return isValveFault(fault) || fault === 'given' ? `${tag} is a transmitter` : undefined
    if (fault === 'unavailable' && votesWithOthers(tag)) return `${tag} votes with other transmitters, which aren't modelled one by one: the loss of one can't be shown`
    return fault === undefined || fault === 'given' || isValveFault(fault) ? `${tag} is a transmitter; its faults are frozen, drift, bias and unavailable` : signals.refusal(tag, { fault, size })
  }
  return {
    command: command => {
      const no = refusal(command)
      if (no !== undefined) return refuseWrite(valve(command.tag) === undefined && !measurement().has(command.tag) && given?.has(command.tag) !== true ? 'unknown-target' : 'out-of-range', no)
      queued.push(command)
      return { ok: true }
    },
    take: t_s => {
      given?.at(t_s)
      for (const { tag, fault, size, remove } of queued.splice(0)) {
        if (given?.has(tag) === true) {
          if (fault === 'unavailable' || remove && fault === undefined) given.fail(tag, !remove)
          if (fault === 'given' || remove && fault === undefined) given.give(tag, remove ? 0 : size!, t_s)
          continue
        }
        const at = valve(tag)
        if (at === undefined) {
          if (remove) signals.remove(tag, fault as SignalFaultClass | undefined)
          else signals.inject(tag, { fault: fault as SignalFaultClass, size }, t_s, measurement().read(tag))
          continue
        }
        if (at.set !== undefined) at.set(remove ? undefined : fault as ValveFault, t_s, size)
        else if (remove) { faulted = new Map(faulted); faulted.delete(tag) }
        else faulted = new Map(faulted).set(tag, { fault: fault as ValveFault, travel: at.travel() })
      }
    },
    on: signals.on,
    demand: (tag, demand_fraction) => {
      const f = faulted.get(tag)
      if (f === undefined) return demand_fraction
      const failAction = f.fault === 'stuck' ? 'fail-in-place' : valve(tag)!.failAction
      return failAction === 'fail-closed' ? 0 : failAction === 'fail-open' ? 1 : f.travel
    },
    saveState: () => ({ queued: [...queued], signals: signals.saveState(), valves: [...faulted], given: given?.saveState() }),
    loadState: s => { queued.splice(0, queued.length, ...s.queued); signals.loadState(s.signals); faulted = new Map(s.valves); if (s.given !== undefined) given?.loadState(s.given) },
  }
}
