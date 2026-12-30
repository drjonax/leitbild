// Boundary tests of kernel/case/rc14.ts: the end rule with the owner's n and a band as a test input (Q-PLAN14-6 (a),
// D2-65 amended; the band Q-CASE14-2's, D2-68: rc52RelativeChangeLimit), the end test (a fall confirms, a plateau within
// the band confirms, a creep above it does not), the cap (D2-67) and its stop, the CR-50 stop naming and the peak key's
// branches (confirmed; cap; CR-50 stop before and after confirmation), the arming, the keys over the points, and the trace
// after the last closure (D2-68: every scan, or min and max per bucket past the limit).
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import type { Rc52Stop } from './rc52.ts'
import { rc52Cap_s, rc52RelativeChangeLimit } from './rc52.ts'
import { bandAt, rc14Trace, rc14TraceMaxPoints, rc14Arming, rc14Band, rc14BandRuling, rc14Cap, rc14CapRuling, rc14CapStop, rc14EndReached, rc14EndRule, rc14FallScans, rc14KeysOver, rc14PeakCapReason, rc14PeakKey, rc14PeakNotConfirmed, rc14StopOf, type Rc14Key } from './rc14.ts'

/** The ruled band (D2-68): D2-07 (ii)'s relative-change limit. */
const band = rc14Band()
const rule = rc14EndRule(band)
const falling = (n: number) => [6.70e6, 6.72e6, ...Array.from({ length: n }, (_, k) => 6.72e6 - (k + 1) * 10)]
const cr50: Rc52Stop = { kind: 'unsupported', unit: 'plan-RC-13 (link reverse flow)', message: 'OP01.CG.13XV0010 at Δp 0', t_s: 1300 }

describeCase('the RC-14 end rule (D2-58, Q-PLAN14-6 (a))', () => {
  test('n is the owner\'s 10 scans by default with the band given; n not a positive integer refuses', () => {
    expect(rule).toEqual({ kind: 'max-confirmed-after-isolation', tag: 'OP01.CG.13PT0011', fallScans: 10, band, source: 'owner Q-PLAN14-6 (a), D2-65 amended' })
    expect(rc14FallScans).toBe(10)
    expect(() => rc14EndRule(band, 0)).toThrow('unsupported')
    expect(() => rc14EndRule(band, 2.5)).toThrow('unsupported')
  })
  test('the band hook is the ruled constant (D2-68: rc52RelativeChangeLimit, relative); a band not finite and positive refuses', () => {
    expect(rc14BandRuling).toEqual({ kind: 'relative', value: rc52RelativeChangeLimit, source: 'owner Q-CASE14-2 (a), D2-68: rc52RelativeChangeLimit (D2-07 (ii))' })
    expect(rc14Band()).toBe(rc14BandRuling!)
    expect(rc14Band().value).toBe(rc52RelativeChangeLimit)
    expect(() => rc14Band({ ...band, value: 0 })).toThrow('unsupported')
    expect(() => rc14Band({ ...band, value: Number.NaN })).toThrow('unsupported')
    expect([bandAt(band, 5e6), bandAt({ kind: 'absolute', value: 27235 }, 5e6)]).toEqual([5, 27235])
  })
  // 6.72 MPa: the band is 6.72 Pa per window.
  const flat = (n: number, step = 0) => [6.70e6, 6.72e6, ...Array.from({ length: n }, (_, k) => 6.72e6 + (k + 1) * step)]
  test.each([
    ['not isolated', undefined, falling(10), undefined],
    ['fallen over 9 scans', 35.1, falling(9), undefined],
    ['a fall over 10 scans confirms', 35.1, falling(10), 'fall'],
    ['a flat scan in the last 10: a plateau', 35.1, [...falling(10).slice(0, 6), falling(10)[5]!, ...falling(10).slice(6)], 'plateau'],
    ['a plateau within the band confirms', 35.1, flat(10, 0.5), 'plateau'],
    ['an exact plateau confirms', 35.1, flat(10), 'plateau'],
    ['a creep above the band over the 10 scans does not confirm', 35.1, flat(10, 0.7), undefined],
    ['a single rise above the band does not confirm', 35.1, [...flat(9), 6.72e6 + 7], undefined],
    ['still rising', 35.1, Array.from({ length: 20 }, (_, k) => 6.7e6 + k * 100), undefined],
  ] as const)('%s', (_, isolated_s, pressures_Pa, expected) => expect(rc14EndReached(rule, { isolated_s, pressures_Pa })).toBe(expected))
  test('the band is the rule\'s: a creep inside a wider band confirms', () => {
    expect(rc14EndReached(rc14EndRule({ kind: 'absolute', value: 27235, source: 'test' }), { isolated_s: 1, pressures_Pa: flat(10, 0.7) })).toBe('plateau')
  })
})

describeCase('the peak key and the CR-50 stop (D2-54, D2-65)', () => {
  test('a link zero-drop refusal is recorded naming CR-50; other stops unchanged', () => {
    expect(rc14StopOf(cr50)).toMatchObject({ kind: 'unsupported', unit: 'CR-50 (Δp_reg at the departure link; solver: plan-RC-13 (link reverse flow))', t_s: 1300 })
    const hy4: Rc52Stop = { kind: 'unsupported', unit: 'CR-39 and CR-42 (HY-4 switch in a case, D2-15, D2-54)', message: 'x', t_s: 9 }
    expect(rc14StopOf(hy4)).toBe(hy4)
  })
  // The page's approved peaks (reference-cases.md#rc14, CR-51, OA-101): 6.6132 MPa at rf1, 6.6607 MPa at RC-50.
  test('confirmed fall: measured |peak − reference| at the point', () => {
    expect(rc14PeakKey('rf1', 6.75e6, true, undefined)).toMatchObject({ status: 'measured', value: 136800, elements: [{ element: 'OP01.C.rf1-multiphase-pipeline', fieldLifePoint: 'rf1', error: 136800 }], labels: ['bound reference (W2-39, CR-51)', 'T90 not modelled (logged)'] })
  })
  test('cap reached, peak absent: \'maximum not confirmed: cap (D2-41)\', the cap a D2-54 stop', () => {
    const stop = rc14CapStop(rc14Cap(), 3600)
    expect(stop).toEqual({ kind: 'cap', unit: 'cap (D2-41): owner Q-CASE14-1 (a), D2-67: rc52Cap_s (D2-41)', message: 'maximum not confirmed: cap (D2-41); cap of 3600 s after the step reached', t_s: 3600 })
    expect(rc14StopOf(stop)).toBe(stop)
    expect(rc14PeakKey('rf1', 6.75e6, false, stop)).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakCapReason })
    expect(rc14PeakCapReason).toBe('maximum not confirmed: cap (D2-41)')
  })
  test('a plateau confirmed: the peak (the maximum, the plateau value) is measured', () => {
    expect(rc14PeakKey('rf1', 6.75e6, true, undefined)).toMatchObject({ status: 'measured', value: 136800 })
  })
  test('CR-50 stop before confirmation: absent with the owner\'s wording', () => {
    expect(rc14PeakKey('RC-50', 7.1e6, false, rc14StopOf(cr50))).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakNotConfirmed })
    expect(rc14PeakNotConfirmed).toBe('maximum not confirmed: stopped at the departure link, CR-50')
  })
  test('CR-50 stop after confirmation: still measured', () => {
    expect(rc14PeakKey('RC-50', 7.0e6, true, rc14StopOf(cr50))).toMatchObject({ status: 'measured', value: 339300 })
  })
})

describeCase('the cap hook (Q-CASE14-1 (a), D2-67)', () => {
  test('the ruling is D2-41\'s rc52Cap_s, 3 600 s; a cap not positive refuses', () => {
    expect(rc14CapRuling).toEqual({ cap_s: rc52Cap_s, source: 'owner Q-CASE14-1 (a), D2-67: rc52Cap_s (D2-41)' })
    expect(rc14Cap()).toEqual({ cap_s: 3600, source: 'owner Q-CASE14-1 (a), D2-67: rc52Cap_s (D2-41)' })
    expect(rc14Cap({ cap_s: 3600, source: 'D2-41' })).toEqual({ cap_s: 3600, source: 'D2-41' })
    expect(() => rc14Cap({ cap_s: 0, source: 'x' })).toThrow('unsupported')
  })
})

describeCase('the trace after the last closure (D2-68)', () => {
  const samples = (n: number) => Array.from({ length: n }, (_, k) => [35 + k * 0.1, 6.7e6 + ((k * 37) % 101)] as const)
  test('up to the limit: every scan, from the last closure', () => {
    const t = rc14Trace(35, samples(50))
    expect(t).toMatchObject({ tag: 'OP01.CG.13PT0011', from_s: 35, scans: 50, sampling: 'every safety-node scan' })
    expect(t.samples).toEqual(samples(50))
    expect(rc14TraceMaxPoints).toBe(4000)
  })
  test('past the limit: each bucket keeps its min and max scan, in time order; the global extremes survive', () => {
    const all = samples(35965), t = rc14Trace(35, all)
    expect(t).toMatchObject({ scans: 35965, sampling: 'min and max of each bucket of scans', scansPerBucket: 18 })
    expect(t.samples.length).toBeLessThanOrEqual(rc14TraceMaxPoints)
    const ps = all.map(s => s[1]), kept = t.samples.map(s => s[1])
    expect([Math.min(...kept), Math.max(...kept)]).toEqual([Math.min(...ps), Math.max(...ps)])
    expect(t.samples.every((s, k) => k === 0 || s[0] > t.samples[k - 1]![0])).toBe(true)
    const first = all.slice(0, 18).map(s => s[1])
    expect(t.samples.slice(0, 2).map(s => s[1]).sort((a, b) => a - b)).toEqual([Math.min(...first), Math.max(...first)])
  })
})

describeCase('arming and keys over points', () => {
  test('arming: five nodes, the HIPPS on its own (CR-24), the received input stuck from 0, the PSD press at 0', () => {
    expect(rc14Arming()).toMatchObject({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', from_s: 0 }], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] })
  })
  test('peak and isolation: the largest over points; counts summed; absent at a point stays absent', () => {
    const m = (key: string, value: number, pointId: string): Rc14Key => ({ key, status: 'measured', value, elements: [{ fieldLifePoint: pointId, error: value }] })
    const at = (pointId: 'RC-50' | 'rf1', peak: number, count: number) => ({ pointId, keys: [m('rc14LinePeakPressureError_Pa', peak, pointId), m('rc14WellIsolationTimeError_s', 0, pointId), m('rc14FinalElementError_count', count, pointId), m('rc14ShutdownLevelError_count', 0, pointId), m('rc14LimitExceedanceError_count', 0, pointId)] })
    const keys = rc14KeysOver([at('RC-50', 290000, 1), at('rf1', 98000, 2)])
    expect(keys[0]).toMatchObject({ value: 290000, elements: [{ fieldLifePoint: 'RC-50' }, { fieldLifePoint: 'rf1' }] })
    expect(keys[2]).toMatchObject({ value: 3, elements: [{ error: 3 }] })
    const stopped = { pointId: 'rf1' as const, keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'absent' as const, reason: rc14PeakNotConfirmed }] }
    expect(rc14KeysOver([at('RC-50', 1, 0), stopped])[0]).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: `rf1: ${rc14PeakNotConfirmed}` })
  })
})
