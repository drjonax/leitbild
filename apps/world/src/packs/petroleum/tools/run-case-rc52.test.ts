// Boundary test of the RC-52 case entry (tools/run-case-rc52.ts, run-case.ts `rc52Outcome`) with a test double for
// kernel/case/rc52.ts: `--end` admits RC-48 and RC-49 only; the receipt fields of a run parse with the case receipt
// schema (keys with their labels, perf summed over the advances with the run's CPU per simulated second, the window
// record per end, the F0 boundary at 20VA002); a validity event leaves both keys absent with the D2-34 wording at RC-49.
import { describe, expect, test } from 'bun:test'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import type { Rc52EndRun } from '../kernel/case/rc52.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { rc52Outcome } from './run-case.ts'
import { rc47ScenarioPath } from './run-case-rc47.ts'
import { rc52EndOf } from './run-case-rc52.ts'

const diagnostics = { bdf1Steps: 600, bdf2Steps: 600, newtonIterations: 100, maxNewtonIterationsPerStep: 3, worstContraction: 0.1, maxScaledResidual: 1e-10, residualEvaluations: 9000, jacobianBuilds: 2, jacobianReuses: 1198, refreshes: { newtonFailed: 1, rateDegraded: 1, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, dampedIterates: 0, phaseAppearance: [{ volumeId: 'C1', count: 1 }], minimumGasFraction: 0.2 }
const loops = [{ loopTag: '20LIC2001', inBand: true }]
const steadiness = { label: 'lead criterion (W2-01)' as const, method: 'window' as const, window_s: 60, relativeChangeLimit: 1e-6, maxRelativeChange: 5e-7, loops, steady: true }
const labels = { label: 'lead criterion (W2-01)' as const, boundaryLimited: true as const, labels: ['MP p held (W2-23)', 'held-drop (W-17)', 'reference-referenced (W-17, W2-26)'] }
const run = (end: 'RC-48' | 'RC-49'): Rc52EndRun => ({
  end, steadiness, windows: [{ end_s: 60, maxRelativeChange: 1e-4, fieldMaxRelativeChange: 1e-3, loops }, { end_s: 120, maxRelativeChange: 5e-7, fieldMaxRelativeChange: 1e-5, loops }],
  keys: [{ key: 'rc52LevelDeviationError_m', status: 'measured', value: 1e-4, elements: [{ element: '20LIC2001', fieldLifePoint: end, error: 1e-4 }], ...labels },
    { key: 'rc52AlarmLimitExcursionError_count', status: 'measured', value: 0, elements: [{ fieldLifePoint: end, error: 0 }], ...labels }],
  start: { maxScaled: 1e-10, iterations: 5, worst: [], hotReferenceCheck: [] }, alarms: [], loggedStates: [{ volumeId: 'OP01.S.20VA001', familyId: 'rf1-produced-water', pressure_Pa: 4e6, temperature_K: 353, moleFraction_mol_per_mol: new Array(22).fill(1 / 22), split: [{ phase: 'aqueous', beta: 0.99 }, { phase: 'gas', beta: 1e-9, removed: true }], evaluations: 3 }], simulated_s: 120, tableSha256: phasePropertiesTableS2Meta.tableSha256,
  reports: [{ steps: 1200, restarts: 600, scans: 600, diagnostics }, { steps: 1200, restarts: 600, scans: 600, diagnostics: { ...diagnostics, minimumGasFraction: 0.1 } }],
  phases: [{ phase: 'start', simulated_s: 1, cpu_s: 60 }, { phase: 'run', simulated_s: 120, cpu_s: 6 }], log: { mp: { pressure_Pa: 1.47e6 } },
})
const scenario = async () => Bun.file(rc47ScenarioPath).json()

describe('RC-52 case entry', () => {
  test('--end admits RC-48 and RC-49 only', () => {
    expect(rc52EndOf('RC-49')).toBe('RC-49')
    for (const end of [undefined, 'rf1', 'RC-50']) expect(() => rc52EndOf(end)).toThrow('unsupported')
  })
  test('one end: the receipt fields parse; perf summed over the advances; CPU per simulated second from the run', async () => {
    const outcome = await rc52Outcome(await scenario(), 'RC-48', (_, end) => run(end))
    const receipt = caseReceiptSchema.parse({ case: 'RC-52', pin: '0'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: outcome.receipt!.fidelity, consumedPages: [], commands: [], keys: outcome.keys, perf: outcome.receipt!.perf, ...outcome.receipt!.fields })
    expect(receipt.perf).toMatchObject({ simulated_s: 120, scans: 1200, restarts: 1200, newtonIterations: 200, jacobianRefreshes: 4, integratorBudget_cpu_s_per_s: 0.05 })
    expect(receipt.points as unknown).toEqual([{ pointId: 'RC-48', steadiness, start: run('RC-48').start }])
    expect(receipt.boundary!.nodes.map(n => n.volumeId)).toEqual(['OP01.S.20VA002'])
    expect(receipt.loggedStates!.states.map(s => [s.pointId, s.familyId, s.split.length, s.evaluations])).toEqual([['RC-48', 'rf1-produced-water', 2, 3]])
    expect(receipt.keys.map(k => (k.status === 'measured' ? k.labels : k.reason)) as unknown).toEqual([labels.labels, labels.labels])
    expect((outcome.diagnostics as { integrator: { minimumGasFraction: number; phaseAppearance: unknown } }).integrator).toMatchObject({ minimumGasFraction: 0.1, phaseAppearance: [{ volumeId: 'C1', count: 2 }] })
  })
  test('a validity event at RC-49 (E-6 at 20VA002): both keys absent with D2-34\'s wording, the stop recorded', async () => {
    const outcome = await rc52Outcome(await scenario(), 'RC-49', () => { throw new ValidityEvent('layer-lost', 'no aqueous phase (E-6)', 'OP01.S.20VA002') })
    const receipt = caseReceiptSchema.parse({ case: 'RC-52', pin: '0'.repeat(40), leitbild: { commit: 'abcdef1' }, fidelity: 'F2', consumedPages: [], commands: [], keys: outcome.keys, perf: outcome.receipt!.perf, ...outcome.receipt!.fields })
    expect(receipt.keys.map(k => k.status)).toEqual(['absent', 'absent'])
    expect(receipt.stoppedPoints![0]!.reason.startsWith('E-6 layer-lost at 20VA002')).toBe(true)
  })
})
