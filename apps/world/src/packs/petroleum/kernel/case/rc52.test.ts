// RC-52's pieces at their boundary at the pin: the producer slots per end (RC-48 4 → 2, RC-49 8 slots, 4 → 8), the
// live loops' set points and bands (hub-inlet controlBand_si; the MP loops' rule-3 band, W2-36), the inventories by
// their rows, the D2-07 (ii) relative change (hand case), the six 20VA002 level alarm points evaluated at a scan, the
// window loop's stop (SR-06, D2-54) on a field double, and the end not run by ruling (D2-56).
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { evaluateAlarm, levelLimitPoint } from '../logic/alarms.ts'
import type { F2FieldEvent, RunObserver } from '../network/field.ts'
import type { F2AdvanceReport } from '../network/integrator-f2.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { UnsupportedError } from '../unsupported.ts'
import { inventoriesOf, rc52AlarmKeys, rc52EndsNotRun, rc52Loops, rc52Producers, rc52WindowLoop, relativeChange, runRc52End } from './rc52.ts'

describeCase('RC-52 ends', () => {
  test.each([
    ['RC-48', 4, [true, true, true, true], [true, true, false, false]],
    ['RC-49', 8, [true, true, true, true, false, false, false, false], Array(8).fill(true)],
  ] as const)('%s: %p slots, on line at the start and after the step', (end, slots, start, after) => {
    expect(rc52Producers(end, [])).toEqual({ slots, start: [...start], after: [...after] })
  })
  test('loops: hub-inlet bands from controlBand_si; the MP loops have none (D2-47: the relative change alone judges them)', () => {
    const loops = rc52Loops()
    // repin-3: the hub-inlet bands are read from blocks/, never typed (20LIC5002 moved 0.0037 → 0.0016 m at 4594eb4d).
    const band = (tag: string) => (op01LoopsHubInlet.get('loops') as ReadonlyArray<{ loopTag: string; controlBand_si?: number }>).find(l => l.loopTag === tag)!.controlBand_si
    expect(loops.map(l => [l.loopTag, l.band?.value, l.gated])).toEqual([['OP01.S.20PIC5001', band('OP01.S.20PIC5001'), false], ['OP01.S.20LIC5001', band('OP01.S.20LIC5001'), false], ['OP01.S.20LIC5002', band('OP01.S.20LIC5002'), false], ['20LIC2001', undefined, true], ['20LIC2002', undefined, true]])
    expect(loops[0]!.band!.source).toBe('op01-loops-hub-inlet#loops[loopTag=OP01.S.20PIC5001].controlBand_si')
    expect(loops.filter(l => l.gated).map(l => [l.variableId, l.setPoint])).toEqual([['oilBayLevel.OP01.S.20VA002', 0.94], ['interfaceLevel.OP01.S.20VA002', -0.2]])
  })
})

describeCase('the D2-07 (ii) window', () => {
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

describeCase('the six 20VA002 level alarm points (limit only, at each scan)', () => {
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

/** A field double: advance to `to_s` accepts the listed steps of that window, then throws the window's error if any
 * (a validity event published first at its instant, as the field does). */
const fieldDouble = (windows: ReadonlyArray<{ readonly accepted: ReadonlyArray<number>; readonly error?: unknown; readonly event_s?: number }>) => {
  const observers = new Set<RunObserver>(), handlers = new Set<(e: F2FieldEvent) => void>(), sampled: number[] = []
  let k = 0, time_s = 0
  return {
    sampled,
    time_s: () => time_s,
    advance: (to_s: number) => {
      const w = windows[k++]!
      for (const t of w.accepted) for (const o of observers) o.accepted?.(t, new Float64Array(0))
      if (w.error !== undefined) {
        if (w.error instanceof ValidityEvent) for (const h of handlers) h({ kind: 'validity', t_s: w.event_s!, reasonId: w.error.reasonId, message: w.error.message })
        throw w.error
      }
      time_s = to_s
      return { steps: w.accepted.length } as unknown as F2AdvanceReport
    },
    sampleLoggedStates: (t_s: number) => { sampled.push(t_s) },
    subscribe: (h: (e: F2FieldEvent) => void) => { handlers.add(h); return () => { handlers.delete(h) } },
    watch: (o: RunObserver) => { observers.add(o); return () => { observers.delete(o) } },
  }
}
const window = (start_s: number, end_s: number) => ({ start_s, end_s, maxRelativeChange: 1, fieldMaxRelativeChange: 1, fieldArgMax: 'C1', loops: [] })
const cr39 = new UnsupportedError('CR-39 (x_T of a link series)', 'the gas form on OP01.S.20HV5001 at gas mass fraction 0.8000000042')
const e6 = new ValidityEvent('layer-lost', 'no aqueous phase (E-6)', 'OP01.S.20VA002')
const ran = (n: number) => Array.from({ length: n }, (_, k) => ({ accepted: [k * 60 + 30, (k + 1) * 60] }))

describeCase('the window loop stops on a validity event or an unsupported at the floor (SR-06, D2-54)', () => {
  test.each([
    ['unsupported after four windows: its unit, t the last accepted step', [...ran(4), { accepted: [258.45], error: cr39 }], { kind: 'unsupported', unit: cr39.unit, message: cr39.message, t_s: 258.45 }, 4],
    ['validity in the second window: t the event\'s instant', [...ran(1), { accepted: [70], error: e6, event_s: 75.3 }], { kind: 'validity', event: e6, message: e6.message, t_s: 75.3 }, 1],
    ['unsupported in the first window: t the restart instant', [{ accepted: [], error: cr39 }], { kind: 'unsupported', unit: cr39.unit, message: cr39.message, t_s: 0 }, 0],
  ] as const)('%s', (_, script, stopped, kept) => {
    const field = fieldDouble(script)
    const loop = rc52WindowLoop(field, 3600, window)
    expect(loop.stopped).toEqual(stopped as never)
    expect(loop.windows.map(w => w.end_s)).toEqual(Array.from({ length: kept }, (_, k) => (k + 1) * 60))
    expect([loop.reports.length, field.sampled, loop.steady]).toEqual([kept, Array.from({ length: kept }, (_, k) => (k + 1) * 60), undefined])
  })
  test('any other error propagates', () => {
    expect(() => rc52WindowLoop(fieldDouble([...ran(2), { accepted: [130], error: new Error('boom') }]), 3600, window)).toThrow('boom')
  })
  test('no stop: windows up to the cap', () => {
    const loop = rc52WindowLoop(fieldDouble(ran(3)), 180, window)
    expect([loop.windows.length, loop.stopped]).toEqual([3, undefined])
  })
})

describeCase('an end not run by ruling (D2-56)', () => {
  test('RC-49 is ruled not to run, naming CR-46 and Q-BOOT49; RC-48 runs', () => {
    expect(rc52EndsNotRun['RC-48']).toBeUndefined()
    expect(rc52EndsNotRun['RC-49']!.ruling).toBe('D2-56')
    for (const name of ['CR-46', 'Q-BOOT49']) expect(rc52EndsNotRun['RC-49']!.reason).toContain(name)
  })
  test('runRc52End refuses it before building anything', () => {
    expect(() => runRc52End({} as never, 'RC-49', () => 0)).toThrow('D2-56')
  })
})
