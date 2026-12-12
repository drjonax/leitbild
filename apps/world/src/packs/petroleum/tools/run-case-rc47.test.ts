// Boundary test of the RC-47 case entry (tools/run-case-rc47.ts) with a test double for kernel/case/rc47.ts: the
// connected RF-1 compiles through the codec, each point runs once, and the receipt fields parse with the case receipt
// schema (keys over the points, perf with Newton iterations and Jacobian refreshes, γ states, the HY-4 record).
import { describe, expect, test } from 'bun:test'
import { caseReceiptSchema } from '../gates/receipt.ts'
import { phasePropertiesTableS2Meta } from '../blocks/phase-properties-table-s2.ts'
import { rc47Outcome } from './run-case.ts'
import { rc47ScenarioPath, rc47Tables, type Rc47PointInput, type Rc47PointRun } from './run-case-rc47.ts'

const keys = ['rc47FieldMassClosureError_fraction', 'rc47SegmentMassClosureError_fraction']
const diagnostics = { bdf1Steps: 600, bdf2Steps: 600, newtonIterations: 2400, maxNewtonIterationsPerStep: 3, worstContraction: 0.1, maxScaledResidual: 1e-10, residualEvaluations: 9000, jacobianBuilds: 2, jacobianReuses: 1198, refreshes: { newtonFailed: 1, rateDegraded: 0, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, endStops: [], chattering: 0, dampedIterates: 0, phaseAppearance: [], minimumGasFraction: 0.2 }
/** Test double for kernel/case/rc47.ts `runRc47Point` (rc47.ts is NUM's, in parallel). */
const double = (inputs: Rc47PointInput[]) => (input: Rc47PointInput): Rc47PointRun => {
  inputs.push(input)
  const error = input.pointId === 'rf1' ? 1e-8 : 2e-8
  return {
    pointId: input.pointId,
    keys: keys.map(key => ({ key, status: 'measured', value: error, elements: [{ element: 'field', fieldLifePoint: input.pointId, error }], label: 'lead criterion (W2-01)', boundaryLimited: true })),
    steadiness: { label: 'lead criterion (W2-01)', method: 'steady-solve', newtonTolerance: 1.6e-9, maxScaledResidual: 1e-10, iterations: 4, steady: true, preRun: { duration_s: 60, maxRelativeChange: 1e-5 } },
    start: { maxScaled: 1e-10, iterations: 4, worst: [{ owner: 'OP01.S.20VA005.U', scaled: 1e-10 }], hotReferenceCheck: [] },
    run: { simulated_s: 60, report: { steps: 1200, restarts: 0, scans: 600, diagnostics } },
    tableSha256: phasePropertiesTableS2Meta.tableSha256,
    boundary: ['OP01.S.20VA002', 'OP01.S.27VG001'],
    startIntegration: [{ linkId: 'OP01.S.20HV5001-link', branch: 'hy4-hem-subcritical', minimum: 0.73, maximum: 0.80003, crossedSwitch: true }],
    presenceMismatches: [{ volumeId: 'OP01.S.23VG001', pressure_Pa: 2e5, temperature_K: 333, phases: [{ phase: 'aqueous', split: 'absent', table: 'present', beta: 2e-12 }], evaluations: 3 }],
    gammaStates: [{ site: 'OP01.CG.choke-1', volumeId: 'OP01.CG.manifold', pressure_Pa: 7e6, temperature_K: 330, moleFraction_mol_per_mol: new Float64Array(22).fill(1 / 22), derived: 1.3 }],
    gasMassFraction: [{ linkId: 'manifold-to-cell-1', minimum: 0.7, maximum: 0.75, crossings: [] }],
    openings: { valveTag: 'OP01.S.20PV5001', records: [{ state: 'start', opening_fraction: 0.5 }, { state: 'run-max', opening_fraction: 0.95 }] },
    directionOnly: { valveTag: 'OP01.S.20NRV5001', setting: { reopen_Pa: 1000, label: 'xbuild:literal (D2-14 hysteresis)' }, reverseFlowBlocked: false, switches: 0 },
  }
}

describe('RC-47 case entry', () => {
  test('two points through the codec and the double: the receipt fields parse, keys and perf summed', async () => {
    const inputs: Rc47PointInput[] = []
    const scenario = await Bun.file(rc47ScenarioPath).json()
    const outcome = await rc47Outcome(scenario, ['rf1', 'RC-48'], double(inputs))
    expect(inputs.map(i => [i.pointId, i.platforms.length, i.connections.map(c => c.connectionKind).sort()])).toEqual(['rf1', 'RC-48'].map(p => [p, 2, ['chemical-umbilical', 'multiphase-pipeline', 'power-and-fibre-cable', 'water-injection-line']]))
    const parsed = caseReceiptSchema.parse({ case: 'RC-47', pin: 'c'.repeat(40), leitbild: { commit: 'abcdef1' }, consumedPages: [], commands: [], keys: outcome.keys, fidelity: outcome.receipt!.fidelity, perf: outcome.receipt!.perf, ...outcome.receipt!.fields })
    expect(parsed.keys.map(k => (k.status === 'measured' ? [k.value, k.elements.length, k.label, k.boundaryLimited] : k.status))).toEqual(keys.map(() => [2e-8, 2, 'lead criterion (W2-01)', true]))
    expect(parsed.perf).toMatchObject({ simulated_s: 120, scans: 1200, restarts: 0, newtonIterations: 4800, jacobianRefreshes: 2 })
    expect(parsed.boundary!.nodes.map(n => n.volumeId)).toEqual(['OP01.S.20VA002', 'OP01.S.27VG001'])
    expect([parsed.steadiness, parsed.points!.map(p => p.pointId)]).toEqual([undefined, ['rf1', 'RC-48']])
    expect([parsed.gammaStates!.components.length, parsed.gammaStates!.states.map(s => [s.pointId, s.moleFraction_mol_per_mol.length])]).toEqual([22, [['rf1', 22], ['RC-48', 22]]])
    expect(parsed.gasFractionSwitch!.threshold).toBe(0.8)
    expect(parsed.openings![0]!.records.map(r => r.flagged)).toEqual([false, true, false, true])
  })

  test('a field on another table is refused; the artefacts read are named with their sha256', () => {
    expect(() => rc47Tables(['0'.repeat(64)])).toThrow('not the pin')
    expect(rc47Tables([phasePropertiesTableS2Meta.tableSha256]).map(t => t.page)).toEqual(['model/phase-properties.md', 'calc/phase-properties-table-s2/table.json', 'calc/cdr-slip-closure-s2/inputs.json', 'calc/phase-properties-table-s1/node_guard.py'])
  })
})
