// Boundary tests of kernel/case/rc53.ts: the run length from the LALL row (Q-PLAN53-7 (a)), the SIF exceedance (no
// closure counts as the run length; LALL never reached refuses), the arming, a closure kept only if reached, and the
// shared transient loop on a double field (windows sampled; a validity event and an unsupported stop it, D2-54).
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { endStateErrors, expectedEndState } from '../logic/levels.ts'
import { rc53Arming, rc53CheckUndetermined, rc53Labels, rc53RunLength_s, rc53SifExceedance, reached, referenceItems, transientRun } from './rc53.ts'

describeCase('rc53', () => {
  test('run length: 122 + 117 + 110 s of #processSafetyTimes[initiator=LALL]', () => expect(rc53RunLength_s()).toBe(349))
  test.each([
    ['closed inside the PST', 100, 103.4, 349, 110, 0],
    ['closed after the PST', 100, 215, 349, 110, 5],
    ['no closure: the run length', 100, undefined, 349, 110, 139],
  ] as const)('SIF exceedance: %s', (_, detected, closed, length, pst, value) => expect(rc53SifExceedance(detected, closed, length, pst)).toBeCloseTo(value, 9))
  test('LALL never reached refuses', () => expect(() => rc53SifExceedance(undefined, 10, 349, 110)).toThrow('unsupported'))
  test('arming: PSD-1, ESD-1 and the HIPPS on its own node (CR-24), 20LT5001 failed high at 2.99 m from 0, no command', () => {
    expect(rc53Arming()).toMatchObject({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1'], failures: [{ tag: 'OP01.S.20LT5001', value: 2.99, quality: 'good', from_s: 0 }], received: [], commands: [] })
  })
  test('a closure is kept only if the run reached it', () => expect([reached(3.2, 5), reached(3.2, 3.2), reached(30.7, 5), reached(undefined, 5)]).toEqual([3.2, 3.2, undefined, undefined]))
  test('the SIF item names 20XV5001; the labels parse in the receipt schema', () => {
    expect(referenceItems('rc53', 'rc53SifResponseExceedanceError_s')[0]!.element).toBe('OP01.S.20XV5001')
    const key = { key: 'rc53SifResponseExceedanceError_s', status: 'measured', value: 0, elements: [{ element: 'OP01.S.20XV5001', error: 0 }], labels: [...rc53Labels, 'MP p held (W2-23)'], boundaryLimited: true }
    expect(caseReceiptSchema.shape.keys.parse([key])).toHaveLength(1)
  })
})

// fix-rc53-f0, owner D2-66 fallback (b): after a stop the check count is measured only if every item is fixed before it.
describeCase('rc53CheckUndetermined (D2-66 (b))', () => {
  const expected = expectedEndState('RC-53')
  const latch = (tag: string, at_s: number, firstOut: string[] = []) => ({ tag, kind: 'SB' as const, latched: true, at_s, firstOut })
  const xv = { tag: 'OP01.S.20XV5001', action: 'close', element: 'on-off', commanded_s: 159.2, closed_s: 162.2 }
  const heater = { tag: 'OP01.S.20HA5001', action: 'trip', element: 'heater', commanded_s: 162.3 }
  const lall = latch('OP01.S.SB.20VA005-LALL', 159.1, ['20VA005-LALL'])
  test('the second run: the heater trip falls after the stop at 162.25 s, so the key is not determined', () => {
    const errors = endStateErrors([lall, latch('OP01.S.SB.DT-20HA5001', 162.2)] as never, [xv] as never, expected)
    expect(errors.map(e => e.tag)).toEqual(['OP01.S.20HA5001'])
    const open = rc53CheckUndetermined(errors, expected, 159.1)
    expect(open[0]).toStartWith('finalElement OP01.S.20HA5001')
    // the must-not items are open until the run's end: a stop never fixes them unless violated
    expect(open.slice(1)).toEqual(['lbMustNotLatch OP01.S.LB.PSD (not violated yet)', 'lbMustNotLatch OP01.S.LB.USD-20VA002 (not violated yet)', 'mustNotAct OP01.S.20XV5002 (not violated yet)', 'mustNotAct OP01.S.20XV5003 (not violated yet)'])
  })
  test('every item fixed before the stop (each must met, each must-not violated): nothing open', () => {
    const errors = endStateErrors([lall, latch('OP01.S.SB.DT-20HA5001', 162.2), { tag: 'OP01.S.LB.PSD', kind: 'LB', latched: true, at_s: 100, firstOut: [] }, { tag: 'OP01.S.LB.USD-20VA002', kind: 'LB', latched: true, at_s: 100, firstOut: [] }] as never,
      [xv, heater, { tag: 'OP01.S.20XV5002', action: 'close', element: 'on-off', commanded_s: 100 }, { tag: 'OP01.S.20XV5003', action: 'close', element: 'on-off', commanded_s: 100 }] as never, expected)
    expect(errors.every(e => e.item === 'lbMustNotLatch' || e.item === 'mustNotAct')).toBe(true)
    expect(rc53CheckUndetermined(errors, expected, 159.1)).toEqual([])
  })
  test('LALL not detected at the stop is open', () => expect(rc53CheckUndetermined([], { ...expected, lbMustNotLatch: [], mustNotAct: [] }, undefined)).toEqual(['LALL detection (not reached)']))
})

describeCase('transientRun (D2-51, D2-54)', () => {
  const double = (fail?: { at: number; error: () => Error }) => {
    let t = 0
    const samples: number[] = [], handlers: Array<(e: { kind: string; t_s: number }) => void> = [], observers: Array<{ accepted?: (t: number) => void; scan?: (t: number) => void }> = []
    return {
      samples,
      field: ({
        time_s: () => t,
        advance: (to: number) => {
          // a stop mid-window: the last scan completed at fail.at, the field's time left at the window's start
          if (fail !== undefined && to > fail.at) { observers.forEach(o => { o.accepted?.(fail.at); o.scan?.(fail.at) }); handlers.forEach(h => h({ kind: 'validity', t_s: fail.at + 0.05 })); throw fail.error() }
          t = to; observers.forEach(o => o.accepted?.(to)); return { steps: 1, restarts: 0, scans: 1, diagnostics: {} } as never
        },
        sampleLoggedStates: (s: number) => { samples.push(s) },
        subscribe: (h: never) => { handlers.push(h); return () => {} },
        watch: (o: never) => { observers.push(o); return () => {} },
      }) as unknown as Parameters<typeof transientRun>[0],
    }
  }
  const windows = (t: number) => (t >= 130 ? undefined : { to_s: Math.min(130, (Math.floor(t / 60) + 1) * 60), window: true })
  test('runs each target and samples its window', () => {
    const d = double()
    expect(transientRun(d.field, windows)).toMatchObject({ stopped: undefined, simulated_s: 130 })
    expect(d.samples).toEqual([60, 120, 130])
  })
  test('a validity event stops it at the event instant; an unsupported at the last accepted step, with its unit', () => {
    const v = double({ at: 70, error: () => new ValidityEvent('layer-lost', 'x', 'v') as Error })
    expect(transientRun(v.field, windows).stopped).toMatchObject({ kind: 'validity', t_s: 70.05 })
    expect(v.samples).toEqual([60])
    const u = double({ at: 70, error: () => { try { return unsupported('plan-RC-13 (link reverse flow)', 'Δp 0') } catch (e) { return e as Error } } })
    expect(transientRun(u.field, windows).stopped).toMatchObject({ kind: 'unsupported', unit: 'plan-RC-13 (link reverse flow)', t_s: 70 })
  })
  test('simulated_s is the time reached: the last completed scan of a stop mid-window, not the window\'s start', () => {
    const u = double({ at: 102.2, error: () => { try { return unsupported('case-RC-53 (CR-43, the MP gas link)', 'a gas draw') } catch (e) { return e as Error } } })
    expect(transientRun(u.field, windows).simulated_s).toBe(102.2)
  })
})
