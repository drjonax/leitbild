// Boundary test of tools/run-case-s2-transient.ts on doubles: the end rule from the options (D2-65 default, the test
// override in pairs), the receipt fields over RC-14's points (parsed by the receipt schema: keys over points, safety
// with injections and the end, the stop, the budget from rf1's run), and RC-53's single point.
import { describe, expect, test } from 'bun:test'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import { rc14EndRule, rc14PeakNotConfirmed, type Rc14PointRun } from '../kernel/case/rc14.ts'
import { rc53MpAbsentReason } from '../kernel/case/rc53.ts'
import { endRuleOf, transientReceiptFields, type TransientPointRun } from './run-case-s2-transient.ts'

const opts = (o: Record<string, string>) => (name: string) => o[name]
const diagnostics = { bdf1Steps: 1, bdf2Steps: 1, newtonIterations: 4, maxNewtonIterationsPerStep: 2, worstContraction: 0.1, maxScaledResidual: 0, residualEvaluations: 9, jacobianBuilds: 1, jacobianReuses: 1, refreshes: { newtonFailed: 0, rateDegraded: 0, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, dampedIterates: 0, predictorFallbacks: 0, phaseAppearance: [], minimumGasFraction: 1 }
const node = { nodeId: 'OP01.CG.NODE.PSD-1' as const, scanPeriod_s: 0.1, latches: [{ tag: 'OP01.CG.LB.PSD', kind: 'LB' as const, latched: true, at_s: 1, firstOut: ['cg-line-PAHH'] }], finalElements: [{ tag: 'OP01.CG.13XV0002-P01', action: 'close' as const, element: 'on-off' as const, commanded_s: 1.1, closed_s: 31.1 }], notEvaluated: [], warnings: [], received: [] }
const point = (pointId: 'RC-50' | 'rf1', over: Partial<Rc14PointRun> = {}): Rc14PointRun => ({
  pointId, start: { maxScaled: 1e-10, iterations: 3, worst: [], hotReferenceCheck: [] }, reports: [{ steps: 2, restarts: 1, scans: 1, diagnostics }], simulated_s: 40, loggedStates: [], tableSha256: phasePropertiesTableS2Meta.tableSha256, log: {},
  phases: [{ phase: 'start', simulated_s: 0, cpu_s: 1 }, { phase: 'run', simulated_s: 40, cpu_s: pointId === 'rf1' ? 80 : 20 }], safety: { nodes: [node], valves: [] }, end: { rule: rc14EndRule(), t_s: 33 },
  keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'measured', value: 5, elements: [{ element: 'OP01.C.rf1-multiphase-pipeline', fieldLifePoint: pointId, error: 5 }] }, { key: 'rc14FinalElementError_count', status: 'measured', value: 1, elements: [{ fieldLifePoint: pointId, error: 1 }] }],
  ...over,
})
const receipt = (fields: ReturnType<typeof transientReceiptFields>) => caseReceiptSchema.parse({ case: 'RC-14', pin: 'c'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: fields.fidelity, consumedPages: [], commands: [], keys: fields.keys, perf: fields.perf, ...fields.fields })

describe('run-case-s2-transient', () => {
  test('end rule: the owner\'s n by default; --fall-scans only with its ruling', () => {
    expect(endRuleOf(opts({})).fallScans).toBe(10)
    expect(endRuleOf(opts({ 'fall-scans': '3', 'fall-scans-ruling': 'test' }))).toMatchObject({ fallScans: 3, source: 'test' })
    expect(() => endRuleOf(opts({ 'fall-scans': '3' }))).toThrow('unsupported')
  })
  test('RC-14 over two points parses: keys over points, safety with injections and end, the CR-50 stop, the budget from rf1', () => {
    const stopped = point('rf1', { end: undefined, stopped: { kind: 'unsupported', unit: 'CR-50 (Δp_reg at the departure link; solver: plan-RC-13 (link reverse flow))', message: 'Δp 0', t_s: 39 }, keys: [{ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: rc14PeakNotConfirmed }, { key: 'rc14FinalElementError_count', status: 'measured', value: 2, elements: [{ fieldLifePoint: 'rf1', error: 2 }] }] })
    const r = receipt(transientReceiptFields('RC-14', [point('RC-50'), stopped]))
    expect(r.keys.find(k => k.key === 'rc14LinePeakPressureError_Pa')).toEqual({ key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: `rf1: ${rc14PeakNotConfirmed}` })
    expect(r.keys.find(k => k.key === 'rc14FinalElementError_count')).toMatchObject({ value: 3, elements: [{ error: 3 }] })
    expect(r.perf.integratorBudget_cpu_s_per_s).toBe(2)
    expect(r.safety!.points[0]).toMatchObject({ pointId: 'RC-50', end: { fallScans: 10, t_s: 33 }, injections: [{ kind: 'received-stuck', from_s: 0 }, { kind: 'command', target: 'PSD-manual-silvia-cr', from_s: 0 }] })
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
})
