// RC-48 to RC-50 (LB, fix-rc47 SE-R02): rcNNCheckError_count at a template range end, the count of the key note's three
// clauses: (1) the instantiation at the end value refused (the connected RF-1 scenario with the case's one parameter at
// its end, compiled through the pack's codec; a compile warning admitted is not a refusal, owner S2-42); (2) each
// refusal test at that end failing (the tests op01-rc-reference-outputs-s2 lists for the end, read from the pack's own
// field-rules run as junit); (3) the RC-47 run at the point not meeting D2-07 (`points[]` of the RC-47 receipt: one run,
// not a second). The key carries `lead criterion (W2-01)` (D2-07, capped at green-ref). Its one element names no
// element or point, as the reference items count case-wide.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cpuUsage } from 'node:process'
import { z } from 'zod'
import { geoPointFromLonLat } from '../../../core/model/geo.ts'
import type { OperationalObject } from '../../../core/model/index.ts'
import { routeDistanceMeters } from '../../../core/model/route.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { op01RcReferenceOutputsS2 } from '../blocks/op01-rc-reference-outputs-s2.ts'
import { op01TemplateParametersS2 } from '../blocks/op01-template-parameters-s2.ts'
import { one } from '../blocks/reader.ts'
import { caseReceiptSchema, type CaseReceipt } from '../gates/receipt.ts'
import { junitOutcomes } from '../gates/s2-counts.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { petroleumScenarioSupport, validatePlatforms } from '../scenario/index.ts'
import { petroleumConfigSchema } from '../scenario/model.ts'
import type { CaseEntry, CaseOutcome } from './run-case.ts'

export const rangeEndCases = ['RC-48', 'RC-49', 'RC-50'] as const
/** W2-02: the reference lists RC-50's route-minus-1 m outside test as untested; the pack's own test of it is this id. */
const packOwnTest: Readonly<Record<string, string>> = { 'RC-50': 'AR-11-out-V5-route-below-RC-50' }

type Item = { id: string; type: string; location?: [number, number]; connectionKind?: string; from?: { plantId: string }; parameters?: Record<string, unknown> }
type TemplateCase = { caseId: string; parameter: string; end: 'min' | 'max'; heldParameters: Record<string, unknown> }
const templateCase = (caseId: string) => one(op01TemplateParametersS2.require('templateCases', 'the template range-end cases') as unknown as ReadonlyArray<TemplateCase>, t => t.caseId === caseId, `op01-template-parameters-s2#templateCases[caseId=${caseId}]`)

/** The connected scenario with the case's parameter at its end; all else RF-1's (heldParameters). RC-50: the route end
 * with the platforms at the held distance due east on the equator (as the pack's AR-13 tests place them) and the held
 * routing factor. */
export const scenarioAtEnd = (scenario: { items: unknown[]; config: unknown }, caseId: string) => {
  const t = templateCase(caseId)
  const value = (op01TemplateParametersS2.require(t.parameter as never, 'the range end') as unknown as readonly [number, number])[t.end === 'min' ? 0 : 1]
  const items = structuredClone(scenario.items) as Item[]
  const line = one(items, i => i.connectionKind === 'multiphase-pipeline', 'the multiphase-pipeline item')
  if (t.parameter === 'carlGustafProducersRange_count') {
    const cg = one(items, i => i.id === line.from!.plantId, `platform ${line.from!.plantId}`)
    cg.parameters = { ...cg.parameters, producers_count: value }
  } else if (t.parameter === 'pipelineRouteLengthRange_m') {
    const distance_m = z.number().parse(t.heldParameters.platformDistance_m), apart = (lon: number) => routeDistanceMeters(geoPointFromLonLat(0, 0), geoPointFromLonLat(lon, 0))
    // Placed at the held distance to round-off from below (numerics: a position 1 ulp past it would read as 1e-13 m short).
    let east = distance_m / apart(1)
    while (apart(east) > distance_m) east *= 1 - Number.EPSILON
    for (const item of items) if (item.type === 'platform') item.location = item.id === line.from!.plantId ? [east, 0] : [0, 0]
    line.parameters = { ...line.parameters, routeLength_m: value, routingFactor_fraction: z.number().parse(t.heldParameters.routingFactor_fraction) }
  } else throw new Error(`unsupported: template case ${caseId} holds ${t.parameter}, not built`)
  return { scenario: { ...scenario, items }, parameter: t.parameter, end: t.end, value }
}

/** Item expansion and the whole-field check, as the scenario compiler runs them: refused (with the codes) or admitted
 * (with its compile warnings). */
export const instantiate = async (scenario: { items: unknown[]; config: unknown }) => {
  const context = { at: new Date(0).toISOString(), packConfigs: { petroleum: scenario.config } } as unknown as PackScenarioExpansionContext
  const objects: OperationalObject[] = []
  try {
    for (const item of scenario.items) objects.push(...(await petroleumScenarioSupport.expandItem(item as never, { ...context, objects })).objects)
    return { refused: false, codes: [], warnings: validatePlatforms(objects, petroleumConfigSchema.parse(scenario.config)).warnings.map(w => w.code) }
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error
    return { refused: true, codes: error.issues.map(i => (i as { params?: { code?: string } }).params?.code ?? i.code), warnings: [] }
  }
}

const referenceSchema = z.object({ references: z.array(z.object({ items: z.array(z.object({ detail: z.object({
  expectedCompileWarnings: z.array(z.string()).optional(),
  tests: z.array(z.object({ test: z.string(), kind: z.enum(['inside', 'outside']), untested: z.boolean().optional() })).optional(),
}).passthrough().optional() }).passthrough()) }).passthrough()) }).passthrough()

/** The pack's field-rules tests as junit: `--junit <file>`, else run here. */
const fieldRuleOutcomes = (given: string | undefined) => {
  const junit = given ?? join(mkdtempSync(join(tmpdir(), 'range-ends-')), 'field-rules.junit.xml')
  if (given === undefined) Bun.spawnSync(['bun', 'test', 'src/packs/petroleum/scenario/field-rules', '--reporter=junit', `--reporter-outfile=${junit}`], { cwd: new URL('../../../../', import.meta.url).pathname })
  return { junit, outcomes: junitOutcomes(readFileSync(junit, 'utf8')) }
}

/** rcNNCheckError_count for `caseId` from the RC-47 receipt `--rc47` (same commit) and the field-rules junit. */
export const rangeEndOutcome = async (caseId: string, { scenario, option, commit }: Parameters<CaseEntry['run']>[0]): Promise<CaseOutcome> => {
  const cpu0 = cpuUsage(), wall0 = performance.now()
  const rc47Path = option('rc47') ?? (() => { throw new Error(`--rc47 <RC-47 receipt> is required for ${caseId} (its steady run at the point)`) })()
  const bytes = readFileSync(rc47Path)
  const rc47: CaseReceipt = caseReceiptSchema.parse(JSON.parse(bytes.toString('utf8')))
  if (rc47.case !== 'RC-47' || !(rc47.leitbild.commit.startsWith(commit) || commit.startsWith(rc47.leitbild.commit))) throw new Error(`${rc47Path} is ${rc47.case} at ${rc47.leitbild.commit}, not RC-47 at ${commit}`)
  const at = scenarioAtEnd(scenario, caseId)
  const instantiation = await instantiate(at.scenario)
  const reference = referenceSchema.parse(op01RcReferenceOutputsS2.require(caseId.replace('-', '').toLowerCase() as never, `the reference outputs of ${caseId}`)).references.flatMap(g => g.items)
  const { junit, outcomes } = fieldRuleOutcomes(option('junit'))
  const tests = reference.flatMap(i => i.detail?.tests ?? []).map(t => {
    const id = t.untested === true ? packOwnTest[caseId] : t.test
    return { test: t.test, kind: t.kind, passed: id !== undefined && outcomes.get(id) === true, ...(id !== undefined && id !== t.test ? { packTest: id } : {}) }
  })
  const point = rc47.points?.find(p => p.pointId === caseId)
  const stop = rc47.stoppedPoints?.find(p => p.pointId === caseId)
  const failed = tests.filter(t => !t.passed).map(t => t.packTest ?? t.test)
  const count = (instantiation.refused ? 1 : 0) + failed.length + (point?.steadiness.steady === false ? 1 : 0)
  const key = `${caseId.replace('-', '').toLowerCase()}CheckError_count`
  const keys = point === undefined
    ? [{ key, status: 'absent' as const, reason: `the RC-47 receipt has no point ${caseId} (the steady run at this end is RC-47's)${stop === undefined ? '' : `: ${stop.reason}`}` }]
    : [{ key, status: 'measured' as const, value: count, elements: [{ error: count }], label: 'lead criterion (W2-01)' as const }]
  const rangeEnd = {
    templateCase: caseId, parameter: at.parameter, end: at.end, value: at.value,
    instantiation: { ...instantiation, expectedWarnings: reference.flatMap(i => i.detail?.expectedCompileWarnings ?? []) }, tests,
    ...(point === undefined ? {} : { steadyRun: { receiptSha256: createHash('sha256').update(bytes).digest('hex'), commit: rc47.leitbild.commit, steady: point.steadiness.steady } }),
  }
  const cpu = cpuUsage(cpu0)
  const perf = { simulated_s: 0, wall_s: (performance.now() - wall0) / MS_PER_S, cpu_s: (cpu.user + cpu.system) / 1e6, scans: 0, restarts: 0 } // xbuild:literal µs per s
  return { runs: [], end_s: 0, keys, diagnostics: { junit, failed, rc47Receipt: rc47Path }, receipt: { fidelity: 'F2', perf, tables: [], fields: { rangeEnd } } }
}
