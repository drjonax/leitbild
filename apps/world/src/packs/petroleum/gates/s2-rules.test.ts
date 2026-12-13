// Boundary test of the S2 gate rules (gates/s2-rules.ts) on fixture receipts: the lead-criterion cap (D2-07), the
// boundary-limited label (D2-08), D2-17's not-evidence label, the γ comparison (D2-13, D2-16), the HY-4 crossing
// (D2-15), steadiness, the reference places under a gate tolerance, and the two slice counts.
import { describe, expect, test } from 'bun:test'
import type { RegisterRow } from '../scenario/field-rules/register.ts'
import { caseReceiptSchema, type CaseReceipt, type GammaComparisons } from './receipt.ts'
import type { ReferenceLookup } from './references.ts'
import { judgeCase, type CaseResult, type Fence, type KeyStatus } from './rules.ts'
import { applyS2Rules, assemblyRefusalUntested, junitOutcomes, performanceBudget, propertyPhasePresenceMismatch, templateRangeEndCasesNotPassed } from './s2-rules.ts'

const key = 'rc47FieldMassClosureError_fraction'
const values: Record<string, unknown> = { rc47FieldMassClosureTolerance_fraction: 1e-6, rc48CheckTolerance_count: 0 }
const fence: Fence = { contract: () => true, has: k => k in values, value: k => values[k] }
const points = ['rf1', 'RC-48']
const references: ReferenceLookup = k => (k === key ? points.map(p => ({ element: 'field', fieldLifePoint: p, tolerance: 1e-6 })) : undefined)
const pin = 'c'.repeat(40)
const run = { pin, commit: 'abcdef1', pageSha256: () => 'a'.repeat(64) }
const steady = { label: 'lead criterion (W2-01)', method: 'steady-solve', newtonTolerance: 1.6e-9, maxScaledResidual: 1e-10, iterations: 3, steady: true } as const
const linked = 'e'.repeat(64)
const gammaItem = { site: 'OP01.CG.20XV0001', pointId: 'rf1', volumeId: 'OP01.CG.manifold', pressure_Pa: 7e6, temperature_K: 330, derived: 1.3, reference: 1.305, relativeError: 0.004, pass: true }
const gamma = (over: Partial<typeof gammaItem> = {}): GammaComparisons => ({
  label: 'derived γ (W2-05)', reference: { tool: 'NeqSim', version: '3.30.1', output: 'gamma-check.json' }, tolerance: { rel: 0.01, source: 'class A (D2-16)' },
  upperBound: { value: 4, source: 'node_guard.py' }, items: [{ ...gammaItem, ...over }], provenance: { receipt: { path: 'receipt.json', sha256: linked } },
})
const receipt = (over: Record<string, unknown> = {}, keyOver: Record<string, unknown> = {}): CaseReceipt => caseReceiptSchema.parse({
  case: 'RC-47', pin, leitbild: { commit: 'abcdef1' }, fidelity: 'F2', consumedPages: [], commands: [],
  keys: [{ key, status: 'measured', value: 1e-7, elements: points.map(p => ({ element: 'field', fieldLifePoint: p, error: 1e-7 })), label: 'lead criterion (W2-01)', boundaryLimited: true, ...keyOver }],
  perf: { simulated_s: 60, wall_s: 1, cpu_s: 1, scans: 600, restarts: 0, newtonIterations: 1200, jacobianRefreshes: 2 },
  boundary: { fidelity: 'F0', nodes: [{ volumeId: 'OP01.S.20VA002', reason: 'flow across the F0 boundary at 20VA002' }] },
  points: points.map(pointId => ({ pointId, steadiness: steady, start: { maxScaled: 1e-10, iterations: 3, worst: [], hotReferenceCheck: [] } })),
  ...over,
})
const s2 = (r: CaseReceipt, g?: GammaComparisons, problem?: string) => applyS2Rules(judgeCase(fence, references, 'RC-47', [key], r, run), r, references, { classA: 0.01, comparisons: g, problem, receiptSha256: g === undefined ? undefined : linked })
const gammaStates = { label: 'derived γ (W2-05)', components: ['methane'], upperBound: { value: 4, source: 'x' }, output: 'gamma-check.json', states: [{ site: 's', pointId: 'rf1', volumeId: 'v', pressure_Pa: 1e6, temperature_K: 300, moleFraction_mol_per_mol: [1], derived: 1.3 }] }

describe('applyS2Rules', () => {
  test.each([
    ['lead criterion caps green at green-ref; boundary-limited is a label', receipt(), undefined, undefined, 'green-ref', 'capped at green-ref'],
    ['a γ miss refuses the key with its reason', receipt(), gamma({ relativeError: 0.02, pass: false }), undefined, 'reported', 'derived γ misses NeqSim'],
    ['a γ item passed but above the tolerance is refused too', receipt(), gamma({ relativeError: 0.011 }), undefined, 'reported', '0.011 > 0.01'],
    ['a γ miss that names other keys leaves this one', receipt(), { ...gamma({ pass: false, relativeError: 0.5 }), items: [{ ...gammaItem, pass: false, relativeError: 0.5, affects: ['rc47SegmentMassClosureError_fraction'] }] }, undefined, 'green-ref', undefined],
    ['γ states without the check output refuse', receipt({ gammaStates }), undefined, 'gamma-check.json absent', 'reported', 'not compared with NeqSim'],
    ['a HY-4 crossing flags, not accepted', receipt({ gasFractionSwitch: { threshold: 0.8, source: 'choke.ts', links: [{ linkId: 'manifold-cell1', pointId: 'rf1', minimum: 0.78, maximum: 0.81, crossings: [{ step: 12, t_s: 0.6 }] }] } }), undefined, undefined, 'reported', 'flagged, not accepted (D2-15)'],
    ['a point not steady refuses', receipt({ points: [{ pointId: 'rf1', steadiness: { ...steady, steady: false }, start: { maxScaled: 1, iterations: 50, worst: [], hotReferenceCheck: [] } }] }), undefined, undefined, 'reported', 'not steady at rf1'],
    ['D2-17: MP p held is not evidence', receipt({}, { labels: ['MP p held (W2-23)'] }), undefined, undefined, 'reported', 'not counted as evidence'],
    ['SE-R01: a closure key with its interim labels but no MP p held reaches green-ref', receipt({}, { labels: ['derived γ (W2-05)', 'held-drop (W-17)', 'direction-only (W2-16)'] }), undefined, undefined, 'green-ref', 'capped at green-ref'],
    ['SE-R03: a check file at a tolerance other than class A refuses', receipt(), { ...gamma(), tolerance: { rel: 0.5, source: 'file' } }, undefined, 'reported', 'not class A 0.01'],
    ['SE-R03: a γ state with no comparison refuses', receipt({ gammaStates }), gamma(), undefined, 'reported', 'not compared with NeqSim at s@rf1'],
    ['SE-R03: a check file of another receipt refuses', receipt(), { ...gamma(), provenance: { receipt: { sha256: 'f'.repeat(64) } } }, undefined, 'reported', 'checked another receipt'],
    ['a reference place not measured is absent under a gate tolerance', receipt({}, { elements: [{ element: 'field', fieldLifePoint: 'rf1', error: 0 }] }), undefined, undefined, 'absent', 'field@RC-48'],
    ['red stays red with a refusal', receipt({}, { value: 1.5e-6 }), gamma({ pass: false, relativeError: 0.5 }), undefined, 'red', 'derived γ misses'],
  ] as Array<[string, CaseReceipt, GammaComparisons | undefined, string | undefined, KeyStatus, string | undefined]>)('%s', (_, r, g, problem, status, reason) => {
    const k = s2(r, g, problem).keys[0]!
    expect(k.status).toBe(status)
    if (reason !== undefined) expect(k.reason).toContain(reason)
    expect(k.labels).toEqual(['boundary-limited'])
  })

  test('the worst γ error per point is reported, pass or fail; S1-shaped receipts pass through unchanged', () => {
    expect(s2(receipt(), gamma()).reasons).toEqual(['derived γ, worst relative error against NeqSim at rf1: 0.004 (OP01.CG.20XV0001; tolerance 0.01)'])
    const plain = receipt({ boundary: undefined, points: undefined }, { label: undefined, boundaryLimited: undefined })
    const judged = judgeCase(fence, () => undefined, 'RC-47', [key], plain, run)
    expect(applyS2Rules(judged, plain, () => undefined, { classA: 0.01 })).toEqual({ ...judged, reasons: [] })
  })

  test('SE-R05: 20PV5001 openings above the owner figure and the direction-only result are notes, not refusals', () => {
    const r = receipt({
      openings: [{ valveTag: 'OP01.S.20PV5001', flagAbove: { fraction: 0.9, source: 'owner D2-14 ("about 90 % open")' }, records: [{ pointId: 'rf1', state: 'run-max', opening_fraction: 0.95, flagged: true }, { pointId: 'rf1', state: 'steady', opening_fraction: 0.5, flagged: false }] }],
      directionOnly: { valveTag: 'OP01.S.20NRV5001', label: 'direction-only (W2-16)', setting: { reopen_Pa: 1000, label: 'xbuild:literal (D2-14 hysteresis)' }, points: [{ pointId: 'rf1', reverseFlowBlocked: false, switches: 0 }] },
    })
    const out = s2(r)
    expect(out.reasons).toEqual(['OP01.S.20PV5001 flagged above 0.9 (owner D2-14 ("about 90 % open")) at rf1/run-max: 0.95', 'OP01.S.20NRV5001 (direction-only (W2-16)) at rf1: reverse flow blocked false, 0 switches (D2-14)'])
    expect(out.keys[0]!.status).toBe('green-ref')
  })

  test('a key absent at a stopped point (validity event, D2-34) is judged absent with its reason, γ and steadiness aside', () => {
    const reason = 'RC-49: E-6 layer-lost at 20VA002 (hot reference has no aqueous inflow at RC-49; W2-31; owner D2-34): validity: layer-lost at OP01.S.20VA002: no aqueous phase (E-6)'
    const r = caseReceiptSchema.parse({ ...receipt(), keys: [{ key, status: 'absent', reason }], stoppedPoints: [{ pointId: 'RC-49', reasonId: 'layer-lost', volumeId: 'OP01.S.20VA002', detail: 'no aqueous phase (E-6)', reason: reason.slice(7) }] })
    expect(s2(r, gamma()).keys.map(k => [k.key, k.status, k.reason])).toEqual([[key, 'absent', reason]])
  })

  test('SE-R04: a receipt from uncommitted code is stale', () => {
    const r = receipt({ leitbild: { commit: 'abcdef1', dirty: true } })
    expect(judgeCase(fence, references, 'RC-47', [key], r, run).status).toBe('stale')
  })
})

describe('slice counts', () => {
  const judged = (caseId: string, status: 'green' | 'red'): CaseResult => ({ caseId, status: 'judged', reasons: [], keys: [{ key: `${caseId}x`, status, tolerance: { source: 'gate', value: 0 } }] })
  const rc47 = s2(receipt({ points: undefined }, { label: undefined }))
  const cases = [{ caseId: 'RC-48', status: 'run-in-s2' }, { caseId: 'RC-49', status: 'run-in-s2' }, { caseId: 'RC-51', status: 'deferred' }]
  test.each([
    ['both pass at RC-48; RC-49 not run and absent in RC-47', [rc47, judged('RC-48', 'green')], 1, 'RC-49: not run'],
    ['RC-48 red counts', [rc47, judged('RC-48', 'red'), judged('RC-49', 'green')], 2, 'RC-48x red'],
    ['RC-47 not run counts every case', [judged('RC-48', 'green'), judged('RC-49', 'green')], 2, 'RC-47 not run'],
  ] as const)('templateRangeEndCasesNotPassed_count: %s', (_, results, count, reason) => {
    const verdict = templateRangeEndCasesNotPassed(0, cases, results, receipt())
    expect([verdict.measured, verdict.status]).toEqual([count, 'red'])
    expect(verdict.reason).toContain(reason)
  })

  const register: RegisterRow[] = [
    { code: 'a', rule: 'AR-01', limitStated: true, inside: ['A-in'], outside: ['A-out'] },
    { code: 'b', rule: 'AR-02', limitStated: true, inside: ['B-in'], outside: ['B-out', 'B-out-2'] },
    { code: 'c', rule: 'AR-06', limitStated: false, inside: [], outside: [] },
    { code: 'w', rule: 'AR-11', limitStated: 'warning', inside: ['W-in'], outside: [] },
  ]
  const xml = `<testsuites><testsuite name="s"><testcase name="A-in" classname="s" /><testcase name="A-out" classname="s"></testcase>
    <testcase name="B-in" classname="s"><failure message="x" /></testcase><testcase name="B-out" classname="s" /><testcase name="B-out-2" classname="s"><skipped /></testcase></testsuite></testsuites>`
  test('assemblyRefusalUntested_count: stated rows only; a failed, skipped or missing test id counts', () => {
    expect([...junitOutcomes(xml)]).toEqual([['A-in', true], ['A-out', true], ['B-in', false], ['B-out', true], ['B-out-2', false]])
    const verdict = assemblyRefusalUntested(0, register, junitOutcomes(xml))
    expect([verdict.measured, verdict.status, verdict.reason]).toEqual([1, 'red', '1 > 0: b: B-in, B-out-2'])
    expect(assemblyRefusalUntested(0, register.slice(0, 1), new Map()).reason).toContain('a: A-in, A-out')
    expect(assemblyRefusalUntested(0, register.slice(0, 1), junitOutcomes(xml)).status).toBe('green')
  })
})

describe('propertyPhasePresenceMismatch_count (D2-30): counted per state from the RC-47 receipt', () => {
  const aq = { phase: 'aqueous', split: 'absent', table: 'present', beta: 2e-12 }, oil = { phase: 'oil', split: 'present', table: 'absent', beta: 0.01 }
  const m = (over: Record<string, unknown> = {}) => ({ pointId: 'rf1', volumeId: 'OP01.S.23VG001', pressure_Pa: 2e5, temperature_K: 333.3, phases: [aq], ...over })
  test.each([
    ['no mismatch: green at 0', [], 'green', 0],
    ['two phases at one state count once', [m({ phases: [aq, oil] })], 'red', 1],
    ['two volumes count twice', [m(), m({ volumeId: 'OP01.S.23VG002' })], 'red', 2],
    ['one volume and phase at two distinct states counts twice', [m(), m({ temperature_K: 333.4 })], 'red', 2],
  ] as const)('%s', (_, log, status, count) => {
    const verdict = propertyPhasePresenceMismatch(0, receipt({ presenceMismatches: log }))
    expect([verdict.status, verdict.measured]).toEqual([status, count])
  })
  test('no RC-47 receipt, or one without the log: absent', () => {
    expect(propertyPhasePresenceMismatch(0, undefined).status).toBe('absent')
    expect(propertyPhasePresenceMismatch(0, receipt()).status).toBe('absent')
  })
})

describe('performanceBudget (op01-s2-gates, CDR Performance budget)', () => {
  const limits = (k: string) => ({ integratorBudget_cpu_s_per_s: 0.8 } as Record<string, unknown>)[k]
  const withRun = (cpu: ReadonlyArray<number>) => receipt({ perf: { simulated_s: 60 * cpu.length, wall_s: 1, cpu_s: 1, scans: 600, restarts: 600, phases: cpu.map((c, k) => ({ pointId: `p${k}`, phase: 'run', simulated_s: 60, cpu_s: c })),
    integratorBudget_cpu_s_per_s: cpu.reduce((a, b) => a + b, 0) / (60 * cpu.length) } })
  test.each([
    ['inside the budget is green', [30, 42], 'green'],
    ['at the budget is green', [48], 'green'],
    ['above the budget is red (case-RC-47: 1.264)', [72.24, 81.98, 73.32], 'red'],
    ['above twice the budget is halted', [100], 'halted'],
  ] as const)('%s', (_, cpu, status) => {
    const [integrator] = performanceBudget(limits, withRun(cpu))
    expect(integrator).toMatchObject({ key: 'integratorBudget_cpu_s_per_s', status, tolerance: { source: 'gate', value: 0.8 } })
    expect(integrator!.measured).toBeCloseTo(cpu.reduce((a, b) => a + b, 0) / (60 * cpu.length), 12)
    expect(integrator!.reason).toContain('per point p0')
  })
  test('no receipt or no run phase: absent with the reason, never unjudged; realtimeFactor and paceFloor absent with their condition', () => {
    const verdicts = performanceBudget(limits, undefined)
    expect(verdicts.map(v => [v.key, v.status])).toEqual([['integratorBudget_cpu_s_per_s', 'absent'], ['realtimeFactor_sim_s_per_wall_s', 'absent'], ['paceFloor_sim_s_per_wall_s', 'absent']])
    expect(verdicts.every(v => (v.reason ?? '').length > 0)).toBe(true)
    expect(performanceBudget(limits, receipt())[0]).toMatchObject({ status: 'absent', reason: expect.stringContaining('no run phase') })
    expect(performanceBudget(() => undefined, withRun([30]))[0]).toMatchObject({ status: 'red', reason: expect.stringContaining('not a number') })
  })
})
