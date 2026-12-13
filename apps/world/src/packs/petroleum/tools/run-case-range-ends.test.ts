// Boundary test of the RC-48 to RC-50 writer (tools/run-case-range-ends.ts): each end's scenario instantiates through
// the codec as the reference expects, and rcNNCheckError_count counts the three clauses of the key note from a junit
// fixture and an RC-47 receipt fixture (SE-R02).
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { caseReceiptSchema } from '../gates/receipt.ts'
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
  const ids = ['AR-03-in-producers_count-at-min', 'AR-05-in-producers-min', 'AR-11-in-V5-warning-RC-48', 'AR-11-in-V5-corner-producers-min-route-min', 'AR-03-out-producers_count-below-min',
    'AR-13-in-min', 'AR-11-in-V5-corner-producers-max-route-min', 'AR-13-out-min', 'AR-11-out-V5-route-below-RC-50']
  const path = join(dir, `junit-${failing.join('-') || 'none'}.xml`)
  writeFileSync(path, `<testsuites><testsuite name="s">${ids.map(id => `<testcase name="${id}">${failing.includes(id) ? '<failure message="x" />' : ''}</testcase>`).join('')}</testsuite></testsuites>`)
  return path
}
const run = (caseId: string, options: Record<string, string>) => rangeEndOutcome(caseId, { scenario: { ...scenario, runLength_s: 0 }, substeps: 1, points: [], option: name => options[name], commit })

describe('range-end instantiation through the codec', () => {
  test.each([['RC-48', 2, ['connection_restart_unverified']], ['RC-49', 8, []], ['RC-50', 3900, []]] as const)('%s at %p: admitted with warnings %p', async (caseId, value, warnings) => {
    const at = scenarioAtEnd(scenario, caseId)
    expect(at.value).toBe(value)
    expect(await instantiate(at.scenario)).toEqual({ refused: false, codes: [], warnings: [...warnings] })
  })
})

describe('rcNNCheckError_count (key note: refused instantiation, failing tests at the end, not steady)', () => {
  test('RC-48 all clear: 0, capped label, the steady run linked by sha256', async () => {
    const outcome = await run('RC-48', { rc47: rc47([['rf1', true], ['RC-48', true]]), junit: junit([]) })
    expect(outcome.keys).toEqual([{ key: 'rc48CheckError_count', status: 'measured', value: 0, elements: [{ error: 0 }], label: 'lead criterion (W2-01)' }])
    const fields = caseReceiptSchema.shape.rangeEnd.parse(outcome.receipt!.fields.rangeEnd)!
    expect([fields.tests.length, fields.instantiation.expectedWarnings, fields.steadyRun?.steady]).toEqual([5, ['connection_restart_unverified'], true])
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
