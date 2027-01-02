// Boundary test of tools/run-case-s2-transient.ts on doubles: RC-14 built with the ruled band (D2-68) and cap (D2-67),
// the cap with 13PT0011's trace in the receipt and the --trace-out sidecar (D2-68), perf.simulated_s is the time reached at a stop mid-window (RC-53's first run read 120), the cap
// recorded as a stop (D2-54), a
// validity event at a point's start stops that point only (D2-34), the receipt fields over RC-14's points (parsed by the receipt schema: keys over points, safety
// with injections and the end, the stop, the budget from rf1's run), and RC-53's single point.
import { describe, expect, test } from 'bun:test'
import { describeCase } from './case-gate.ts'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import { rc14Cap, rc14CapStop, rc14EndRule, rc14Trace, rc14PeakCapReason, rc14PeakNotConfirmed, type Rc14PointRun } from '../kernel/case/rc14.ts'
import { rc53MpAbsentReason, transientRun } from '../kernel/case/rc53.ts'
import { unsupported, UnsupportedError } from '../kernel/unsupported.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { startStopOf, traceSidecar, transientCase, transientReceiptFields, type TransientPointRun } from './run-case-s2-transient.ts'

const diagnostics = { bdf1Steps: 1, bdf2Steps: 1, newtonIterations: 4, maxNewtonIterationsPerStep: 2, worstContraction: 0.1, maxScaledResidual: 0, residualEvaluations: 9, jacobianBuilds: 1, jacobianReuses: 1, refreshes: { newtonFailed: 0, rateDegraded: 0, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, dampedIterates: 0, shortenedToZero: 0, predictorFallbacks: 0, phaseAppearance: [], minimumGasFraction: 1 }
const node = { nodeId: 'OP01.CG.NODE.PSD-1' as const, scanPeriod_s: 0.1, latches: [{ tag: 'OP01.CG.LB.PSD', kind: 'LB' as const, latched: true, at_s: 1, firstOut: ['cg-line-PAHH'] }], finalElements: [{ tag: 'OP01.CG.13XV0002-P01', action: 'close' as const, element: 'on-off' as const, commanded_s: 1.1, closed_s: 31.1 }], notEvaluated: [], warnings: [], received: [] }
const band = { kind: 'relative' as const, value: 1e-6, source: 'test input (Q-CASE14-2 open)' }
const point = (pointId: 'RC-50' | 'rf1', over: Partial<Rc14PointRun> = {}): Rc14PointRun => ({
  pointId, start: { maxScaled: 1e-10, iterations: 3, worst: [], hotReferenceCheck: [] }, reports: [{ steps: 2, restarts: 1, scans: 1, diagnostics }], simulated_s: 40, loggedStates: [], tableSha256: phasePropertiesTableS2Meta.tableSha256, log: {},
  phases: [{ phase: 'start', simulated_s: 0, cpu_s: 1 }, { phase: 'run', simulated_s: 40, cpu_s: pointId === 'rf1' ? 80 : 20 }], safety: { nodes: [node], valves: [] }, end: { rule: rc14EndRule(band), t_s: 33, confirmedBy: 'plateau' },
  keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'measured', value: 5, elements: [{ element: 'OP01.C.rf1-multiphase-pipeline', fieldLifePoint: pointId, error: 5 }] }, { key: 'rc14FinalElementError_count', status: 'measured', value: 1, elements: [{ fieldLifePoint: pointId, error: 1 }] }],
  ...over,
})
const receipt = (fields: ReturnType<typeof transientReceiptFields>) => caseReceiptSchema.parse({ case: 'RC-14', pin: 'c'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: fields.fidelity, consumedPages: [], commands: [], keys: fields.keys, perf: fields.perf, ...fields.fields })

describeCase('run-case-s2-transient', () => {
  test('RC-14 builds with the ruled band (D2-68) over its points; RC-53 runs at rf1 only', () => {
    expect(transientCase('RC-14').points).toEqual(['RC-50', 'rf1'])
    expect(transientCase('RC-53').points).toEqual(['rf1'])
  })
  test('D2-34: a validity event at a point\'s start: that point\'s keys absent with the reason, a stop at t = 0, the other point measured', () => {
    const event = new ValidityEvent('layer-lost', 'no gas at start', 'OP01.S.20VA002')
    const r = receipt(transientReceiptFields('RC-14', [startStopOf('RC-14', 'RC-50', event), point('rf1')]))
    expect(r.keys.find(k => k.key === 'rc14FinalElementError_count')).toEqual({ key: 'rc14FinalElementError_count', status: 'absent', reason: `RC-50: stopped at the start: ${event.message}` })
    expect(r.stoppedPoints).toEqual([{ pointId: 'RC-50', reasonId: 'layer-lost', volumeId: 'OP01.S.20VA002', detail: 'no gas at start', reason: `stopped at the start: ${event.message}`, t_s: 0 }])
    expect(r.perf.simulated_s).toBe(40)
    expect(r.safety!.points.map(p => p.pointId)).toEqual(['rf1'])
    const rc53 = transientReceiptFields('RC-53', [startStopOf('RC-53', 'rf1', event)])
    expect(rc53.keys.map(k => [k.key, k.status])).toEqual([['rc53ReceivingPressureExceedanceError_Pa', 'absent'], ['rc53SifResponseExceedanceError_s', 'absent'], ['rc53CheckError_count', 'absent']])
  })
  test('D2-54: an unsupported at a point\'s start stops that point only, recorded with its unit; the other point measured', () => {
    const stop = (() => { try { return unsupported('a later case (an ion with no aqueous phase; D2-27, Q-REBASE)', 'component 20 with no carrier') } catch (error) { return error as UnsupportedError } })()
    const r = receipt(transientReceiptFields('RC-14', [startStopOf('RC-14', 'RC-50', stop), point('rf1')]))
    expect(r.keys.find(k => k.key === 'rc14FinalElementError_count')).toEqual({ key: 'rc14FinalElementError_count', status: 'absent', reason: `RC-50: stopped at the start: ${stop.message}` })
    expect(r.stoppedPoints).toEqual([{ pointId: 'RC-50', reasonId: 'unsupported', unit: stop.unit, detail: stop.message, reason: `stopped at the start: ${stop.message}`, t_s: 0 }])
    expect(r.safety!.points.map(p => p.pointId)).toEqual(['rf1'])
  })
  test('RC-14 over two points parses: keys over points, safety with injections and end, the CR-50 stop, the budget from rf1', () => {
    const stopped = point('rf1', { end: undefined, stopped: { kind: 'unsupported', unit: 'CR-50 (Δp_reg at the departure link; solver: plan-RC-13 (link reverse flow))', message: 'Δp 0', t_s: 39 }, keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakNotConfirmed }, { key: 'rc14FinalElementError_count', status: 'measured', value: 2, elements: [{ fieldLifePoint: 'rf1', error: 2 }] }] })
    const r = receipt(transientReceiptFields('RC-14', [point('RC-50'), stopped]))
    expect(r.keys.find(k => k.key === 'rc14LinePeakPressureError_Pa')).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: `rf1: ${rc14PeakNotConfirmed}` })
    expect(r.keys.find(k => k.key === 'rc14FinalElementError_count')).toMatchObject({ value: 3, elements: [{ error: 3 }] })
    expect(r.perf.integratorBudget_cpu_s_per_s).toBe(2)
    expect(r.safety!.points[0]).toMatchObject({ pointId: 'RC-50', end: { fallScans: 10, band: { kind: 'relative', value: 1e-6 }, confirmedBy: 'plateau', t_s: 33 }, injections: [{ kind: 'received-stuck', from_s: 0 }, { kind: 'command', target: 'PSD-manual-silvia-cr', from_s: 0 }] })
    expect(r.safety!.points[1]!.end).toBeUndefined()
    expect(r.stoppedPoints).toEqual([{ pointId: 'rf1', reasonId: 'unsupported', unit: 'CR-50 (Δp_reg at the departure link; solver: plan-RC-13 (link reverse flow))', detail: 'Δp 0', reason: 'stopped at t = 39 s: Δp 0', t_s: 39 }])
  })
  test('RC-53: its own keys (MP absent naming CR-43), the 20LT5001 failure as an injection, the start residual', () => {
    const run = { ...point('rf1', { end: undefined, keys: [{ key: 'rc53ReceivingPressureExceedanceError_Pa', status: 'absent', reason: rc53MpAbsentReason }] }), pointId: 'rf1' } as unknown as TransientPointRun
    const fields = transientReceiptFields('RC-53', [run])
    const r = caseReceiptSchema.parse({ case: 'RC-53', pin: 'c'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: 'F2', consumedPages: [], commands: [], keys: fields.keys, perf: fields.perf, ...fields.fields })
    expect(r.keys).toEqual([{ key: 'rc53ReceivingPressureExceedanceError_Pa', status: 'absent', reason: rc53MpAbsentReason }])
    expect(r.safety!.points[0]!.injections).toEqual([{ kind: 'signal-held', target: 'OP01.S.20LT5001', from_s: 0, label: 'fail-high at rangeHigh_si (Q-PLAN53-3)' }])
    expect(r.start?.iterations).toBe(3)
  })
  test('D2-67: the cap is a stop (reasonId cap), the peak absent with the owner\'s wording', () => {
    const capped = point('rf1', { end: undefined, stopped: rc14CapStop(rc14Cap(), 3600), simulated_s: 3600, keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakCapReason }] })
    const r = receipt(transientReceiptFields('RC-14', [capped]))
    expect(r.stoppedPoints).toEqual([{ pointId: 'rf1', reasonId: 'cap', unit: 'cap (D2-41): owner Q-CASE14-1 (a), D2-67: rc52Cap_s (D2-41)', detail: 'maximum not confirmed: cap (D2-41); cap of 3600 s after the step reached', reason: 'stopped at t = 3600 s: maximum not confirmed: cap (D2-41); cap of 3600 s after the step reached', t_s: 3600 }])
    expect(r.keys.find(k => k.key === 'rc14LinePeakPressureError_Pa')).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: `rf1: ${rc14PeakCapReason}` })
    expect(r.perf.simulated_s).toBe(3600)
  })
  test('D2-68: at the cap, the receipt carries 13PT0011\'s trace after the last closure besides the absent reason', () => {
    const trace = rc14Trace(35.1, [[35.1, 6.72e6], [35.2, 6.7201e6], [35.3, 6.7202e6]])
    const capped = point('rf1', { end: undefined, stopped: rc14CapStop(rc14Cap(), 3600), simulated_s: 3600, trace, keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakCapReason }] })
    const fields = transientReceiptFields('RC-14', [capped, point('RC-50')])
    const r = caseReceiptSchema.passthrough().parse({ case: 'RC-14', pin: 'c'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: fields.fidelity, consumedPages: [], commands: [], keys: fields.keys, perf: fields.perf, ...fields.fields }) as Record<string, unknown>
    const points = (r.rc14 as { points: Array<{ pointId: string; trace?: unknown }> }).points
    expect(points[0]).toMatchObject({ pointId: 'rf1', trace: { tag: 'OP01.CG.13PT0011', from_s: 35.1, scans: 3, sampling: 'every safety-node scan', samples: [[35.1, 6.72e6], [35.2, 6.7201e6], [35.3, 6.7202e6]] } })
    expect(points[1]!.trace).toBeUndefined()
    expect(fields.keys.find(k => k.key === 'rc14LinePeakPressureError_Pa')).toMatchObject({ status: 'absent', reason: `rf1: ${rc14PeakCapReason}` })
  })
  test('D2-68 --trace-out: a header at creation, each point\'s samples appended as streamed', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rc14-trace-')), 'trace.csv'), sink = traceSidecar(path)
    expect(readFileSync(path, 'utf8')).toBe('pointId,t_s,p_Pa\n')
    sink('RC-50')([[35.1, 6.72e6], [35.2, 6.7201e6]])
    sink('RC-50')([[60, 6.7e6]])
    expect(readFileSync(path, 'utf8')).toBe('pointId,t_s,p_Pa\nRC-50,35.1,6720000\nRC-50,35.2,6720100\nRC-50,60,6700000\n')
  })
  test('perf.simulated_s is the time reached at a stop mid-window (162.2 s, not the window start 120 s)', () => {
    let t = 0
    const observers: Array<{ accepted?: (t: number) => void; scan?: (t: number) => void }> = []
    const field = {
      time_s: () => t,
      advance: (to: number) => {
        if (to > 162.2) { observers.forEach(o => { o.accepted?.(162.2); o.scan?.(162.2) }); return unsupported('case-RC-53 (CR-43, the MP gas link)', 'a gas draw') }
        t = to; return { steps: 1, restarts: 0, scans: 1, diagnostics } as never
      },
      sampleLoggedStates: () => {}, subscribe: () => () => {}, watch: (o: never) => { observers.push(o); return () => {} },
    } as unknown as Parameters<typeof transientRun>[0]
    const run = transientRun(field, now => (now >= 349 ? undefined : { to_s: Math.min(349, (Math.floor(now / 60) + 1) * 60), window: true }))
    expect([t, run.simulated_s, run.stopped?.t_s]).toEqual([120, 162.2, 162.2])
    const rc53 = { ...point('rf1', { end: undefined, simulated_s: run.simulated_s, stopped: run.stopped, keys: [{ key: 'rc53ReceivingPressureExceedanceError_Pa', status: 'absent', reason: rc53MpAbsentReason }] }), pointId: 'rf1' } as unknown as TransientPointRun
    expect(transientReceiptFields('RC-53', [rc53]).perf.simulated_s).toBe(162.2)
  })
})
