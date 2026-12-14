// Boundary test of kernel/measurement/injection: RC-53's fail-high of 20LT5001 at its range high (2.99 m on
// op01-signals-s2), held for samples after the failure instant with truth untouched; the trip bindings by the C&E
// row's limit key (20LT5004 on 20VA005's total level, 13PT0011 on the line's first cell, the CG manifold).
import { describe, expect, test } from 'bun:test'
import type { ProcessValues } from '../network/subsystem.ts'
import { failHigh, tripBindingOf, withFailures } from './injection.ts'
import { createMeasurement } from './measurement.ts'

describe('failHigh', () => {
  test('20LT5001 held at rangeHigh_si 2.99 m, quality good', () => {
    expect(failHigh('OP01.S.20LT5001', 0)).toEqual({ kind: 'held', tag: 'OP01.S.20LT5001', value: 2.99, quality: 'good', from_s: 0, label: 'fail-high at rangeHigh_si (Q-PLAN53-3)' })
  })
  test('a tag with no signal row is refused', () => expect(() => failHigh('OP01.S.20LT9999', 0)).toThrow())
})

describe('withFailures', () => {
  const truth = { read: (id: string) => (id === 'level.OP01.S.20VA005' ? 1.2 : 4.43e6) } as unknown as ProcessValues
  const bindings = [{ tag: 'OP01.S.20LT5001', variableId: 'level.OP01.S.20VA005' }, tripBindingOf('OP01.S.20LT5004', 'op01-s-hub-inlet#levelTripLow_m')] as const
  test('the failed tag reads its held value after from_s; the safety transmitter on the same truth does not', () => {
    const m = withFailures(createMeasurement(bindings), [failHigh('OP01.S.20LT5001', 0)])
    m.sample(0, truth)
    expect(m.read('OP01.S.20LT5001').value).toBe(1.2)
    m.sample(0.1, truth)
    expect(m.read('OP01.S.20LT5001').value).toBe(2.99)
    expect(m.read('OP01.S.20LT5004').value).toBe(1.2)
  })
  test('a failure on a tag never bound refuses at the first sample; two failures on one tag refuse', () => {
    expect(() => withFailures(createMeasurement(bindings), [failHigh('OP01.S.20LT5002', 0)]).sample(0, truth)).toThrow('unsupported')
    expect(() => withFailures(createMeasurement(bindings), [failHigh('OP01.S.20LT5001', 0), failHigh('OP01.S.20LT5001', 1)])).toThrow('unsupported')
  })
})

describe('tripBindingOf', () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ['OP01.S.20LT5004', 'op01-s-hub-inlet#levelTripLow_m', 'level.OP01.S.20VA005'],
    ['OP01.S.20LT5004', 'op01-s-hub-inlet#levelTripHigh_m', 'level.OP01.S.20VA005'],
    ['OP01.S.20LT5005', 'op01-s-hub-inlet#interfaceLevelTripLow_m', 'interfaceLevel.OP01.S.20VA005'],
    ['OP01.CG.13PT0011', 'op01-design-basis-s2#pressureStacksS2[volumeId=OP01.C.rf1-multiphase-pipeline].tripHighPressure_Pa', 'pressure.OP01.C.rf1-multiphase-pipeline'],
    ['OP01.CG.13PT0009', 'op01-design-basis-s2#pressureStacksS2[volumeId=OP01.CG.production-manifold].tripHighPressure_Pa', 'pressure.OP01.CG.production-manifold'],
    ['OP01.S.20PT5002', 'op01-design-basis-s2#pressureStacksS2[volumeId=OP01.S.20VA005].tripLowPressure_Pa', 'pressure.OP01.S.20VA005'],
  ]
  test.each(cases)('%s by %s', (tag, limit, variableId) => expect<object>(tripBindingOf(tag, limit)).toEqual({ tag, variableId }))
  test.each(['op01-s-hub-inlet#levelAlarmLow_m', 'op01-s-hub-inlet#heaterTrips[tripId=element-TSHH].elementTemperatureTripHigh_K'])('%s is refused', limit => {
    expect(() => tripBindingOf('X', limit)).toThrow('unsupported')
  })
})
