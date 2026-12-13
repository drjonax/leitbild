// RC-52's pieces at their boundary at the pin: the producer slots per end (RC-48 4 → 2, RC-49 8 slots, 4 → 8), the
// live loops' set points and bands (hub-inlet controlBand_si; the MP loops' rule-3 band, W2-36), the inventories by
// their rows, the D2-07 (ii) relative change (hand case), and the six 20VA002 level alarm points evaluated at a scan.
import { describe, expect, test } from 'bun:test'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { evaluateAlarm, levelLimitPoint } from '../logic/alarms.ts'
import { inventoriesOf, rc52AlarmKeys, rc52Loops, rc52Producers, relativeChange } from './rc52.ts'

describe('RC-52 ends', () => {
  test.each([
    ['RC-48', 4, [true, true, true, true], [true, true, false, false]],
    ['RC-49', 8, [true, true, true, true, false, false, false, false], Array(8).fill(true)],
  ] as const)('%s: %p slots, on line at the start and after the step', (end, slots, start, after) => {
    expect(rc52Producers(end, [])).toEqual({ slots, start: [...start], after: [...after] })
  })
  test('loops: hub-inlet bands from controlBand_si; the MP loops have none (D2-47: the relative change alone judges them)', () => {
    const loops = rc52Loops()
    expect(loops.map(l => [l.loopTag, l.band?.value, l.gated])).toEqual([['OP01.S.20PIC5001', 62000, false], ['OP01.S.20LIC5001', 0.0046, false], ['OP01.S.20LIC5002', 0.0037, false], ['20LIC2001', undefined, true], ['20LIC2002', undefined, true]])
    expect(loops[0]!.band!.source).toBe('op01-loops-hub-inlet#loops[loopTag=OP01.S.20PIC5001].controlBand_si')
    expect(loops.filter(l => l.gated).map(l => [l.variableId, l.setPoint])).toEqual([['oilBayLevel.OP01.S.20VA002', 0.94], ['interfaceLevel.OP01.S.20VA002', -0.2]])
  })
})

describe('the D2-07 (ii) window', () => {
  const owners = ['plant:P:M.N[0]', 'plant:P:M.N[1]', 'plant:P:M.U', 'plant:P:V.h', 'L:C1.N[0]', 'L:C1.N[1]', 'L:C1.U', 'L:f1.W', 'plant:S:OP01.S.20VA002.N[0]', 'plant:S:OP01.S.20VA002.N[1]', 'plant:S:OP01.S.20VA002.U', 'plant:S:OP01.S.20VA002.bay']
  test('inventories by their rows, the bay row with them (SR-05); travel and face rows left out', () => {
    expect(inventoriesOf(owners.length, r => owners[r]!)).toEqual([{ volumeId: 'M', n: [0, 1], u: 2 }, { volumeId: 'C1', n: [4, 5], u: 6 }, { volumeId: 'OP01.S.20VA002', n: [8, 9], u: 10, bay: 11 }])
  })
  test('hand case with a bay: |Δbay|/bay counts (SR-05)', () => {
    const inv = { volumeId: 'V', n: [0], u: 1, bay: 2 }, first = Float64Array.of(100, 1000, 20)
    expect(relativeChange(inv, first, Float64Array.of(100, 1000, 20.5), 300, 8)).toBeCloseTo(0.5 / 20, 15)
    expect(() => relativeChange(inv, Float64Array.of(100, 1000, 0), first, 300, 8)).toThrow('unsupported')
  })
  test('hand case: max(‖ΔN‖₁/ΣN, |ΔU|/(NRT))', () => {
    const inv = { volumeId: 'M', n: [0, 1], u: 2 }, first = Float64Array.of(60, 40, 1000)
    expect(relativeChange(inv, first, Float64Array.of(61, 39.5, 1000), 300, 8)).toBeCloseTo(1.5 / 100, 15)
    expect(relativeChange(inv, first, Float64Array.of(60, 40, 1000 + 2400), 300, 8)).toBeCloseTo(2400 / (100 * 8 * 300), 15)
  })
})

describe('the six 20VA002 level alarm points (limit only, at each scan)', () => {
  test('each key at its limit on its level; a crossing annunciates once, the return clears it', () => {
    const points = rc52AlarmKeys.map(key => levelLimitPoint('OP01.S.20VA002', key, op01SMpSeparator.get(key)))
    expect(points.map(p => [p.variableId, p.direction, p.limit])).toEqual([
      ['oilBayLevel.OP01.S.20VA002', 'low', 0.61], ['oilBayLevel.OP01.S.20VA002', 'high', 1.24], ['interfaceLevel.OP01.S.20VA002', 'low', -0.3],
      ['interfaceLevel.OP01.S.20VA002', 'high', -0.1], ['level.OP01.S.20VA002', 'low', 0.46], ['level.OP01.S.20VA002', 'high', 1.54]])
    const high = points[1]!
    expect([evaluateAlarm(high, 1.2, 0.1), evaluateAlarm(high, 1.24, 0.2)?.change, evaluateAlarm(high, 1.3, 0.3), evaluateAlarm(high, 1.2, 0.4)?.change]).toEqual([undefined, 'annunciated', undefined, 'returned'])
  })
  test('a key that is not a level alarm is refused', () => expect(() => levelLimitPoint('OP01.S.20VA002', 'levelTripLow_m', 0.15)).toThrow('unsupported'))
})
