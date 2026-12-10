// Process alarms as persistent current state plus transition events (IC). The skeleton carries the alarms whose
// limit is a pressure-stack key and whose variable is that stack's volume pressure (PAH, PAHH).

export interface AlarmRecord {
  readonly alarmId: string
  readonly tag?: string | undefined
  readonly condition?: string | undefined
  readonly limit?: string | undefined
  readonly priority?: string | undefined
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
