// Status per gate key of a case from its receipt, the gate fence and the reference outputs (decision D-06).
import type { CaseReceipt, ReceiptElement, ReceiptKey } from './receipt.ts'
import type { ReferenceItem, ReferenceLookup } from './references.ts'

export type KeyStatus = 'green' | 'green-ref' | 'red' | 'absent' | 'reported' | 'stale' | 'halted'

/** The gate fence as the rules see it: the contract's keys and the values present at the pin. */
export interface Fence {
  readonly contract: (key: string) => boolean
  readonly has: (key: string) => boolean
  readonly value: (key: string) => unknown
}

export interface RunUnderTest {
  readonly pin: string
  readonly commit: string
  /** sha256 of a wiki page's text at the pin; throws when the page does not exist there. */
  readonly pageSha256: (page: string) => string
}

export interface KeyVerdict {
  readonly key: string
  readonly status: KeyStatus
  readonly tolerance?: { readonly source: 'gate' | 'reference'; readonly value?: number }
  readonly measured?: number
  readonly reason?: string
  readonly decision?: string
  /** S2 display labels, not statuses (D2-08): `boundary-limited` shows as `green (boundary-limited)`. */
  readonly labels?: ReadonlyArray<string>
}

/** The `…Tolerance_…` key paired with a measured `…Error_…` key of the same stem. */
const toleranceKey = (key: string): string => key.replace('Error_', 'Tolerance_')

const shortSha = 7 // xbuild:literal git's shortest abbreviated commit id
const sameCommit = (a: string, b: string): boolean => a.length >= shortSha && b.length >= shortSha && (a.startsWith(b) || b.startsWith(a))

// spec: model/reference-cases.md#how-every-case-runs
/** Why a receipt is stale against the run: its pin, its Leitbild commit, or a consumed page that changed. */
export const staleness = (receipt: CaseReceipt, run: RunUnderTest): string[] => [
  ...(receipt.pin === run.pin ? [] : [`receipt pin ${receipt.pin} is not the run pin ${run.pin}`]),
  ...(sameCommit(receipt.leitbild.commit, run.commit) ? [] : [`receipt commit ${receipt.leitbild.commit} is not the commit under test ${run.commit}`]),
  ...(receipt.leitbild.dirty === true ? [`receipt written from uncommitted code on ${receipt.leitbild.commit} (--scratch; D2-32)`] : []),
  ...receipt.consumedPages.filter(p => p.sha256 !== run.pageSha256(p.page)).map(p => `${p.page} differs from the page at the pin`),
]

const halt = (key: string, by: string): string =>
  `owner decision: ${key} misses its ${by} tolerance by more than 2x; every case depending on it is halted until the owner rules`

export type Verdict = Pick<KeyVerdict, 'status' | 'reason' | 'decision'>

// spec: model/build-readiness.md#keys-per-gate
/** One error against one tolerance: exact comparison, no bands. A zero tolerance passes only at exactly zero. */
export const compare = (key: string, error: number, tol: number, by: string, pass: 'green' | 'green-ref'): Verdict => {
  if (error <= tol) return { status: pass }
  if (tol > 0 && error > 2 * tol) return { status: 'halted', reason: `${error} > 2 x ${tol}`, decision: halt(key, by) }
  return { status: 'red', reason: `${error} > ${tol}` }
}

const where = (e: { readonly element?: string | undefined; readonly fieldLifePoint?: string | undefined }): string => `${e.element ?? '(case)'}@${e.fieldLifePoint ?? '-'}`

/** Every gated reference item against the receipt element at the same place. */
const againstReferences = (key: string, items: ReadonlyArray<ReferenceItem>, elements: ReadonlyArray<ReceiptElement>): Verdict => {
  const byPlace = new Map(elements.map(e => [where(e), e]))
  const missing = items.filter(i => !byPlace.has(where(i))).map(where)
  if (missing.length > 0) return { status: 'absent', reason: `reference elements not measured: ${missing.join(', ')}` }
  const tolerances = new Map(items.map(i => [where(i), i.tolerance]))
  const untoleranced = elements.filter(e => tolerances.get(where(e)) === undefined).map(where)
  if (untoleranced.length > 0) return { status: 'reported', reason: `no reference tolerance for ${untoleranced.join(', ')}` }
  const verdicts = elements.map(e => ({ at: where(e), ...compare(key, e.error, tolerances.get(where(e))!, 'reference', 'green-ref') }))
  const worst = verdicts.find(v => v.status === 'halted') ?? verdicts.find(v => v.status === 'red')
  return worst === undefined ? { status: 'green-ref' } : { ...worst, reason: `${worst.at}: ${worst.reason}` }
}

// spec: model/build-readiness.md#keys-per-gate
/** Status of one measured key of a fresh receipt; `entry` undefined means the receipt does not name the key. */
export const judgeKey = (fence: Fence, references: ReferenceLookup, key: string, entry: ReceiptKey | undefined): KeyVerdict => {
  if (!fence.contract(key)) return { key, status: 'red', reason: 'key is not in the gate fence' }
  if (entry === undefined) return { key, status: 'absent', reason: 'not in the receipt' }
  if (entry.status === 'absent') return { key, status: 'absent', reason: entry.reason }
  const measured = entry.value
  if (measured < 0) return { key, status: 'red', measured, reason: 'a negative error' }
  const imposed = entry.elements.filter(e => e.imposed === true).map(where)
  const tolKey = toleranceKey(key)
  if (fence.has(tolKey)) {
    const tol = fence.value(tolKey)
    if (typeof tol !== 'number') return { key, status: 'red', measured, reason: `${tolKey} holds a ${typeof tol}, not a number` }
    const tolerance = { source: 'gate' as const, value: tol }
    if (imposed.length > 0) return { key, status: 'reported', tolerance, measured, reason: `imposed: ${imposed.join(', ')}` }
    return { key, tolerance, measured, ...compare(key, measured, tol, 'gate', 'green') }
  }
  const items = references(key)
  if (items === undefined) return { key, status: 'reported', measured, reason: `${tolKey} absent and no gated reference` }
  const tolerance = { source: 'reference' as const }
  if (imposed.length > 0) return { key, status: 'reported', tolerance, measured, reason: `imposed: ${imposed.join(', ')}` }
  return { key, tolerance, measured, ...againstReferences(key, items, entry.elements) }
}

/** `invalid`: a receipt is there but does not parse; its reasons say why. */
export type CaseStatus = 'not run' | 'invalid' | 'stale' | 'halted' | 'judged'

export interface CaseResult {
  readonly caseId: string
  readonly status: CaseStatus
  readonly reasons: ReadonlyArray<string>
  readonly keys: ReadonlyArray<KeyVerdict>
}

// spec: model/reference-cases.md#how-every-case-runs
/** Every key of a case: not run without a receipt, all stale on a stale receipt, halted when any key halts. */
export const judgeCase = (fence: Fence, references: ReferenceLookup, caseId: string, keys: ReadonlyArray<string>, receipt: CaseReceipt | undefined, run: RunUnderTest): CaseResult => {
  if (receipt === undefined) return { caseId, status: 'not run', reasons: [], keys: [] }
  if (receipt.case !== caseId) throw new Error(`receipt for ${receipt.case} read as ${caseId}`)
  const named = [...new Set([...keys, ...receipt.keys.map(k => k.key)])]
  const stale = staleness(receipt, run)
  if (stale.length > 0) return { caseId, status: 'stale', reasons: stale, keys: named.map(key => ({ key, status: 'stale', reason: stale.join('; ') })) }
  const results = named.map(key => judgeKey(fence, references, key, receipt.keys.find(k => k.key === key)))
  const halted = results.filter(r => r.status === 'halted')
  return { caseId, status: halted.length > 0 ? 'halted' : 'judged', reasons: halted.map(r => r.decision!), keys: results }
}
