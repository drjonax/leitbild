// Process alarms as persistent current state plus transition events (IC). The skeleton carries the alarms whose
// limit is a pressure-stack key and whose variable is that stack's volume pressure (PAH, PAHH). F1 (plan-RC-03, body
// in code-alarms-f1) adds MA state: AS-1 phases, AS-3 return by `hysteresis_si`, AS-2 acknowledgement; no priority
// (REL plan-rc03), no shelving, suppression or out-of-service (parked).
import type { Indication, VariableId } from '../measurement/measurement.ts'

export interface AlarmRecord {
  readonly alarmId: string
  readonly tag?: string | undefined
  readonly condition?: string | undefined
  readonly limit?: string | undefined
  readonly priority?: string | undefined
  /** AS-3 return band in the limit's unit; an MA record without it is refused at F1. */
  readonly hysteresis_si?: number | undefined
}

export interface AlarmPoint {
  readonly alarmId: string
  readonly tag: string
  readonly volumeId: string
  readonly direction: 'high' | 'low'
  readonly limit: number
  readonly priority: string
  active: boolean
  since_s: number | undefined
}

export interface AlarmTransition {
  readonly alarmId: string
  readonly at_s: number
  readonly active: boolean
  readonly value: number
  readonly limit: number
  /** The command whose write, applied at this scan, moved the watched value (LB-13). */
  readonly causationId?: string | undefined
  /** The phase after the transition; F1 only (the F0 skeleton has no acknowledgement). */
  readonly phase?: AlarmPhase | undefined
}

/** AS-1 phases at F1; `clearedAcknowledged` is folded into `normal` (REL plan-rc03). */
export type AlarmPhase = 'normal' | 'activeUnacknowledged' | 'activeAcknowledged' | 'clearedUnacknowledged'
export type AcknowledgeRefusalId = 'unknown-alarm' | 'not-unacknowledged'

/** An MA alarm at F1: activates at its limit, returns when past it by `hysteresis` (AS-3). */
export interface StatefulAlarmPoint {
  readonly alarmId: string
  readonly tag: string
  readonly variableId: VariableId
  readonly direction: 'high' | 'low'
  readonly limit: number
  readonly hysteresis: number
  phase: AlarmPhase
  since_s: number | undefined
  acknowledged_s: number | undefined
}

const stackLimit = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.([A-Za-z]+_Pa)$/
// Pressure-low conditions (PAL, PALL) are parked to RC-03/RC-05: no pressure-low alarm is in scope.
const directions: Readonly<Record<string, 'high' | 'low'>> = { PAH: 'high', PAHH: 'high' }

/** An alarm record whose limit references a pressure stack, resolved to its number and volume. */
// spec: control/master-alarm-database.md#selected-values
export const pressureAlarm = (record: AlarmRecord, stackValue: (volumeId: string, key: string) => number): AlarmPoint => {
  const ref = stackLimit.exec(record.limit ?? '')
  const direction = directions[record.condition ?? '']
  if (ref === null || direction === undefined || record.tag === undefined || record.priority === undefined) throw new Error(`unsupported: alarm ${record.alarmId} is not a pressure-stack alarm`)
  return { alarmId: record.alarmId, tag: record.tag, volumeId: ref[1]!, direction, limit: stackValue(ref[1]!, ref[2]!), priority: record.priority, active: false, since_s: undefined }
}

/** Evaluated each scan on the alarm's input; a record states no deadband or delay, so none is applied. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const evaluateAlarm = (point: AlarmPoint, value: number, at_s: number): AlarmTransition | undefined => {
  const active = point.direction === 'high' ? value >= point.limit : value <= point.limit
  if (active === point.active) return undefined
  point.active = active
  point.since_s = active ? at_s : undefined
  return { alarmId: point.alarmId, at_s, active, value, limit: point.limit }
}

/** An MA record (LAH, LAL, PAH) resolved: its limit through `resolveLimit` (a vessel or stack key), its variable from
 * the same key. Refused: another condition, or no `hysteresis_si`. */
// spec: control/master-alarm-database.md#selected-values
export const maAlarm = (record: AlarmRecord, resolveLimit: (reference: string) => { readonly value: number; readonly variableId: VariableId }): StatefulAlarmPoint => {
  throw new Error('unsupported: maAlarm is built in code-alarms-f1')
}

/** One scan on the alarm's indication: AS-1 phase change with AS-3 hysteresis; a transition only on a change of active. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const stepAlarm = (point: StatefulAlarmPoint, indication: Indication): AlarmTransition | undefined => {
  throw new Error('unsupported: stepAlarm is built in code-alarms-f1')
}

/** AS-2: acknowledges an unacknowledged alarm (`causationId` = the command); refused `not-unacknowledged` otherwise. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const acknowledgeAlarm = (point: StatefulAlarmPoint, at_s: number, commandId?: string): AlarmTransition | { readonly ok: false; readonly reasonId: AcknowledgeRefusalId; readonly message: string } => {
  throw new Error('unsupported: acknowledgeAlarm is built in code-alarms-f1')
}
