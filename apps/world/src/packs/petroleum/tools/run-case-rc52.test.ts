// Boundary test of the RC-52 case entry (tools/run-case-rc52.ts, run-case.ts `rc52Outcome`) with a test double for
// kernel/case/rc52.ts: `--end` admits a list of RC-48 and RC-49; both ends join in one receipt that parses (SR-04): the
// level key per end, the alarm key one case-wide element summed over both ends (SR-03), perf summed, the window record
// per end, both F0 boundary nodes (SR-10), the logged-state scope (D2-48); one end leaves the alarm key absent; an MP
// level off set point at a steady window is measured and goes red at the gate (D2-47); a validity stop after the step
// gets RC-52's own wording with its records kept (SR-06).
import { describe, expect, test } from 'bun:test'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import type { Rc52EndRun } from '../kernel/case/rc52.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { rc52Outcome } from './run-case.ts'
import { rc47ScenarioPath } from './run-case-rc47.ts'
import { rc52EndsOf } from './run-case-rc52.ts'
import { op01RcReferenceOutputsS2 } from '../blocks/op01-rc-reference-outputs-s2.ts'
import { op01S2Gates } from '../blocks/op01-s2-gates.ts'
import { referenceLookup } from '../gates/references.ts'
import { judgeCase, type Fence } from '../gates/rules.ts'
import { applyS2Rules } from '../gates/s2-rules.ts'

const diagnostics = { bdf1Steps: 600, bdf2Steps: 600, newtonIterations: 100, maxNewtonIterationsPerStep: 3, worstContraction: 0.1, maxScaledResidual: 1e-10, residualEvaluations: 9000, jacobianBuilds: 2, jacobianReuses: 1198, refreshes: { newtonFailed: 1, rateDegraded: 1, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, dampedIterates: 0, predictorFallbacks: 0, phaseAppearance: [{ volumeId: 'C1', count: 1 }], minimumGasFraction: 0.2 }
const loops = [{ loopTag: 'OP01.S.20LIC5001', inBand: true }]
const steadiness = { label: 'lead criterion (W2-01)' as const, method: 'window' as const, scope: '20VA002', window_s: 60, start_s: 60, end_s: 120, cap_s: 3600, relativeChangeLimit: 1e-6, maxRelativeChange: 5e-7, loops: loops.map(l => ({ ...l, band: 0.0046, source: 'x' })), steady: true }
const labels = { label: 'lead criterion (W2-01)' as const, boundaryLimited: true as const, labels: ['MP p held (W2-23)', 'held-drop (W-17)', 'reference-referenced (W-17, W2-26)'] }
const run = (end: 'RC-48' | 'RC-49', level = 1e-4, alarms = 1): Rc52EndRun => ({
  end, steadiness, windows: [{ start_s: 0, end_s: 60, maxRelativeChange: 1e-4, fieldMaxRelativeChange: 1e-3, fieldArgMax: 'C1', loops }, { start_s: 60, end_s: 120, maxRelativeChange: 5e-7, fieldMaxRelativeChange: 1e-5, fieldArgMax: 'C1', loops }],
  keys: [{ key: 'rc52LevelDeviationError_m', status: 'measured', value: level, elements: ['20LIC2001', '20LIC2002'].map(element => ({ element, fieldLifePoint: end, error: level })), ...labels },
    { key: 'rc52AlarmLimitExcursionError_count', status: 'measured', value: alarms, elements: [{ fieldLifePoint: end, error: alarms }], ...labels }],
  start: { maxScaled: 1e-10, iterations: 5, worst: [], hotReferenceCheck: [] }, alarms: [], loggedStates: [{ volumeId: 'OP01.S.20VA001', familyId: 'rf1-produced-water', pressure_Pa: 4e6, temperature_K: 353, moleFraction_mol_per_mol: new Array(22).fill(1 / 22), split: [{ phase: 'aqueous', beta: 0.99 }, { phase: 'gas', beta: 1e-9, removed: true }], evaluations: 3, sampledAt_s: 60, logged: ['window-sample'] }], simulated_s: 120, tableSha256: phasePropertiesTableS2Meta.tableSha256,
  reports: [{ steps: 1200, restarts: 600, scans: 600, diagnostics }, { steps: 1200, restarts: 600, scans: 600, diagnostics: { ...diagnostics, minimumGasFraction: 0.1 } }],
  phases: [{ phase: 'start', simulated_s: 1, cpu_s: 60 }, { phase: 'run', simulated_s: 120, cpu_s: 6 }], log: { mp: { pressure_Pa: 1.47e6 } },
})
const scenario = async () => Bun.file(rc47ScenarioPath).json()
const parse = (outcome: Awaited<ReturnType<typeof rc52Outcome>>) => caseReceiptSchema.parse({ case: 'RC-52', pin: op01S2Gates.meta.pin, leitbild: { commit: 'abcdef1' }, fidelity: outcome.receipt!.fidelity, consumedPages: [], commands: [], keys: outcome.keys, perf: outcome.receipt!.perf, ...outcome.receipt!.fields })

describe('RC-52 case entry', () => {
  test('--end admits a list of RC-48 and RC-49 only', () => {
    expect(rc52EndsOf('RC-48,RC-49')).toEqual(['RC-48', 'RC-49'])
    for (const end of [undefined, 'rf1', 'RC-50', 'RC-48,RC-48']) expect(() => rc52EndsOf(end)).toThrow('unsupported')
  })
  test('both ends in one receipt: level elements per end, one case-wide alarm element summed, perf summed, both boundary nodes', async () => {
    const outcome = await rc52Outcome(await scenario(), ['RC-48', 'RC-49'], (_, end) => run(end, end === 'RC-48' ? 1e-4 : 2e-4, end === 'RC-48' ? 1 : 2))
    const receipt = parse(outcome)
    expect(receipt.keys.map(k => (k.status === 'measured' ? [k.value, k.elements.map(e => `${e.element ?? '(case)'}@${e.fieldLifePoint ?? '-'}`)] : k.reason)) as unknown).toEqual([
      [2e-4, ['20LIC2001@RC-48', '20LIC2002@RC-48', '20LIC2001@RC-49', '20LIC2002@RC-49']], [3, ['(case)@-']]])
    expect(receipt.perf).toMatchObject({ simulated_s: 240, scans: 2400, newtonIterations: 400, integratorBudget_cpu_s_per_s: 0.05 })
    expect(receipt.points!.map(p => p.pointId)).toEqual(['RC-48', 'RC-49'])
    expect(receipt.steadiness).toBeUndefined()
    expect(receipt.boundary!.nodes.map(n => n.volumeId)).toEqual(['OP01.S.20VA002', 'OP01.S.27VG001'])
    expect([receipt.loggedStates!.scope!.label, receipt.loggedStates!.states.map(s => [s.pointId, s.sampledAt_s])]).toEqual(['logged-state scope (Q-LOGSCOPE)', [['RC-48', 60], ['RC-49', 60]]])
  })
  test('one end: the level key at RC-48, the case-wide alarm key absent (RC-49 not run)', async () => {
    const receipt = parse(await rc52Outcome(await scenario(), ['RC-48'], (_, end) => run(end)))
    expect(receipt.keys.map(k => k.status)).toEqual(['measured', 'absent'])
    expect((receipt.keys[1] as { reason: string }).reason).toBe('case-wide over both rate steps: RC-49 not run (per end: RC-48 1)')
  })
  test('D2-47: MP levels settled 0.6 mm off set point in a steady window are measured, red at the gate (tolerance 0.448 mm)', async () => {
    const receipt = parse(await rc52Outcome(await scenario(), ['RC-48', 'RC-49'], (_, end) => run(end, 6e-4, 0)))
    const fence: Fence = { contract: k => k in op01S2Gates.meta.keys, has: k => op01S2Gates.has(k as never), value: k => op01S2Gates.require(k as never, 'test') }
    const references = referenceLookup(op01RcReferenceOutputsS2, 'RC-52', op01S2Gates.meta.fence)
    const judged = judgeCase(fence, references, 'RC-52', ['rc52LevelDeviationError_m', 'rc52AlarmLimitExcursionError_count'], receipt, { pin: op01S2Gates.meta.pin, commit: 'abcdef1', pageSha256: () => '' })
    const keys = applyS2Rules(judged, receipt, references, { classA: 0.01 }).keys
    expect(keys.map(k => [k.key, k.status])).toEqual([['rc52LevelDeviationError_m', 'red'], ['rc52AlarmLimitExcursionError_count', 'green-ref']])
  })
  test('SR-06: E-6 at 20VA002 after the step to RC-49: RC-52\'s wording with t, the end\'s records kept', async () => {
    const stopped = (end: 'RC-48' | 'RC-49'): Rc52EndRun => end === 'RC-48' ? run(end) : { ...run(end), windows: run(end).windows.slice(0, 1), keys: [], stopped: { event: new ValidityEvent('layer-lost', 'no aqueous phase (E-6)', 'OP01.S.20VA002'), t_s: 75.3 } }
    const receipt = parse(await rc52Outcome(await scenario(), ['RC-48', 'RC-49'], (_, end) => stopped(end)))
    expect(receipt.keys.map(k => k.status)).toEqual(['absent', 'absent'])
    expect((receipt.keys[0] as { reason: string }).reason).toContain('RC-49: E-6 layer-lost at 20VA002 at t = 75.3 s after the step to RC-49 (W2-31; CR-46)')
    expect(receipt.stoppedPoints).toMatchObject([{ pointId: 'RC-49', reasonId: 'layer-lost', t_s: 75.3 }])
    expect(receipt.points!.map(p => p.pointId)).toEqual(['RC-48', 'RC-49'])
    expect(receipt.loggedStates!.states.map(s => s.pointId)).toEqual(['RC-48', 'RC-49'])
  })
  test('a validity event at the start (nothing ran): both keys absent, not RC-47\'s D2-34 wording', async () => {
    const receipt = parse(await rc52Outcome(await scenario(), ['RC-49'], () => { throw new ValidityEvent('layer-lost', 'no aqueous phase (E-6)', 'OP01.S.20VA002') }))
    expect(receipt.keys.map(k => k.status)).toEqual(['absent', 'absent'])
    expect(receipt.stoppedPoints![0]!.reason).not.toContain('hot reference')
    expect(receipt.stoppedPoints![0]!.t_s).toBeUndefined()
  })
})
