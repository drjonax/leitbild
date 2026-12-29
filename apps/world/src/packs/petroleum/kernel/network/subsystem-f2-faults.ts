// Faults on demand on an F2 platform: a transmitter frozen, drifting or biased (measurement/faults.ts), a valve stuck
// where it is, or without power or signal, which sends it to its fail end whatever it is told. A fault asked for between
// two scans acts from the next one, before that scan's sample. While a valve is faulted the orders to it are kept, and
// it follows the last one when the fault is taken away. With no fault nothing here changes a value.
import type { FailAction } from '../equipment/on-off-valve.ts'
import { createSignalFaults, type SavedFaults, type SignalFaultClass } from '../measurement/faults.ts'
import type { Measurement } from '../measurement/measurement.ts'
import type { FaultCommand, ValveFault, WriteResult } from './subsystem.ts'
import { refuseWrite } from './subsystem-f2-operator.ts'

export interface SavedFaultSide { readonly queued: ReadonlyArray<FaultCommand>; readonly signals: SavedFaults; readonly valves: ReadonlyArray<readonly [string, FaultedValve]> }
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
export interface FaultableValve { readonly travel: () => number; readonly failAction: FailAction; readonly set?: ((fault: ValveFault | undefined, t_s: number) => void) | undefined }

const isValveFault = (fault: string | undefined): fault is ValveFault => fault === 'stuck' || fault === 'no-signal'

/** `measurement`: the one the platform reads now. `valve`: a valve of the platform by its tag. */
// spec: model/valves-and-actuators.md#failure-modes
// spec: model/instrumentation.md#failures-that-can-be-injected
export const createFaultSide = (plantId: string, measurement: () => Measurement, valve: (tag: string) => FaultableValve | undefined): FaultSide => {
  const signals = createSignalFaults(), queued: FaultCommand[] = []
  let faulted = new Map<string, FaultedValve>()
  const refusal = ({ tag, fault, size, remove }: FaultCommand): string | undefined => {
    if (valve(tag) !== undefined) return (fault !== undefined || !remove) && !isValveFault(fault) ? `${tag} is a valve; its faults are stuck and no-signal` : size === undefined ? undefined : `${tag}: a valve fault takes no size`
    if (!measurement().has(tag)) return `${tag} is neither a valve nor a transmitter that ${plantId} reads`
    if (remove) return isValveFault(fault) ? `${tag} is a transmitter` : undefined
    return fault === undefined || isValveFault(fault) ? `${tag} is a transmitter; its faults are frozen, drift and bias` : signals.refusal(tag, { fault, size })
  }
  return {
    command: command => {
      const no = refusal(command)
      if (no !== undefined) return refuseWrite(valve(command.tag) === undefined && !measurement().has(command.tag) ? 'unknown-target' : 'out-of-range', no)
      queued.push(command)
      return { ok: true }
    },
    take: t_s => {
      for (const { tag, fault, size, remove } of queued.splice(0)) {
        const at = valve(tag)
        if (at === undefined) {
          if (remove) signals.remove(tag, fault as SignalFaultClass | undefined)
          else signals.inject(tag, { fault: fault as SignalFaultClass, size }, t_s, measurement().read(tag))
          continue
        }
        if (at.set !== undefined) at.set(remove ? undefined : fault as ValveFault, t_s)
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
    saveState: () => ({ queued: [...queued], signals: signals.saveState(), valves: [...faulted] }),
    loadState: s => { queued.splice(0, queued.length, ...s.queued); signals.loadState(s.signals); faulted = new Map(s.valves) },
  }
}
