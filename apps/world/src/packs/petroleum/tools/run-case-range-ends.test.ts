// Boundary test of the RC-48 to RC-50 writer (tools/run-case-range-ends.ts): each end's scenario instantiates through
// the codec as the reference expects, and rcNNCheckError_count counts the three clauses of the key note from a junit
// fixture and an RC-47 receipt fixture (SE-R02).
import { describe, expect, test } from 'bun:test'
import { describeCase } from './case-gate.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { op01CMultiphasePipeline } from '../blocks/op01-c-multiphase-pipeline.ts'
import { op01RcReferenceOutputsS2 } from '../blocks/op01-rc-reference-outputs-s2.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import { readScenarioInputs } from '../scenario/inputs.ts'
import { instantiate, rangeEndOutcome, scenarioAtEnd } from './run-case-range-ends.ts'
import { rc47ScenarioPath } from './run-case-rc47.ts'

const scenario = await Bun.file(rc47ScenarioPath).json()
const commit = 'abcdef1'
const steady = (ok: boolean) => ({ label: 'lead criterion (W2-01)', method: 'steady-solve', newtonTolerance: 1e-9, maxScaledResidual: 1e-10, iterations: 3, steady: ok })
const dir = mkdtempSync(join(tmpdir(), 'range-ends-test-'))
const rc47 = (points: Array<[string, boolean]>, at = commit) => {
  const path = join(dir, `rc47-${points.length}-${at}.json`)
  writeFileSync(path, JSON.stringify({ case: 'RC-47', pin: 'c'.repeat(40), leitbild: { commit: at }, fidelity: 'F2', consumedPages: [], commands: [], keys: [], perf: { simulated_s: 0, wall_s: 0, cpu_s: 0, scans: 0, restarts: 0 },
    points: points.map(([pointId, ok]) => ({ pointId, steadiness: steady(ok), start: { maxScaled: 0, iterations: 0, worst: [], hotReferenceCheck: [] } })) }))
  return path
}
const junit = (failing: ReadonlyArray<string>) => {
  const ids = ['AR-03-in-producers_count-at-min', 'AR-05-in-producers-min', 'AR-11-contrast-V5-warning-RC-48', 'AR-11-in-V5-corner-producers-min-route-min', 'AR-03-out-producers_count-below-min',
    'AR-13-in-min', 'AR-11-in-V5-corner-producers-max-route-min', 'AR-13-out-min', 'AR-11-out-V5-route-below-RC-50']
  const path = join(dir, `junit-${failing.join('-') || 'none'}.xml`)
  writeFileSync(path, `<testsuites><testsuite name="s">${ids.map(id => `<testcase name="${id}">${failing.includes(id) ? '<failure message="x" />' : ''}</testcase>`).join('')}</testsuite></testsuites>`)
  return path
}
const run = (caseId: string, options: Record<string, string>) => rangeEndOutcome(caseId, { scenario: { ...scenario, runLength_s: 0 }, substeps: 1, points: [], option: name => options[name], commit })

// RC-48's compile warning follows the live joint region (owner Q-P5-1 (a): no box with `warning` contains its point).
// Since 4594eb4d (repin-3) the reference block agrees: no expected warning, test AR-11-contrast-V5-warning-RC-48.
const { perWell, verifiedRanges } = readScenarioInputs().s2
const rc48 = (op01CMultiphasePipeline.get('linePackResults') as ReadonlyArray<{ pointId: string; producers_count?: number; routeLength_m: number }>).find(p => p.pointId === 'RC-48')!
const rc48Warnings = (verifiedRanges?.jointRegion ?? []).filter(box => box.warning !== undefined && box.routeLength_m[0] <= rc48.routeLength_m && rc48.routeLength_m <= box.routeLength_m[1]
  && box.gasRate_Sm3_per_s[0] <= rc48.producers_count! * perWell.gas && rc48.producers_count! * perWell.gas <= box.gasRate_Sm3_per_s[1]).map(box => box.warning!.code)

describeCase('range-end instantiation through the codec', () => {
  test.each([['RC-48', 2, rc48Warnings], ['RC-49', 8, []], ['RC-50', 3900, []]] as const)('%s at %p: admitted with warnings %p', async (caseId, value, warnings) => {
    const at = scenarioAtEnd(scenario, caseId)
    expect(at.value).toBe(value)
    const got = await instantiate(at.scenario)
    expect([got.refused, got.codes, got.warnings as ReadonlyArray<string>]).toEqual([false, [], [...warnings]])
  })
})

describeCase('rcNNCheckError_count (key note: refused instantiation, failing tests at the end, not steady)', () => {
  test('RC-48 all clear: 0, capped label, the steady run linked by sha256', async () => {
    const outcome = await run('RC-48', { rc47: rc47([['rf1', true], ['RC-48', true]]), junit: junit([]) })
    expect(outcome.keys).toEqual([{ key: 'rc48CheckError_count', status: 'measured', value: 0, elements: [{ error: 0 }], label: 'lead criterion (W2-01)' }])
    const fields = caseReceiptSchema.shape.rangeEnd.parse(outcome.receipt!.fields.rangeEnd)!
    const expected = (op01RcReferenceOutputsS2.get('rc48') as { references: Array<{ items: Array<{ detail?: { expectedCompileWarnings?: string[] } }> }> }).references.flatMap(g => g.items.flatMap(i => i.detail?.expectedCompileWarnings ?? []))
    expect([fields.tests.length, fields.instantiation.expectedWarnings, fields.steadyRun?.steady]).toEqual([5, expected, true])
  })
  test('RC-50: a failing outside test and a not-steady run count 2; the untested reference row reads the pack test (W2-02)', async () => {
    const outcome = await run('RC-50', { rc47: rc47([['RC-50', false]]), junit: junit(['AR-13-out-min']) })
    expect(outcome.keys[0]).toMatchObject({ status: 'measured', value: 2 })
    expect(caseReceiptSchema.shape.rangeEnd.parse(outcome.receipt!.fields.rangeEnd)!.instantiation.refused).toBe(false)
    const tests = caseReceiptSchema.shape.rangeEnd.parse(outcome.receipt!.fields.rangeEnd)!.tests
    expect(tests.filter(t => t.packTest !== undefined).map(t => [t.packTest, t.passed])).toEqual([['AR-11-out-V5-route-below-RC-50', true]])
  })
  test('no RC-47 point at the end: absent; an RC-47 receipt of another commit is refused', async () => {
    expect((await run('RC-49', { rc47: rc47([['rf1', true]]), junit: junit([]) })).keys[0]).toMatchObject({ status: 'absent', reason: expect.stringContaining('no point RC-49') })
    expect(run('RC-49', { rc47: rc47([['RC-49', true]], '1234567'), junit: junit([]) })).rejects.toThrow('not RC-47 at abcdef1')
  })
})
