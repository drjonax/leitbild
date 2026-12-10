// What the operator surface reads of the kernel: a platform's state on the Run clock (its truth without flows, with
// the loops' set-point ranges and each alarm's volume), and alarm transitions as Run interaction signals.
import type { IsoTimestamp, OperationalObject, SignalId, SimulationRunId } from '../../../core/model/index.ts'
import type { PackRuntimeEvent } from '../../../simulation/protocol.ts'
import type { AlarmTransition } from '../kernel/logic/alarms.ts'
import type { Field } from '../kernel/network/field.ts'
import { petroleumPackId, platformPackDataSchema, type PlatformPackData } from '../scenario/model.ts'
import type { RunTimeMapping } from './clock.ts'
import { petroleumAdapterId, petroleumRuntimeId } from './ids.ts'

export interface LoopRange { readonly loopTag: string; readonly volumeId: string; readonly rangeLow_Pa: number; readonly rangeHigh_Pa: number }
export interface AlarmMeta { readonly alarmId: string; readonly tag: string; readonly volumeId: string; readonly direction: 'high' | 'low' }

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

/** A platform's state from the kernel's truth; its loops are the pressure holds, whose unit is Pa. */
export const platformState = (field: Field, plantId: string, time: RunTimeMapping): PlatformState => {
  const truth = field.truth(plantId)
  return {
    objectId: plantId,
    process: field.get(plantId).process,
    simulationTime: time.toRun(truth.time_s),
    time_s: truth.time_s,
    pressures_Pa: { ...truth.pressures_Pa },
    setPoints_Pa: Object.fromEntries(truth.loops.map(loop => [loop.loopTag, loop.setPoint])),
    loops: truth.loops.map(loop => ({ loopTag: loop.loopTag, volumeId: loop.volumeId, rangeLow_Pa: loop.rangeLow, rangeHigh_Pa: loop.rangeHigh })),
    alarms: truth.alarms.map(alarm => ({
      alarmId: alarm.alarmId, tag: alarm.tag, volumeId: alarm.volumeId, direction: alarm.direction,
      active: alarm.active,
      ...(alarm.since_s === undefined ? {} : { since: time.toRun(alarm.since_s) }),
      limit_Pa: alarm.limit,
      priority: alarm.priority,
    })),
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
