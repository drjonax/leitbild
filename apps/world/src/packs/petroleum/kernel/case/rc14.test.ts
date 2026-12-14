// Boundary tests of kernel/case/rc14.ts: the end rule with the owner's n (Q-PLAN14-6 (a), D2-65), the end test, the
// CR-50 stop naming and the peak key's three branches (confirmed fall; CR-50 stop before confirmation; a stop after
// confirmation), the arming, and the keys over the points (peak and isolation the largest, counts summed).
import { describe, expect, test } from 'bun:test'
import type { Rc52Stop } from './rc52.ts'
import { rc14Arming, rc14Cap, rc14CapRuling, rc14EndReached, rc14EndRule, rc14FallScans, rc14KeysOver, rc14PeakKey, rc14PeakNotConfirmed, rc14StopOf, type Rc14Key } from './rc14.ts'

const rule = rc14EndRule()
const falling = (n: number) => [6.70e6, 6.72e6, ...Array.from({ length: n }, (_, k) => 6.72e6 - (k + 1) * 10)]
const cr50: Rc52Stop = { kind: 'unsupported', unit: 'plan-RC-13 (link reverse flow)', message: 'OP01.CG.13XV0010 at Δp 0', t_s: 1300 }

describe('the RC-14 end rule (D2-58, Q-PLAN14-6 (a))', () => {
  test('n is the owner\'s 10 scans by default; n not a positive integer refuses', () => {
    expect(rule).toEqual({ kind: 'fall-after-isolation', tag: 'OP01.CG.13PT0011', fallScans: 10, source: 'owner Q-PLAN14-6 (a), D2-65' })
    expect(rc14FallScans).toBe(10)
    expect(() => rc14EndRule(0)).toThrow('unsupported')
    expect(() => rc14EndRule(2.5)).toThrow('unsupported')
  })
  test.each([
    ['not isolated', undefined, falling(10), false],
    ['fallen over 9 scans', 35.1, falling(9), false],
    ['fallen over 10 scans', 35.1, falling(10), true],
    ['a flat scan in the last 10', 35.1, [...falling(10).slice(0, 6), falling(10)[5]!, ...falling(10).slice(6)], false],
    ['still rising', 35.1, Array.from({ length: 20 }, (_, k) => 6.7e6 + k), false],
  ] as const)('%s', (_, isolated_s, pressures_Pa, expected) => expect(rc14EndReached(rule, { isolated_s, pressures_Pa })).toBe(expected))
})

describe('the peak key and the CR-50 stop (D2-54, D2-65)', () => {
  test('a link zero-drop refusal is recorded naming CR-50; other stops unchanged', () => {
    expect(rc14StopOf(cr50)).toMatchObject({ kind: 'unsupported', unit: 'CR-50 (Δp_reg at the departure link; solver: plan-RC-13 (link reverse flow))', t_s: 1300 })
    const hy4: Rc52Stop = { kind: 'unsupported', unit: 'CR-39 and CR-42 (HY-4 switch in a case, D2-15, D2-54)', message: 'x', t_s: 9 }
    expect(rc14StopOf(hy4)).toBe(hy4)
  })
  test('confirmed fall: measured |peak − reference| at the point', () => {
    expect(rc14PeakKey('rf1', 6.75e6, true, undefined)).toMatchObject({ status: 'measured', value: 19000, elements: [{ element: 'OP01.C.rf1-multiphase-pipeline', fieldLifePoint: 'rf1', error: 19000 }], labels: ['bound reference (W2-39, CR-51)', 'T90 not modelled (logged)'] })
  })
  test('the cap ends the run unconfirmed: absent naming the cap\'s ruling', () => {
    expect(rc14PeakKey('rf1', 6.75e6, false, undefined, { cap_s: 3600, source: 'ruling X' })).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: 'maximum not confirmed: cap of 3600 s reached (ruling X)' })
  })
  test('CR-50 stop before confirmation: absent with the owner\'s wording', () => {
    expect(rc14PeakKey('RC-50', 7.1e6, false, rc14StopOf(cr50))).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakNotConfirmed })
    expect(rc14PeakNotConfirmed).toBe('maximum not confirmed: stopped at the departure link, CR-50')
  })
  test('CR-50 stop after confirmation: still measured', () => {
    expect(rc14PeakKey('RC-50', 7.0e6, true, rc14StopOf(cr50))).toMatchObject({ status: 'measured', value: 11000 })
  })
})

describe('the cap hook (Q-CASE14-1, open)', () => {
  test('no ruling yet refuses; a ruled cap is used as given; a cap not positive refuses', () => {
    expect(rc14CapRuling).toBeUndefined()
    expect(() => rc14Cap()).toThrow('unsupported: the RC-14 run cap (no ruling yet) is built in owner Q-CASE14-1')
    expect(rc14Cap({ cap_s: 3600, source: 'D2-41' })).toEqual({ cap_s: 3600, source: 'D2-41' })
    expect(() => rc14Cap({ cap_s: 0, source: 'x' })).toThrow('unsupported')
  })
})

describe('arming and keys over points', () => {
  test('arming: four nodes, the received input stuck from 0, the PSD press at 0', () => {
    expect(rc14Arming()).toMatchObject({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', from_s: 0 }], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] })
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
