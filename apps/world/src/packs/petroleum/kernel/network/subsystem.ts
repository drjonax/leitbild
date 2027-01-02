// One platform instance as its own kernel subnetwork (NUM, owner decision 1). In S1 Silvia carries the S1 train and
// Carl-Gustaf only its ports (no process). A subnetwork contributes state, evaluation and scans to the field's one
// system (field.ts); it never steps itself. Subnetworks couple only through ports.
import { evaluateAlarm, pressureAlarm, type AcknowledgeRefusalId, type AlarmPhase, type AlarmPoint, type AlarmTransition } from '../logic/alarms.ts'
import type { LogicInputs } from '../logic/inputs.ts'
import { pressureHolds, type LoopState } from '../logic/pressure-holds.ts'
import type { VariableId } from '../measurement/measurement.ts'
import type { ValidityReasonId } from '../properties/validity.ts'
import { solveNetwork, type NetworkFlows } from './train/solve.ts'
import { quantityOf } from './variables.ts'
import type { Target, Train } from './train/topology.ts'

export interface PortState {
  readonly portId: string
  readonly kind: string
  readonly usedInS1: boolean
}
/** A subnetwork's port; `at` is the node a fed port enters, where a connection edge will bind (S2). */
export interface SubnetworkPort extends PortState {
  readonly at?: Target | undefined
}
/** The read port of process truth (SE-04). Variable ids: `pressure.<volumeId>`; F1 adds `level.`, `interfaceLevel.`,
 * `oilBayLevel.<volumeId>` (measurement/measurement.ts `VariableId`). Measurement samples it. An unknown id raises. */
export interface ProcessValues {
  readonly read: (variableId: string) => number
}
/** A write, queued and applied at the next control-node scan; `commandId` names the Run command that issued it (LB-13).
 * `set-point`: in the loop's unit. `mode` (F1 and F2 CA loops): `output` only with manual; bumpless both ways. */
export type WriteCommand =
  | { readonly kind: 'set-point'; readonly value: number; readonly commandId?: string | undefined }
  | { readonly kind: 'mode'; readonly mode: 'auto' | 'manual' | 'cascade'; readonly output?: number | undefined; readonly commandId?: string | undefined }
  /** F2: a loop's external set point XR, a sequence's to write; the loop follows it in cascade. */
  | { readonly kind: 'external-set-point'; readonly value: number; readonly commandId?: string | undefined }
  /** F2: an on/off valve; a valve set by hand, to a fraction of travel; a drive (the condensate heater) on or off. */
  | { readonly kind: 'valve'; readonly position: 'open' | 'closed'; readonly commandId?: string | undefined }
  | { readonly kind: 'opening'; readonly value: number; readonly commandId?: string | undefined }
  /** F2: a latched shutdown (LB or SB) or a valve's conflicts reset, a shutdown pushbutton (HS) pressed. */
  | { readonly kind: 'reset'; readonly commandId?: string | undefined }
  | { readonly kind: 'press'; readonly commandId?: string | undefined }
  | { readonly kind: 'drive'; readonly running: boolean; readonly commandId?: string | undefined }
/** F2: a fault put on a transmitter or a valve, or taken away (`remove`; without `fault`, every fault of the tag). `size`:
 * a drift's or bias's, a signed fraction of the calibrated span (per second for a drift); the travel a valve that
 * `stops-short` doesn't pass; for `given`, the truth of a signal the model doesn't calculate (given-signals.ts).
 * `unavailable`: a transmitter, detector or status input without a reading. */
export type ValveFault = 'stuck' | 'no-signal' | 'stops-short'
export interface FaultCommand { readonly tag: string; readonly fault?: 'frozen' | 'drift' | 'bias' | 'unavailable' | 'given' | ValveFault | undefined; readonly size?: number | undefined; readonly remove?: true | undefined }
/** `held-by-shutdown`: a latched level or single shutdown holds the element. The two `…-permissive-false`: the refusal
 * reasons of op01-icss-s5#interlocks. `higher-level-latched`, `cause-active`: a reset's (op01-shutdown-levels#resetRule); `not-latched`: nothing to reset. */
export type WriteRefusalId = 'no-process' | 'unknown-target' | 'out-of-range' | 'mode-not-allowed' | 'held-by-shutdown' | 'open-permissive-false' | 'ramp-permissive-false' | 'higher-level-latched' | 'cause-active' | 'not-latched' | 'not-built'
/** The runtime's own refusals (runtime/commands.ts, runtime/adapter.ts). */
export type RuntimeRefusalId = 'invalid-command' | 'unknown-platform' | 'acknowledgement-not-built' | 'unknown-command' | 'kernel-advance-failed'
/** Every reason id a petroleum command can be refused with (LB-23): the kernel's writes and acknowledgements, the
 * runtime's, and a validity event's that stopped the kernel. */
export type PetroleumRefusalId = WriteRefusalId | AcknowledgeRefusalId | RuntimeRefusalId | ValidityReasonId
export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly reasonId: PetroleumRefusalId; readonly message: string }
/** `variableId`: the variable the loop controls; `unit` its unit (a set point is in it). */
export interface LoopTruth { readonly loopTag: string; readonly variableId: VariableId; readonly volumeId: string; readonly unit: string; readonly rangeLow: number; readonly rangeHigh: number; readonly setPoint: number; readonly externalSetPoint?: number | undefined; readonly mode?: string | undefined; readonly output_fraction?: number | undefined }
/** F2: a valve as the platform holds it: its travel, the last order to an on/off valve, what its limit switches say, whether
 * it is on its way, its fault, and the latched shutdowns that hold it. `flow`: said of an open blowdown or drain valve, through
 * which the model lets nothing pass, so that a pressure that stays up isn't read as a failed blowdown. */
export interface ValveTruth { readonly tag: string; readonly travel_fraction: number; readonly command?: string | undefined; readonly feedback?: 'open' | 'closed' | 'between' | undefined; readonly moving?: boolean | undefined; readonly fault?: ValveFault | undefined; readonly heldBy?: ReadonlyArray<string> | undefined; readonly flow?: 'not-calculated' | undefined
  /** Through an open blowdown valve, where it is calculated, and the volume it empties. */ readonly flow_kg_per_s?: number | undefined; readonly empties?: string | undefined }
/** `variableId`: the variable the alarm watches; `limit` is in its `unit` (`quantityOf`, HF-14). */
export interface AlarmTruth {
  readonly alarmId: string; readonly tag: string; readonly variableId: VariableId; readonly volumeId: string; readonly unit: string; readonly direction: 'high' | 'low'
  readonly active: boolean; readonly since_s?: number | undefined; readonly limit: number; readonly priority: string
  /** F1 only (AS-1). */
  readonly phase?: AlarmPhase | undefined
  /** A level's alarm while its LB is latched: the causes that latched it first (FO-6). */
  readonly firstOutCauseIds?: ReadonlyArray<string> | undefined
}
/** One read-port variable the subsystem holds, in its unit. */
export interface VariableValue { readonly variableId: VariableId; readonly unit: string; readonly value: number }
export interface SubsystemTruth {
  readonly pressures_Pa: Readonly<Record<string, number>>
  /** Every read-port variable the subsystem holds (F0: its held pressures; F1: those and the entry vessel's levels). */
  readonly values: ReadonlyArray<VariableValue>
  readonly loops: ReadonlyArray<LoopTruth>
  readonly alarms: ReadonlyArray<AlarmTruth>
  readonly flows?: NetworkFlows | undefined
  readonly valves?: ReadonlyArray<ValveTruth> | undefined
  /** The latched levels and single shutdowns, each with its first-out. */
  readonly shutdowns?: ReadonlyArray<{ readonly tag: string; readonly at_s?: number | undefined; readonly firstOut: ReadonlyArray<string>; readonly activatedBy?: string | undefined }> | undefined
  readonly drives?: ReadonlyArray<{ readonly tag: string; readonly running: boolean; readonly heldBy: ReadonlyArray<string> }> | undefined
}
/** A subnetwork's part of the field checkpoint: its inventories (F0: held pressures) and its logic. */
export interface SubsystemCheckpoint {
  readonly inventories: Readonly<Record<string, { readonly pressure_Pa: number }>>
  readonly logic: {
    readonly setPoints: Readonly<Record<string, number>>
    readonly alarms: ReadonlyArray<{ readonly alarmId: string; readonly active: boolean; readonly since_s?: number | undefined }>
    readonly queued: ReadonlyArray<{ readonly target: string; readonly command: WriteCommand }>
  }
}
/** What a platform carries in its subnetwork; the one place the kinds are listed (the scenario codec's
 * `platformProcesses` lists exactly these). S1 builds `s1-train` and `none`. The F2 platforms of the connected RF-1
 * field (case-RC-47 join, repin-1) report their own kinds, never their instance's S1 kind: `cg-wells-f2` (Carl-Gustaf:
 * producers, chokes, production manifold) and `silvia-hub-f2` (Silvia: slug catcher, HX-6, 20VA002 at F2, the train
 * beyond at F0). The instance keeps the codec's kind (`fieldFromConnectedPlatforms` checks it). */
export type PlatformProcess = 's1-train' | 'none' | 'cg-wells-f2' | 'silvia-hub-f2'
export interface PlatformSubsystem {
  readonly plantId: string
  readonly process: PlatformProcess
  readonly ports: ReadonlyArray<SubnetworkPort>
  /** Length of this subnetwork's slice of the field's differential state. */
  readonly size: number
  readonly state: () => Float64Array
  readonly setState: (y: Float64Array) => void
  readonly derivative: (t_s: number, y: Float64Array, dy: Float64Array) => void
  readonly evaluate: (t_s: number, y: Float64Array) => void
  readonly scan: (t_s: number, emit: (transition: AlarmTransition) => void) => void
  readonly values: ProcessValues
  readonly write: (target: string, command: WriteCommand) => WriteResult
  /** AS-2 acknowledgement, F1 only (absent at F0); refusal reason ids `unknown-alarm`, `not-unacknowledged`. */
  /** The instructor's faults; a platform without it takes none. */
  readonly fault?: ((command: FaultCommand) => WriteResult) | undefined
  readonly acknowledge?: ((alarmId: string, commandId?: string) => WriteResult) | undefined
  readonly truth: () => SubsystemTruth
  readonly checkpoint: () => SubsystemCheckpoint
}
const refuse = (reasonId: WriteRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })
/** F0: every volume is a zero-holdup split node, so a subnetwork has no differential state. */
const noDifferentialState = {
  size: 0,
  state: () => new Float64Array(0),
  setState: (y: Float64Array) => { if (y.length !== 0) throw new Error('unsupported at F0: a subnetwork has no differential state') },
  derivative: () => {},
}
/** A platform with no process in this stage (Carl-Gustaf in S1): ports only (owner decision 1). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createIdleSubsystem = (plantId: string, ports: ReadonlyArray<SubnetworkPort>): PlatformSubsystem => ({
  plantId, process: 'none', ports, ...noDifferentialState,
  evaluate: () => {},
  scan: () => {},
  values: { read: variableId => { throw new Error(`${plantId} has no process in this stage; no variable ${variableId}`) } },
  write: target => refuse('no-process', `${plantId} has no process in this stage; no loop ${target}`),
  truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }),
  checkpoint: () => ({ inventories: {}, logic: { setPoints: {}, alarms: [], queued: [] } }),
})
const required = <T>(record: Readonly<Record<string, T>>, key: string, what: string): T => {
  const value = record[key]
  if (value === undefined) throw new Error(`unsupported: the checkpoint lacks ${what} ${key}`)
  return value
}
/** Writes are validated, queued and applied at the next control-node scan, never mid-solve. At F0 each volume's
 * pressure is held at its loop's set point at the scan; alarms read it through the read port. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createTrainSubsystem = (config: {
  readonly plantId: string
  readonly ports: ReadonlyArray<SubnetworkPort>
  readonly train: Train
  readonly logic: LogicInputs
  readonly alarmIds: ReadonlyArray<string>
  /** Multiplies the entry stream's mole fractions into component flows, mol/s (the port's rate source). */
  readonly entryScale: number
  readonly start?: SubsystemCheckpoint | undefined
}): PlatformSubsystem => {
  const { start } = config
  const holds: ReadonlyArray<LoopState> = pressureHolds(config.logic.pressureLoops, config.logic.startSetPoint)
  const alarms: ReadonlyArray<AlarmPoint> = config.alarmIds.map(id => pressureAlarm(config.logic.alarm(id), config.logic.stackValue))
  for (const alarm of alarms) if (!holds.some(hold => hold.volumeId === alarm.volumeId)) throw new Error(`unsupported at F0: no pressure hold for ${alarm.volumeId} (alarm ${alarm.alarmId})`)
  const queued: Array<{ target: string; command: WriteCommand }> = start === undefined ? [] : start.logic.queued.map(item => ({ ...item }))
  if (start !== undefined) for (const hold of holds) hold.setPoint = required(start.logic.setPoints, hold.loopTag, 'set point')
  for (const alarm of alarms) {
    const saved = start?.logic.alarms.find(item => item.alarmId === alarm.alarmId)
    if (start !== undefined && saved === undefined) throw new Error(`unsupported: the checkpoint lacks alarm ${alarm.alarmId}`)
    if (saved) { alarm.active = saved.active; alarm.since_s = saved.since_s }
  }
  const pressures = new Map(holds.map(hold => [hold.volumeId, start === undefined ? hold.setPoint : required(start.inventories, hold.volumeId, 'inventory').pressure_Pa]))
  const values: ProcessValues = {
    read: variableId => {
      const value = variableId.startsWith('pressure.') ? pressures.get(variableId.slice('pressure.'.length)) : undefined
      if (value === undefined) throw new Error(`no process variable ${variableId} on ${config.plantId}`)
      return value
    },
  }
  let flows: NetworkFlows | undefined
  return {
    plantId: config.plantId, process: 's1-train', ports: config.ports, ...noDifferentialState, values,
    evaluate: () => { flows = solveNetwork(config.train, config.entryScale, flows) },
    scan: (t_s, emit) => {
      const causes = new Map<string, string>()
      for (const write of queued.splice(0)) {
        const hold = holds.find(item => item.loopTag === write.target)!
        if (write.command.kind !== 'set-point') throw new Error(`unsupported at F0: a ${write.command.kind} write to ${write.target}`)
        hold.setPoint = write.command.value
        if (write.command.commandId !== undefined) causes.set(hold.volumeId, write.command.commandId)
      }
      for (const hold of holds) pressures.set(hold.volumeId, hold.setPoint)
      for (const alarm of alarms) {
        const transition = evaluateAlarm(alarm, values.read(`pressure.${alarm.volumeId}`), t_s)
        const causationId = causes.get(alarm.volumeId)
        if (transition) emit(causationId === undefined ? transition : { ...transition, causationId })
      }
    },
    write: (target, command) => {
      const hold = holds.find(item => item.loopTag === target)
      if (hold === undefined) return refuse('unknown-target', `no pressure loop ${target} on ${config.plantId}`)
      if (command.kind !== 'set-point') return refuse('mode-not-allowed', `${target} is a pressure hold at F0; it has no ${command.kind} write`)
      if (!(command.value >= hold.rangeLow && command.value <= hold.rangeHigh)) return refuse('out-of-range', `${target} set point ${command.value} ${hold.unit} is outside its range ${hold.rangeLow}–${hold.rangeHigh} ${hold.unit}`)
      queued.push({ target, command })
      return { ok: true }
    },
    truth: () => ({
      pressures_Pa: Object.fromEntries(pressures),
      values: [...pressures].map(([volumeId, value]) => ({ variableId: `pressure.${volumeId}` as const, unit: quantityOf(`pressure.${volumeId}`).unit, value })),
      loops: holds.map(hold => ({ loopTag: hold.loopTag, variableId: `pressure.${hold.volumeId}` as const, volumeId: hold.volumeId, unit: hold.unit, rangeLow: hold.rangeLow, rangeHigh: hold.rangeHigh, setPoint: hold.setPoint })),
      alarms: alarms.map(alarm => ({ alarmId: alarm.alarmId, tag: alarm.tag, variableId: alarm.variableId, volumeId: alarm.volumeId, unit: quantityOf(alarm.variableId).unit, direction: alarm.direction, active: alarm.active, since_s: alarm.since_s, limit: alarm.limit, priority: alarm.priority })),
      flows,
    }),
    checkpoint: () => ({
      inventories: Object.fromEntries([...pressures].map(([volumeId, pressure_Pa]) => [volumeId, { pressure_Pa }])),
      logic: {
        setPoints: Object.fromEntries(holds.map(hold => [hold.loopTag, hold.setPoint])),
        alarms: alarms.map(alarm => ({ alarmId: alarm.alarmId, active: alarm.active, ...(alarm.since_s === undefined ? {} : { since_s: alarm.since_s }) })),
        queued: queued.map(item => ({ target: item.target, command: { ...item.command } })),
      },
    }),
  }
}
