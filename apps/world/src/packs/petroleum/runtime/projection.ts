// What the operator surface reads of the kernel: a platform's state on the Run clock (its truth without flows, with
// the loops' set-point ranges and each alarm's volume), and alarm transitions as Run interaction signals.
import type { IsoTimestamp, OperationalObject, SignalId, SimulationRunId } from '../../../core/model/index.ts'
import type { PackRuntimeEvent } from '../../../simulation/protocol.ts'
import { pressureAlarm, type AlarmTransition } from '../kernel/logic/alarms.ts'
import { logicInputsAtPin } from '../kernel/logic/inputs.ts'
import { pressureHolds } from '../kernel/logic/pressure-holds.ts'
import type { PlatformSubsystem } from '../kernel/network/subsystem.ts'
import { petroleumPackId, platformPackDataSchema, type PlatformPackData } from '../scenario/model.ts'
import type { RunTimeMapping } from './clock.ts'
import { petroleumAdapterId, petroleumRuntimeId } from './ids.ts'

export interface LoopRange { readonly loopTag: string; readonly volumeId: string; readonly rangeLow_Pa: number; readonly rangeHigh_Pa: number }
export interface AlarmMeta { readonly alarmId: string; readonly tag: string; readonly volumeId: string; readonly direction: 'high' | 'low' }

/** The static facts a platform's state carries beside its truth, read once from the kernel's own rules and blocks. */
export interface PlatformCatalogue {
  readonly loops: ReadonlyArray<LoopRange>
  readonly alarms: ReadonlyArray<AlarmMeta>
}

export const platformCatalogue = (process: PlatformPackData['process'], alarmIds: ReadonlyArray<string>): PlatformCatalogue => {
  if (process === 'none') return { loops: [], alarms: [] }
  const logic = logicInputsAtPin()
  return {
    loops: pressureHolds(logic.pressureLoops, logic.startSetPoint)
      .map(hold => ({ loopTag: hold.loopTag, volumeId: hold.volumeId, rangeLow_Pa: hold.rangeLow, rangeHigh_Pa: hold.rangeHigh })),
    alarms: alarmIds.map(alarmId => {
      const point = pressureAlarm(logic.alarm(alarmId), logic.stackValue)
      return { alarmId, tag: point.tag, volumeId: point.volumeId, direction: point.direction }
    }),
  }
}

export interface PlatformState {
  readonly objectId: string
  readonly process: PlatformPackData['process']
  readonly simulationTime: IsoTimestamp
  readonly time_s: number
  readonly pressures_Pa: Readonly<Record<string, number>>
  readonly setPoints_Pa: Readonly<Record<string, number>>
  readonly loops: ReadonlyArray<LoopRange>
  readonly alarms: ReadonlyArray<AlarmMeta & {
    readonly active: boolean
    readonly since?: IsoTimestamp
    readonly limit_Pa: number
    readonly priority: string
  }>
}

export const platformState = (subsystem: PlatformSubsystem, catalogue: PlatformCatalogue, time: RunTimeMapping): PlatformState => {
  const truth = subsystem.truth()
  return {
    objectId: subsystem.plantId,
    process: subsystem.process,
    simulationTime: time.toRun(truth.time_s),
    time_s: truth.time_s,
    pressures_Pa: { ...truth.pressures_Pa },
    setPoints_Pa: { ...truth.setPoints_Pa },
    loops: catalogue.loops.filter(loop => loop.loopTag in truth.setPoints_Pa),
    alarms: truth.alarms.map(alarm => {
      const meta = catalogue.alarms.find(entry => entry.alarmId === alarm.alarmId)
      if (meta === undefined) throw new Error(`petroleum: alarm ${alarm.alarmId} on ${subsystem.plantId} is not in its catalogue`)
      return {
        ...meta,
        active: alarm.active,
        ...(alarm.since_s === undefined ? {} : { since: time.toRun(alarm.since_s) }),
        limit_Pa: alarm.limit,
        priority: alarm.priority,
      }
    }),
  }
}

/** The platform data of a petroleum object, validated at the runtime's boundary. */
export const platformDataOf = (object: OperationalObject): PlatformPackData => {
  if (object.packId !== petroleumPackId) throw new Error(`petroleum: ${object.id} belongs to Pack ${object.packId}`)
  return platformPackDataSchema.parse(object.packData)
}

/** An alarm-log entry: the alarm id, the platform, its location in command and the scan's simulation time. */
// spec: interfaces/io-pack-contract.md#alarm-log-plant--io
export const alarmSignal = (config: {
  readonly simulationRunId: SimulationRunId
  readonly plantId: string
  readonly locationId: string
  readonly transition: AlarmTransition
  readonly time: RunTimeMapping
}): PackRuntimeEvent => {
  const { transition, plantId } = config
  const at = config.time.toRun(transition.at_s)
  const change = transition.active ? 'annunciated' : 'returned'
  return {
    type: 'interaction.signal',
    at,
    provenance: { source: 'simulator', adapterId: petroleumAdapterId },
    signal: {
      id: `${plantId}:${transition.alarmId}:${change}:${at}` as SignalId,
      simulationRunId: config.simulationRunId,
      at,
      source: { kind: 'simulation', id: petroleumRuntimeId },
      targets: [{ kind: 'broadcast' }],
      type: `${petroleumPackId}.alarm.${change}`,
      payload: {
        alarmId: transition.alarmId,
        plantId,
        locationId: config.locationId,
        active: transition.active,
        value_Pa: transition.value,
        limit_Pa: transition.limit,
        time_s: transition.at_s,
      },
    },
  }
}
