// Gate runner CLI (xbuild unit H3, LB): judges every case key of a slice's fence from the case receipts in petroKB.
// Usage: bun run gates --slice S1|S2 [--case RC-01] --petrokb <repo> --commit <leitbild sha> --out <dir> [--junit <file>]
// Reads calc/<rc>-<slice>-run/receipt.json; pages are hashed at the blocks' pin with `git show`, never a working tree.
// S2 adds gates/s2-rules.ts: the receipt labels and refusals (γ from gamma-check.json beside the receipt), and the slice
// counts (presence from presence-check.json beside each receipt that logs states, D2-39, D2-43); assemblyRefusalUntested_count reads the
// pack's own test run as junit (--junit, else run here into <out>).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { op01RcReferenceOutputs } from '../blocks/op01-rc-reference-outputs.ts'
import { op01RcReferenceOutputsS2 } from '../blocks/op01-rc-reference-outputs-s2.ts'
import { op01S1Gates } from '../blocks/op01-s1-gates.ts'
import { op01S2Gates } from '../blocks/op01-s2-gates.ts'
import { op01TemplateParametersS2 } from '../blocks/op01-template-parameters-s2.ts'
import { z } from 'zod'
import { caseReceiptSchema, gammaComparisonsSchema, presenceCheckSchema, type CaseReceipt } from '../gates/receipt.ts'
import { propertyPhasePresenceMismatch, type PresenceCheckInput } from '../gates/presence-rule.ts'
import { assemblyRefusalUntested, junitOutcomes, performanceBudget, templateRangeEndCasesNotPassed, type TemplateCase } from '../gates/s2-counts.ts'
import { applyS2Rules, type GammaCheck } from '../gates/s2-rules.ts'
import { s2Register } from '../scenario/field-rules/register.ts'
import { proposedReferences, referenceLookup } from '../gates/references.ts'
import { gateMarkdown, gateReport } from '../gates/report.ts'
import { judgeCase, type CaseResult, type Fence } from '../gates/rules.ts'

const wikiRoot = 'wiki/world/packs/petroleum/reference-designs/op-01'
const args = process.argv.slice(2)
const option = (name: string): string | undefined => {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`)
  return value
}
const required = (name: string): string => {
  const value = option(name)
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
}

// Each slice's gate fence and its reference-outputs block, whose gated groups name that fence.
const slices = {
  S1: { gates: op01S1Gates, references: (caseId: string) => referenceLookup(op01RcReferenceOutputs, caseId, op01S1Gates.meta.fence), proposed: () => proposedReferences(op01RcReferenceOutputs) },
  S2: { gates: op01S2Gates, references: (caseId: string) => referenceLookup(op01RcReferenceOutputsS2, caseId, op01S2Gates.meta.fence), proposed: () => proposedReferences(op01RcReferenceOutputsS2) },
} as const
const slice = required('--slice')
if (!(slice in slices)) throw new Error(`unsupported: --slice ${slice}; the fences in blocks/ are ${Object.keys(slices).join(', ')}`)
const { gates: block, references: referencesOf, proposed } = slices[slice as keyof typeof slices]
const petrokb = required('--petrokb')
const commit = required('--commit')
const out = required('--out')
const only = option('--case')

const pin = block.meta.pin
const fence: Fence = {
  contract: key => key in block.meta.keys,
  has: key => block.has(key as never),
  value: key => block.require(key as never, 'a gate tolerance'),
}

const hashes = new Map<string, string>()
const pageSha256 = (page: string): string => {
  const known = hashes.get(page)
  if (known !== undefined) return known
  // A calc/ artefact (the property table a run loaded) is named by its repo path; a page by its path under the wiki root.
  const path = page.startsWith('calc/') ? page : `${wikiRoot}/${page}`
  const shown = Bun.spawnSync(['git', '-C', petrokb, 'show', `${pin}:${path}`])
  if (shown.exitCode !== 0) throw new Error(`git show ${pin}:${path} failed: ${shown.stderr.toString()}`)
  const sha = createHash('sha256').update(shown.stdout).digest('hex')
  hashes.set(page, sha)
  return sha
}

const caseKeys = new Map<string, string[]>()
for (const key of Object.keys(block.meta.keys)) {
  const match = /^rc(\d\d)\w*Error_/.exec(key)
  if (match === null) continue
  const caseId = `RC-${match[1]}`
  caseKeys.set(caseId, [...(caseKeys.get(caseId) ?? []), key])
}
if (only !== undefined && !caseKeys.has(only)) throw new Error(`${only} has no key in ${block.meta.fence}`)

const s2 = slice === 'S2'
const receipts = new Map<string, CaseReceipt>()
/** D2-16 (SE-R03): class A of xwrite/bands.json at the pin, read by the gate itself, never from the check's file. */
let bandsClassA: number | undefined
const classA = (): number => {
  if (bandsClassA !== undefined) return bandsClassA
  const shown = Bun.spawnSync(['git', '-C', petrokb, 'show', `${pin}:xwrite/bands.json`])
  if (shown.exitCode !== 0) throw new Error(`git show ${pin}:xwrite/bands.json failed: ${shown.stderr.toString()}`)
  return (bandsClassA = z.object({ classes: z.object({ A: z.object({ rel: z.number().positive() }) }) }).parse(JSON.parse(shown.stdout.toString())).classes.A.rel)
}
/** D2-13: the check-gamma output beside a receipt that lists γ states (or the receipt's own inline comparison), linked to
 * the receipt by its sha256. */
const gammaOf = (receipt: CaseReceipt, path: string): GammaCheck => {
  const check = { classA: classA() }
  if (receipt.gammaStates === undefined || receipt.gammaComparisons !== undefined) return check
  const file = join(dirname(path), receipt.gammaStates.output)
  if (!existsSync(file)) return { ...check, problem: `${receipt.gammaStates.output} absent` }
  const parsed = gammaComparisonsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  const receiptSha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
  return parsed.success ? { ...check, comparisons: parsed.data, receiptSha256 } : { ...check, problem: `${receipt.gammaStates.output} does not parse: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}` }
}

/** D2-39: presence-check.json beside a receipt that logs its states (calc/presence-check-s2-run/presence_check.py), linked
 * to the receipt by its sha256. */
const presenceOf = (receipt: CaseReceipt | undefined, path: string | undefined): PresenceCheckInput => {
  if (receipt?.loggedStates === undefined || path === undefined) return {}
  const file = join(dirname(path), receipt.loggedStates.output)
  if (!existsSync(file)) return { problem: `${receipt.loggedStates.output} absent` }
  const parsed = presenceCheckSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  const receiptSha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
  return parsed.success ? { check: parsed.data, receiptSha256 } : { problem: `${receipt.loggedStates.output} does not parse: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}` }
}

const receiptPaths = new Map<string, string>()
const cases: Array<CaseResult & { receipt?: string }> = []
for (const [caseId, keys] of caseKeys) {
  if (only !== undefined && caseId !== only) continue
  const receipt = `calc/${caseId.replace('-', '').toLowerCase()}-${slice.toLowerCase()}-run/receipt.json`
  const path = join(petrokb, receipt)
  if (!existsSync(path)) {
    cases.push({ caseId, status: 'not run', reasons: [], keys: [] })
    continue
  }
  const parsed = caseReceiptSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
  if (!parsed.success) {
    cases.push({ caseId, receipt, status: 'invalid', reasons: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`), keys: [] })
    continue
  }
  const references = referencesOf(caseId)
  const judged = judgeCase(fence, references, caseId, keys, parsed.data, { pin, commit, pageSha256 })
  receipts.set(caseId, parsed.data)
  receiptPaths.set(caseId, path)
  if (!s2) { cases.push({ receipt, ...judged }); continue }
  cases.push({ receipt, ...applyS2Rules(judged, parsed.data, references, gammaOf(parsed.data, path)) })
}

/** S2 slice counts. The pack's own refusal tests: `bun test --reporter=junit` over scenario/field-rules, unless given. */
const sliceKeys = () => {
  const given = option('--junit')
  const junit = given ?? join(out, 'assembly-tests.junit.xml')
  if (given === undefined) {
    mkdirSync(out, { recursive: true })
    const world = new URL('../../../../', import.meta.url).pathname
    Bun.spawnSync(['bun', 'test', 'src/packs/petroleum/scenario/field-rules', '--reporter=junit', `--reporter-outfile=${junit}`], { cwd: world })
  }
  const outcomes = existsSync(junit) ? junitOutcomes(readFileSync(junit, 'utf8')) : new Map<string, boolean>()
  const templateCases = op01TemplateParametersS2.require('templateCases', 'the template range-end cases') as unknown as ReadonlyArray<TemplateCase>
  return [
    { source: 'op01-template-parameters-s2#templateCases (run-in-s2) and the case receipts', ...templateRangeEndCasesNotPassed(fence.value('templateRangeEndCasesNotPassed_count'), templateCases, cases, receipts.get('RC-47')) },
    { source: `scenario/field-rules/register.ts against ${junit}`, ...assemblyRefusalUntested(fence.value('assemblyRefusalUntested_count'), s2Register, outcomes) },
    { source: 'every judged S2 receipt\'s loggedStates re-flashed in its presence-check.json (D2-39, D2-43)', ...propertyPhasePresenceMismatch(fence.value('propertyPhasePresenceMismatch_count'), [...receipts].map(([caseId, receipt]) => ({ receipt, input: presenceOf(receipt, receiptPaths.get(caseId)) }))) },
    ...performanceBudget(fence.value, receipts.get('RC-47')).map(verdict => ({ source: 'the RC-47 receipt perf (CDR Performance budget)', ...verdict })),
  ]
}

const report = gateReport(slice, pin, commit, proposed(), cases, s2 && only === undefined ? sliceKeys() : undefined)
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'gate.md'), gateMarkdown(report))
writeFileSync(join(out, 'gate.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`gate ${slice}: ${Object.entries(report.counts).map(([s, n]) => `${s} ${n}`).join(', ')} -> ${out}`)
