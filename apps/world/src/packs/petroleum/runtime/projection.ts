// Alarm transitions as Run interaction signals: the alarm-log entries the operator surface and the Run journal read.
import type { SignalId, SimulationRunId } from '../../../core/model/index.ts'
import type { PackRuntimeEvent } from '../../../simulation/protocol.ts'
import type { AlarmTransition } from '../kernel/logic/alarms.ts'
import { petroleumPackId } from '../scenario/model.ts'
import type { RunTimeMapping } from './clock.ts'
import { petroleumAdapterId, petroleumRuntimeId } from './ids.ts'

/** An alarm-log entry: the alarm id, the platform, its location in command and the scan's simulation time; where a
 * command's write moved the alarm, `causationId` names that command (its origin is read from `command.issued`). */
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
      ...(transition.causationId === undefined ? {} : { causationId: transition.causationId }),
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
