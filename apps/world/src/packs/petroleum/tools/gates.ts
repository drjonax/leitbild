// Gate runner CLI (xbuild unit H3, LB): judges every case key of a slice's fence from the case receipts in petroKB.
// Usage: bun run gates --slice S1 [--case RC-01] --petrokb <repo> --commit <leitbild sha> --out <dir>
// Reads calc/<rc>-<slice>-run/receipt.json; pages are hashed at the blocks' pin with `git show`, never a working tree.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { op01RcReferenceOutputs } from '../blocks/op01-rc-reference-outputs.ts'
import { op01S1Gates } from '../blocks/op01-s1-gates.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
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

const slice = required('--slice')
if (slice !== 'S1') throw new Error(`unsupported: --slice ${slice}; only S1's fence is in blocks/`)
const petrokb = required('--petrokb')
const commit = required('--commit')
const out = required('--out')
const only = option('--case')

const block = op01S1Gates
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
if (only !== undefined && !caseKeys.has(only)) throw new Error(`${only} has no key in op01-s1-gates`)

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
  const references = referenceLookup(op01RcReferenceOutputs, caseId)
  cases.push({ receipt, ...judgeCase(fence, references, caseId, keys, parsed.data, { pin, commit, pageSha256 }) })
}

const report = gateReport(slice, pin, commit, proposedReferences(op01RcReferenceOutputs), cases)
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'gate.md'), gateMarkdown(report))
writeFileSync(join(out, 'gate.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`gate ${slice}: ${Object.entries(report.counts).map(([s, n]) => `${s} ${n}`).join(', ')} -> ${out}`)
