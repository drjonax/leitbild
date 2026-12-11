// Boundary test of the F1 alarms in kernel/logic/alarms: MA records resolved at the pin, raise, hold within the AS-3
// hysteresis, clear, and AS-2 acknowledgement in both orders.
import { describe, expect, test } from 'bun:test'
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { bindingOf, type VariableId } from '../measurement/measurement.ts'
import { acknowledgeAlarm, maAlarm, stepAlarm, type AlarmPhase, type AlarmRecord } from './alarms.ts'
import { logicInputsAt } from './inputs.ts'

const record = (alarmId: string): AlarmRecord => op01Alarms.get('alarms').find(item => item.alarmId === alarmId)!
const stack = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.(\w+)$/
const resolveLimit = (reference: string): { value: number; variableId: VariableId } => {
  const { variableId } = bindingOf('any', reference)
  const s = stack.exec(reference)
  const value = s ? logicInputsAt('plateau').stackValue(s[1]!, s[2]!) : op01SHpSeparator.get(reference.split('#')[1] as 'levelAlarmHigh_m') as number
  return { value, variableId }
}
const oilBayLah = 'OP01.S.ALM.20VA001-oil-bay-LAH'
const oilBayLal = 'OP01.S.ALM.20VA001-oil-bay-LAL'

describe('MA records at the pin', () => {
  test('oil-bay LAH: limit 1.85 m, hysteresis 0.047 m, on oilBayLevel.20VA001', () => {
    expect(maAlarm(record(oilBayLah), resolveLimit)).toEqual({ alarmId: oilBayLah, tag: '20LT1006', variableId: 'oilBayLevel.20VA001', direction: 'high', limit: 1.85, hysteresis: 0.047, phase: 'normal', since_s: undefined })
  })
  for (const id of ['20VA001-LAH', '20VA001-LAL', '20VA001-interface-LAH', '20VA001-interface-LAL', '20VA001-oil-bay-LAH', '20VA001-oil-bay-LAL', '20VA001-PAH']) {
    test(`${id} resolves`, () => expect(maAlarm(record(`OP01.S.ALM.${id}`), resolveLimit).hysteresis).toBeGreaterThan(0))
  }
  const refused: ReadonlyArray<{ name: string; record: AlarmRecord }> = [
    { name: '20PA001-FAL (no hysteresis, CR-14; FAL not built)', record: record('OP01.S.ALM.20PA001-FAL') },
    { name: 'LAHH (a trip, not an MA warning here)', record: record('OP01.S.ALM.20VA001-LAHH') },
    { name: 'LAH without hysteresis_si', record: { ...record(oilBayLah), hysteresis_si: undefined } },
  ]
  for (const c of refused) test(`refused: ${c.name}`, () => expect(() => maAlarm(c.record, resolveLimit)).toThrow(/^unsupported/))
})

type Step = { at_s: number } & ({ value: number; active?: boolean } | { ack: true; refused?: boolean })
const run = (alarmId: string, steps: ReadonlyArray<Step & { phase: AlarmPhase }>) => () => {
  const point = maAlarm(record(alarmId), resolveLimit)
  for (const step of steps) {
    if ('ack' in step) {
      const result = acknowledgeAlarm(point, step.at_s, 'cmd-ack')
      if (step.refused) expect(result).toMatchObject({ ok: false, reasonId: 'not-unacknowledged' })
      else expect(result).toMatchObject({ alarmId, variableId: point.variableId, unit: 'm', change: 'acknowledged', at_s: step.at_s, phase: step.phase, causationId: 'cmd-ack' })
    } else {
      const transition = stepAlarm(point, { tag: point.tag, variableId: point.variableId, value: step.value, sampled_s: step.at_s })
      if (step.active === undefined) expect(transition).toBeUndefined()
      else expect(transition).toEqual({ alarmId, variableId: point.variableId, unit: 'm', change: step.active ? 'annunciated' : 'returned', at_s: step.at_s, active: step.active, value: step.value, limit: point.limit, phase: step.phase })
    }
    expect(point.phase).toBe(step.phase)
  }
}

describe('raise, hold within hysteresis, clear, acknowledge (oil-bay LAH 1.85 m, return at 1.803 m)', () => {
  test('acknowledged while active, then cleared → normal', run(oilBayLah, [
    { at_s: 0.1, value: 1.84, phase: 'normal' },
    { at_s: 0.2, ack: true, refused: true, phase: 'normal' },
    { at_s: 0.3, value: 1.85, active: true, phase: 'activeUnacknowledged' },
    { at_s: 0.4, value: 1.81, phase: 'activeUnacknowledged' },
    { at_s: 0.5, ack: true, phase: 'activeAcknowledged' },
    { at_s: 0.6, ack: true, refused: true, phase: 'activeAcknowledged' },
    { at_s: 0.7, value: 1.804, phase: 'activeAcknowledged' },
    { at_s: 0.8, value: 1.80, active: false, phase: 'normal' },
  ]))
  test('cleared first, then acknowledged → normal; a re-raise before acknowledgement is unacknowledged again', run(oilBayLah, [
    { at_s: 0.1, value: 1.9, active: true, phase: 'activeUnacknowledged' },
    { at_s: 0.2, value: 1.79, active: false, phase: 'clearedUnacknowledged' },
    { at_s: 0.3, value: 1.86, active: true, phase: 'activeUnacknowledged' },
    { at_s: 0.4, value: 1.70, active: false, phase: 'clearedUnacknowledged' },
    { at_s: 0.5, ack: true, phase: 'normal' },
    { at_s: 0.6, value: 1.84, phase: 'normal' },
  ]))
})

describe('low alarm (oil-bay LAL 0.9 m, return at 0.948 m)', () => {
  test('raise at the limit, hold inside the band, clear past it', run(oilBayLal, [
    { at_s: 0.1, value: 0.91, phase: 'normal' },
    { at_s: 0.2, value: 0.9, active: true, phase: 'activeUnacknowledged' },
    { at_s: 0.3, value: 0.94, phase: 'activeUnacknowledged' },
    { at_s: 0.4, value: 0.95, active: false, phase: 'clearedUnacknowledged' },
    { at_s: 0.5, ack: true, phase: 'normal' },
  ]))
  test('the indication of another variable is refused', () => {
    const point = maAlarm(record(oilBayLal), resolveLimit)
    expect(() => stepAlarm(point, { tag: 'X', variableId: 'level.20VA001', value: 1, sampled_s: 0 })).toThrow(/^unsupported/)
  })
})
