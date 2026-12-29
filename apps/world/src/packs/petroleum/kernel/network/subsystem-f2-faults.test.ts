// Faults on demand at the F2 platforms' boundary (`fault`, `scan`, `truth`): a wrong reading reaches the loops, the
// safety nodes and the alarms alike while the truth stands; a faulted valve doesn't follow its orders until the fault
// goes.
import { describe, expect, test } from 'bun:test'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { createSignalFaults } from '../measurement/faults.ts'
import { createMeasurement } from '../measurement/measurement.ts'
import { carlGustaf, cgArming, close, open, press, reset, scan, silvia, silviaArming, stack } from './subsystem-f2-operator.fixture.test.ts'

const signal = (tagId: string) => (op01SignalsS2.get('signals') as ReadonlyArray<Record<string, unknown>>).find(r => r.tagId === tagId)! as { rangeLow_si: number; rangeHigh_si: number }
const span = (tagId: string) => signal(tagId).rangeHigh_si - signal(tagId).rangeLow_si

describe('one transmitter', () => {
  const tag = 'OP01.S.20LT5001', at = () => {
    const faults = createSignalFaults(), truth = { now: 1.5 }, m = faults.on(createMeasurement([{ tag, variableId: 'level.v' }]))
    const read = (t: number) => { m.sample(t, { read: () => truth.now }); return m.read(tag) }
    return { faults, truth, m, read }
  }
  test('bias and drift add, at their default sizes low; a new one replaces the old; removed, the reading is the truth', () => {
    const { faults, m, read } = at()
    read(0); faults.inject(tag, { fault: 'bias' }, 10, m.read(tag))
    expect(read(10).value).toBeCloseTo(1.5 - 0.03 * span(tag), 12)
    faults.inject(tag, { fault: 'drift' }, 20, m.read(tag))
    expect(read(1020).value).toBeCloseTo(1.5 - (0.03 + 5.6e-3) * span(tag), 12)
    faults.inject(tag, { fault: 'bias', size: 0.05 }, 1030, m.read(tag)); faults.remove(tag, 'drift')
    expect(read(1030).value).toBeCloseTo(1.5 + 0.05 * span(tag), 12)
    faults.remove(tag); expect(read(1040).value).toBe(1.5)
  })
  test('frozen keeps the last reading for its hour, with a good quality; past the range a reading is clipped and says so', () => {
    const { faults, truth, m, read } = at()
    read(0); faults.inject(tag, { fault: 'frozen' }, 1, m.read(tag)); truth.now = 2
    expect(read(1)).toMatchObject({ value: 1.5, sampled_s: 1 })
    expect([read(3600.9).value, read(3601).value]).toEqual([1.5, 2])
    faults.inject(tag, { fault: 'bias', size: -0.1 }, 3602, m.read(tag)); truth.now = signal(tag).rangeLow_si
    expect(read(3602)).toMatchObject({ value: signal(tag).rangeLow_si - 0.0125 * span(tag), quality: 'outside-hard-range' })
  })
  test('sizes outside the page\'s range are refused', () => {
    const { faults } = at()
    expect([faults.refusal(tag, { fault: 'bias', size: 0.5 }), faults.refusal(tag, { fault: 'drift', size: 1 }), faults.refusal('OP01.S.20XV5001', { fault: 'bias' })].every(r => typeof r === 'string')).toBe(true)
    expect(faults.refusal(tag, { fault: 'drift', size: 2.8e-5 })).toBeUndefined()
  })
})

describe('on a platform', () => {
  test('a line transmitter reading high trips the PSD and gives its alarms while the pressure stands', () => {
    const cg = carlGustaf(cgArming)
    cg.go(2); cg.line.now = stack.alarmHighPressure_Pa! - 1e5; cg.go()
    expect(cg.part.fault!({ tag: 'OP01.CG.13PT0011', fault: 'bias', size: 0.1 })).toEqual({ ok: true })
    expect(cg.go()).toContain('line-PAHH annunciated')
    expect(cg.part.truth().shutdowns!.map(l => l.tag)).toContain('OP01.CG.LB.PSD')
  })
  test('a biased level transmitter moves its controller, which comes back when the bias goes', () => {
    const s = silvia(), loop = 'OP01.S.20LIC5001'
    s.go(2); s.part.fault!({ tag: 'OP01.S.20LT5001', fault: 'bias', size: 0.05 }); s.go(20)
    const moved = s.loop(loop).output_fraction!
    s.part.fault!({ tag: 'OP01.S.20LT5001', fault: 'bias', remove: true }); s.go(20)
    expect(s.loop(loop).output_fraction).not.toBeCloseTo(moved, 4)
    expect(s.part.fault!({ tag: 'OP01.S.20LT9999', fault: 'frozen' })).toMatchObject({ ok: false, reasonId: 'unknown-target' })
    expect(s.part.fault!({ tag: 'OP01.S.20LT5001', fault: 'stuck' })).toMatchObject({ ok: false })
  })
  test('a stuck shutdown valve stays open under a PSD, though ordered shut, and shuts when it comes loose', () => {
    const s = silvia({ ...silviaArming, commands: [] }), xv = 'OP01.S.20XV5001'
    s.part.fault!({ tag: xv, fault: 'stuck' }); s.go()
    s.send('OP01.S.HS.PSD-manual-silvia-cr', press); s.go(100)
    expect([s.seen(xv), s.seen('OP01.S.20XV5002')]).toMatchObject([{ travel_fraction: 1, command: 'closed' }, { travel_fraction: 0 }])
    s.part.fault!({ tag: xv, remove: true }); s.go(40)
    expect(s.seen(xv)).toMatchObject({ travel_fraction: 0 })
  })
  test('without signal a valve goes to its fail end and ignores its orders; the inlet choke stays where it is', () => {
    const s = silvia(), [xv, lv, choke] = ['OP01.S.20XV5001', 'OP01.S.20LV5001', 'OP01.S.20HV5001']
    s.go(); for (const tag of [xv, lv, choke]) expect(s.part.fault!({ tag, fault: 'no-signal' })).toEqual({ ok: true })
    s.go(); s.send(xv, open); s.send('OP01.S.20LIC5001', { kind: 'mode', mode: 'manual', output: 0.6 }); s.send(choke, { kind: 'opening', value: 0.2 }); s.go(150)
    expect([s.seen(xv), s.seen(lv), s.choke.travel]).toMatchObject([{ travel_fraction: 0 }, { travel_fraction: 0 }, 0.4])
    for (const tag of [xv, lv, choke]) s.part.fault!({ tag, remove: true })
    s.go(300)
    expect([s.seen(xv), s.seen(lv), s.choke.travel]).toMatchObject([{ travel_fraction: 1 }, { travel_fraction: expect.closeTo(0.6, 5) }, 0.2])
  })
  test('a stuck choke holds its travel against a new set point', () => {
    const cg = carlGustaf(), tag = 'OP01.CG.13HV0004-P01', travel = () => cg.part.truth().valves!.find(v => v.tag === tag)!.travel_fraction
    cg.go(); const at = travel()
    cg.part.fault!({ tag, fault: 'stuck' }); cg.go()
    cg.part.write('OP01.CG.13HIC0004-P01', { kind: 'set-point', value: 0.1 }); cg.go(100)
    expect(travel()).toBe(at)
  })
})
