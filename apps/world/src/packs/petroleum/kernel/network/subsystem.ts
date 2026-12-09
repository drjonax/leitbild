// One platform instance as its own kernel subsystem (NUM, owner decision 1). Silvia carries the S1 train; Carl-Gustaf
// carries its ports and control-location state and no process until S2. Subsystems couple only through ports (field.ts).
import { evaluateAlarm, pressureAlarm, type AlarmPoint, type AlarmTransition } from '../logic/alarms.ts'
import type { LogicInputs } from '../logic/inputs.ts'
import { pressureHolds, type PressureHold } from '../logic/pressure-holds.ts'
import { createScanGridIntegrator, type AdvanceReport, type KernelSystem } from './integrator.ts'
import { solveNetwork, type NetworkFlows } from './solve.ts'
import type { Train } from './topology.ts'

export interface PortState {
  readonly portId: string
  readonly kind: string
  readonly usedInS1: boolean
}

export interface SubsystemTruth {
  readonly time_s: number
  readonly pressures_Pa: Readonly<Record<string, number>>
  readonly setPoints_Pa: Readonly<Record<string, number>>
  readonly alarms: ReadonlyArray<{ readonly alarmId: string; readonly active: boolean; readonly since_s?: number | undefined; readonly limit: number; readonly priority: string }>
  readonly flows?: NetworkFlows | undefined
}

export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export interface SubsystemCheckpoint {
  readonly time_s: number
  readonly setPoints_Pa: Readonly<Record<string, number>>
  readonly alarms: ReadonlyArray<{ readonly alarmId: string; readonly active: boolean; readonly since_s?: number | undefined }>
}

export interface PlatformSubsystem {
  readonly plantId: string
  readonly process: 's1-train' | 'none'
  readonly ports: ReadonlyArray<PortState>
  readonly advance: (to_s: number) => AdvanceReport
  readonly writeSetPoint: (loopTag: string, value_Pa: number) => WriteResult
  readonly truth: () => SubsystemTruth
  readonly drainTransitions: () => ReadonlyArray<AlarmTransition>
  readonly checkpoint: () => SubsystemCheckpoint
}

/** A wellhead platform in S1: ports and time only, no process (owner decision 1). */
export const createIdleSubsystem = (plantId: string, ports: ReadonlyArray<PortState>, start?: SubsystemCheckpoint): PlatformSubsystem => {
  let time_s = start?.time_s ?? 0
  return {
    plantId, process: 'none', ports,
    advance: to_s => { time_s = Math.max(time_s, to_s); return { steps: 0, restarts: 0, scans: 0 } },
    writeSetPoint: loopTag => ({ ok: false, reason: `${plantId} has no process in S1; no loop ${loopTag}` }),
    truth: () => ({ time_s, pressures_Pa: {}, setPoints_Pa: {}, alarms: [] }),
    drainTransitions: () => [],
    checkpoint: () => ({ time_s, setPoints_Pa: {}, alarms: [] }),
  }
}

/** Writes are validated, queued and applied at the next control-node scan, never mid-solve. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createTrainSubsystem = (config: {
  readonly plantId: string
  readonly ports: ReadonlyArray<PortState>
  readonly train: Train
  readonly logic: LogicInputs
  readonly alarmIds: ReadonlyArray<string>
  readonly start?: SubsystemCheckpoint | undefined
}): PlatformSubsystem => {
  const holds: ReadonlyArray<PressureHold> = pressureHolds(config.logic.pressureLoops, config.logic.startSetPoint)
  const alarms: ReadonlyArray<AlarmPoint> = config.alarmIds.map(id => pressureAlarm(config.logic.alarm(id), config.logic.stackValue))
  for (const alarm of alarms) if (!holds.some(hold => hold.volumeId === alarm.volumeId)) throw new Error(`unsupported at L0: no pressure hold for ${alarm.volumeId} (alarm ${alarm.alarmId})`)
  for (const hold of holds) hold.setPoint_Pa = config.start?.setPoints_Pa[hold.loopTag] ?? hold.setPoint_Pa
  for (const alarm of alarms) {
    const saved = config.start?.alarms.find(item => item.alarmId === alarm.alarmId)
    if (saved) { alarm.active = saved.active; alarm.since_s = saved.since_s }
  }
  const integrator = createScanGridIntegrator(config.logic.controlNodeScanPeriod_s)
  const queued: Array<{ loopTag: string; value: number }> = []
  const transitions: AlarmTransition[] = []
  let time_s = config.start?.time_s ?? 0
  let flows: NetworkFlows | undefined
  const pressureOf = (volumeId: string) => holds.find(hold => hold.volumeId === volumeId)!.setPoint_Pa
  const system: KernelSystem = {
    differentialSize: 0,
    evaluate: () => { flows = solveNetwork(config.train, 1, flows) },
    scan: t_s => {
      for (const write of queued.splice(0)) holds.find(hold => hold.loopTag === write.loopTag)!.setPoint_Pa = write.value
      for (const alarm of alarms) {
        const transition = evaluateAlarm(alarm, pressureOf(alarm.volumeId), t_s)
        if (transition) transitions.push(transition)
      }
    },
  }
  return {
    plantId: config.plantId, process: 's1-train', ports: config.ports,
    advance: to_s => {
      const report = integrator.advance(system, time_s, to_s)
      time_s = Math.max(time_s, to_s)
      return report
    },
    writeSetPoint: (loopTag, value) => {
      const hold = holds.find(item => item.loopTag === loopTag)
      if (hold === undefined) return { ok: false, reason: `no pressure loop ${loopTag} on ${config.plantId}` }
      if (!(value >= hold.rangeLow && value <= hold.rangeHigh)) return { ok: false, reason: `${loopTag} set point ${value} Pa is outside its range ${hold.rangeLow}–${hold.rangeHigh} Pa` }
      queued.push({ loopTag, value })
      return { ok: true }
    },
    truth: () => ({
      time_s,
      pressures_Pa: Object.fromEntries(holds.map(hold => [hold.volumeId, hold.setPoint_Pa])),
      setPoints_Pa: Object.fromEntries(holds.map(hold => [hold.loopTag, hold.setPoint_Pa])),
      alarms: alarms.map(alarm => ({ alarmId: alarm.alarmId, active: alarm.active, since_s: alarm.since_s, limit: alarm.limit, priority: alarm.priority })),
      flows,
    }),
    drainTransitions: () => transitions.splice(0),
    checkpoint: () => ({
      time_s,
      setPoints_Pa: Object.fromEntries(holds.map(hold => [hold.loopTag, hold.setPoint_Pa])),
      alarms: alarms.map(alarm => ({ alarmId: alarm.alarmId, active: alarm.active, since_s: alarm.since_s })),
    }),
  }
}
