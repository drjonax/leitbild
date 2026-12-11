// Boundary test of kernel/measurement: binding by the referencing key (W-19) and the zero-order hold at the scan.
import { describe, expect, test } from 'bun:test'
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import type { ProcessValues } from '../network/subsystem.ts'
import { bindingOf, createMeasurement } from './measurement.ts'

const loop = (loopTag: string) => op01LoopsSeparation.get('loops').find(item => item.loopTag === loopTag)!
const alarm = (alarmId: string) => op01Alarms.get('alarms').find(item => item.alarmId === alarmId)!
const truthOf = (values: Record<string, number>): ProcessValues => ({ read: id => { if (!(id in values)) throw new Error(`no ${id}`); return values[id]! } })

describe('measurement binding by key', () => {
  const cases: ReadonlyArray<{ tag: string; reference: string; variableId: string }> = [
    { tag: '20LT1001', reference: loop('20LIC1001').setPointRef!, variableId: 'oilBayLevel.20VA001' },
    { tag: '20LT1002', reference: loop('20LIC1002').setPointRef!, variableId: 'interfaceLevel.20VA001' },
    { tag: '20LT1006', reference: alarm('OP01.S.ALM.20VA001-oil-bay-LAH').limit!, variableId: 'oilBayLevel.20VA001' },
    { tag: '20LT1005', reference: alarm('OP01.S.ALM.20VA001-interface-LAL').limit!, variableId: 'interfaceLevel.20VA001' },
    { tag: '20LT1004', reference: alarm('OP01.S.ALM.20VA001-LAH').limit!, variableId: 'level.20VA001' },
    { tag: '20PT1002', reference: alarm('OP01.S.ALM.20VA001-PAH').limit!, variableId: 'pressure.20VA001' },
  ]
  for (const c of cases) test(`${c.tag} from ${c.reference}`, () => expect(bindingOf(c.tag, c.reference)).toEqual({ tag: c.tag, variableId: c.variableId as never }))

  test('W-19: the loop tag and the alarm tag on one variable read the same indication', () => {
    const m = createMeasurement([cases[0]!, cases[2]!].map(c => bindingOf(c.tag, c.reference)))
    m.sample(0.1, truthOf({ 'oilBayLevel.20VA001': 1.4 }))
    expect(m.read('20LT1001').value).toBe(m.read('20LT1006').value)
  })

  const refused: ReadonlyArray<{ reference: string }> = [
    { reference: 'op01-s-hp-separator#levelBandClause' },
    { reference: 'op01-s-mp-separator#levelAlarmHigh_m' },
    { reference: alarm('OP01.S.ALM.20PA001-FAL').limit! },
    // REL cut: no loop or alarm in scope names a trip key (LAHH, LALL are not built).
    { reference: 'op01-s-hp-separator#levelTripHigh_m' },
    { reference: 'op01-s-hp-separator#oilBayLevelTripLow_m' },
  ]
  for (const c of refused) test(`no rule for ${c.reference}`, () => expect(() => bindingOf('X', c.reference)).toThrow(/^unsupported/))
})

describe('zero-order hold at the scan', () => {
  test('the indication holds the value sampled at the last scan', () => {
    const m = createMeasurement([{ tag: '20LT1001', variableId: 'oilBayLevel.20VA001' }, { tag: '20LT1001', variableId: 'oilBayLevel.20VA001' }])
    expect(() => m.read('20LT1001')).toThrow(/before its first sample/)
    const truth = { 'oilBayLevel.20VA001': 1.38 }
    m.sample(0.1, truthOf(truth))
    truth['oilBayLevel.20VA001'] = 1.5
    expect(m.read('20LT1001')).toEqual({ tag: '20LT1001', variableId: 'oilBayLevel.20VA001', value: 1.38, sampled_s: 0.1 })
    m.sample(0.2, truthOf(truth))
    expect(m.read('20LT1001').value).toBe(1.5)
    expect(() => m.read('20LT9999')).toThrow(/^unsupported/)
  })
  test('a tag bound to two variables is refused', () => {
    expect(() => createMeasurement([{ tag: 'T', variableId: 'level.20VA001' }, { tag: 'T', variableId: 'oilBayLevel.20VA001' }])).toThrow(/^unsupported/)
  })
})
