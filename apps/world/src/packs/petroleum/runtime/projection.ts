// Alarm transitions, validity events, owner waivers and field-check warnings as Run interaction signals: the alarm-log entries,
// the reason a Run stopped advancing, and the waivers and warnings it started under, as the operator surface and the journal read them.
import type { IsoTimestamp, SignalId, SimulationRunId } from '../../../core/model/index.ts'
import type { PackRuntimeEvent } from '../../../simulation/protocol.ts'
import type { AlarmTransition } from '../kernel/logic/alarms.ts'
import type { ValidityEvent } from '../kernel/properties/validity.ts'
import type { FieldWarning } from '../scenario/connections.ts'
import type { F2FieldEvent } from '../kernel/network/field.ts'
import type { LoadJump } from '../kernel/network/silvia/part.ts'
import { petroleumPackId, type PlatformPackData } from '../scenario/model.ts'
import type { RunTimeMapping } from './clock.ts'
import { petroleumAdapterId, petroleumRuntimeId } from './ids.ts'

const signal = (simulationRunId: SimulationRunId, at: IsoTimestamp, id: string, type: string, payload: Record<string, unknown>, causationId?: string): PackRuntimeEvent => ({
  type: 'interaction.signal',
  at,
  provenance: { source: 'simulator', adapterId: petroleumAdapterId },
  signal: {
    id: id as SignalId, simulationRunId, at, source: { kind: 'simulation', id: petroleumRuntimeId }, targets: [{ kind: 'broadcast' }], type, payload,
    ...(causationId === undefined ? {} : { causationId }),
  },
})

/** An alarm-log entry: the alarm id, the platform, its location in command, the watched variable with its unit (value and
 * limit in it) and the scan's simulation time; where a command's write or acknowledgement moved the alarm, `causationId`
 * names that command (its origin is read from `command.issued`). The signal type is the kernel's `change` (LB-22); at
 * F1 the entry carries the AS-1 phase. */
// spec: interfaces/io-pack-contract.md#alarm-log-plant--io
export const alarmSignal = (config: { readonly simulationRunId: SimulationRunId; readonly plantId: string; readonly locationId: string; readonly transition: AlarmTransition; readonly time: RunTimeMapping }): PackRuntimeEvent => {
  const { transition, plantId } = config
  const at = config.time.toRun(transition.at_s)
  const { change } = transition
  return signal(config.simulationRunId, at, `${plantId}:${transition.alarmId}:${change}:${at}`, `${petroleumPackId}.alarm.${change}`, {
    alarmId: transition.alarmId, plantId, locationId: config.locationId, variableId: transition.variableId, unit: transition.unit,
    active: transition.active, value: transition.value, limit: transition.limit, time_s: transition.at_s,
    ...(transition.phase === undefined ? {} : { phase: transition.phase }),
    ...(transition.firstOutCauseIds === undefined ? {} : { firstOutCauseIds: transition.firstOutCauseIds }),
  }, transition.causationId)
}

/** AR-11 V6 (LB-19): the validity event that stopped the kernel's step, at its last completed scan, with its reason id. */
// spec: interfaces/io-pack-contract.md#events-plant--io
export const validitySignal = (simulationRunId: SimulationRunId, time: RunTimeMapping, event: ValidityEvent, time_s: number): PackRuntimeEvent => {
  const at = time.toRun(time_s)
  return signal(simulationRunId, at, `validity:${event.reasonId}:${at}`, `${petroleumPackId}.validity.event`, {
    reasonId: event.reasonId, message: event.detail, time_s, ...(event.volumeId === undefined ? {} : { volumeId: event.volumeId }),
  })
}

/** An edge the kernel went on over (owner, SL-226): the values there are only roughly right. */
// spec: interfaces/io-pack-contract.md#events-plant--io
export const edgeSignal = (simulationRunId: SimulationRunId, time: RunTimeMapping, event: Extract<F2FieldEvent, { kind: 'warning' }>): PackRuntimeEvent => {
  const { reasonId, message, volumeId, place, subject, notShown, standing } = event, time_s = standing ? event.t_s : event.last_s, at = time.toRun(time_s)
  return signal(simulationRunId, at, ['validity', reasonId, volumeId, place, subject, standing ? 'warning' : 'over', at].filter(x => x !== undefined).join(':'), `${petroleumPackId}.validity.warning`, {
    reasonId, message, subject, notShown, standing, time_s, ...(volumeId === undefined ? {} : { volumeId }), ...(place === undefined ? {} : { valveTag: place }),
  })
}

/** A pressure or level that a part of another version finds otherwise from the saved mass (owner, SL-227), at the restore. */
// spec: interfaces/io-pack-contract.md#events-plant--io
export const loadJumpSignal = (simulationRunId: SimulationRunId, time: RunTimeMapping, time_s: number, jump: LoadJump): PackRuntimeEvent => {
  const at = time.toRun(time_s)
  return signal(simulationRunId, at, `restore:${jump.partId}:${jump.variableId}:jump:${at}`, `${petroleumPackId}.restore.jump`, { ...jump, time_s })
}

/** D-19 (LB-21): a refusal the scenario's owner waiver turned into a recorded breach, journaled at the Run's start. */
// spec: interfaces/io-pack-contract.md#events-plant--io
export const waiverSignal = (simulationRunId: SimulationRunId, at: IsoTimestamp, waived: PlatformPackData['fieldCheck']['waived'][number]): PackRuntimeEvent =>
  signal(simulationRunId, at, `${waived.plantId}:${waived.rule}:${waived.code}:waived:${at}`, `${petroleumPackId}.waiver.applied`, { ...waived })

/** SE-01: a connection item admitted with a warning (AR-11, S2-40), journaled at the Run's start as a waiver is. */
// spec: interfaces/io-pack-contract.md#events-plant--io
export const warningSignal = (simulationRunId: SimulationRunId, at: IsoTimestamp, warning: FieldWarning): PackRuntimeEvent =>
  signal(simulationRunId, at, `${warning.itemId}:${warning.rule}:${warning.code}:warning:${at}`, `${petroleumPackId}.field-check.warning`, { ...warning })
