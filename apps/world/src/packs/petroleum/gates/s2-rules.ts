// S2 rules on a judged case (LB, wire-rc47; the slice counts are in gates/s2-counts.ts). Labels never change a
// status (D2-08); a refusal turns a passing key into `reported` (not passed) with its reason and leaves a failing one as
// it is. Owner rulings: D2-07 lead criterion cap, D2-08/D2-12 boundary-limited, D2-17 not evidence, D2-13/D2-16 γ
// against NeqSim (class A from xwrite/bands.json at the pin, every γ state compared, the check file linked to this
// receipt by its sha256: SE-R03), D2-15 the HY-4 switch crossing; D2-14's flags and direction-only result as notes;
// RC-53/RC-14: D2-63's boundary-limited items as notes, RC-14's end rule only at the owner's n and the ruled band
// (D2-65 amended: a fall or a plateau confirms; the band is Q-CASE14-2's, D2-68: 1e-6 relative).
import type { CaseReceipt, GammaComparisons } from './receipt.ts'
import type { ReferenceLookup } from './references.ts'
import type { CaseResult, KeyStatus, KeyVerdict } from './rules.ts'

/** The gate's own copy of the owner's n (D2-65), not the kernel's constant: a changed kernel n is refused here. */
const ownerFallScans = 10 // xbuild:literal owner Q-PLAN14-6: n = 10 safety-node scans (CR-44), held by the gate apart from kernel/case/rc14.ts
/** The gate's own copy of the ruled band (Q-CASE14-2 (a), D2-68), not the kernel's: a changed kernel band is refused here. */
export interface Rc14BandRuling { readonly kind: 'relative' | 'absolute'; readonly value: number }
const ownerRc14Band: Rc14BandRuling | undefined = { kind: 'relative', value: 1e-6 } // xbuild:literal owner D2-68: D2-07 (ii)'s relative-change limit, 1e-6 × p, held by the gate apart from kernel/case/rc14.ts
/** The rulings the gate checks receipts against (tests pass their own band; the gate uses its copy). */
export interface S2Rulings { readonly rc14Band?: Rc14BandRuling | undefined }
/** The RC-14 keys whose value depends on where the end rule stops the run: the peak, and the limit count (peaks to the end). */
const fallScanKeys = ['rc14LinePeakPressureError_Pa', 'rc14LimitExceedanceError_count']

const passes = (status: KeyStatus): boolean => status === 'green' || status === 'green-ref'
const place = (e: { readonly element?: string | undefined; readonly fieldLifePoint?: string | undefined }): string => `${e.element ?? '(case)'}@${e.fieldLifePoint ?? '-'}`

/** The γ check the gate applies (SE-R03): class A of bands.json at the pin, the comparisons (from gamma-check.json beside
 * the receipt, or inline), why they are missing, and the receipt's own sha256 a check file must name. */
export interface GammaCheck { readonly classA: number; readonly comparisons?: GammaComparisons | undefined; readonly problem?: string | undefined; readonly receiptSha256?: string | undefined }

/** What refuses keys of an S2 receipt, each with the keys it reaches (undefined: every key of the receipt). */
const receiptRefusals = (receipt: CaseReceipt, gamma: GammaCheck, rulings: S2Rulings): Array<{ readonly reason: string; readonly keys?: ReadonlyArray<string> }> => {
  const out: Array<{ reason: string; keys?: ReadonlyArray<string> }> = []
  const records = [...(receipt.steadiness === undefined ? [] : [{ pointId: '-', steadiness: receipt.steadiness }]), ...(receipt.points ?? [])]
  for (const r of records.filter(r => !r.steadiness.steady)) out.push({ reason: `not steady at ${r.pointId} by ${r.steadiness.label} (D2-07)` })
  const g = gamma.comparisons, classA = gamma.classA
  if (receipt.gammaStates !== undefined && g === undefined) out.push({ reason: `derived γ not compared with NeqSim (D2-13): ${gamma.problem ?? 'gamma-check.json absent'}` })
  if (g !== undefined && g.tolerance.rel !== classA) out.push({ reason: `the γ check's tolerance ${g.tolerance.rel} is not class A ${classA} of xwrite/bands.json at the pin (D2-16)` })
  const linked = (g?.provenance?.receipt as { sha256?: unknown } | undefined)?.sha256
  if (g !== undefined && gamma.receiptSha256 !== undefined && linked !== gamma.receiptSha256) out.push({ reason: `${receipt.gammaStates?.output ?? 'the γ check'} checked another receipt (sha256 ${String(linked)}, this one ${gamma.receiptSha256}) (D2-13)` })
  const compared = new Set((g?.items ?? []).map(i => `${i.site}@${i.pointId}`))
  const uncompared = g === undefined ? [] : (receipt.gammaStates?.states ?? []).map(st => `${st.site}@${st.pointId}`).filter(at => !compared.has(at))
  if (uncompared.length > 0) out.push({ reason: `derived γ not compared with NeqSim at ${uncompared.join(', ')} (D2-13)` })
  for (const item of g?.items ?? []) {
    if (item.pass && item.relativeError !== null && item.relativeError <= classA) continue
    out.push({ reason: `derived γ misses NeqSim at ${item.site}@${item.pointId}: ${item.relativeError} > ${classA}${item.note === undefined ? '' : ` (${item.note})`} (D2-16, remedy CR-37)`, ...(item.affects === undefined ? {} : { keys: item.affects }) })
  }
  for (const link of receipt.gasFractionSwitch?.links ?? []) {
    if (link.crossings.length === 0) continue
    out.push({ reason: `${link.linkId}@${link.pointId} crosses the HY-4 switch ${receipt.gasFractionSwitch!.threshold} ${link.crossings.length} times (steps ${link.crossings.map(c => c.step).join(', ')}): flagged, not accepted (D2-15)` })
  }
  // RC-14 (D2-65): only the owner's n confirms the line's maximum; it refuses each key that depends on n.
  for (const p of receipt.safety?.points ?? []) if (p.end !== undefined && p.end.fallScans !== ownerFallScans) out.push({ reason: `${p.pointId}: end rule over ${p.end.fallScans} scans, not the owner's ${ownerFallScans} (Q-PLAN14-6 (a), D2-65)`, keys: fallScanKeys })
  // D2-65 amended: a fall or a plateau within the band confirms; the band must be the ruled one (Q-CASE14-2).
  const ruled = rulings.rc14Band
  for (const p of receipt.safety?.points ?? []) {
    const band = p.end?.band
    if (p.end === undefined) continue
    if (ruled === undefined) out.push({ reason: `${p.pointId}: the end rule's band is not ruled (Q-CASE14-2, D2-65 amended)`, keys: fallScanKeys })
    else if (band === undefined || band.kind !== ruled.kind || band.value !== ruled.value) out.push({ reason: `${p.pointId}: end rule band ${band === undefined ? 'absent' : `${band.kind} ${band.value}`}, not the ruled ${ruled.kind} ${ruled.value} (Q-CASE14-2, D2-65 amended)`, keys: fallScanKeys })
  }
  return out
}

// spec: model/build-readiness.md#keys-per-gate
/** The S2 rules on a judged case: every gated reference place must be measured even under a gate tolerance; the
 * receipt's refusals (steadiness, γ, HY-4 crossing) and D2-17's not-evidence label (`MP link hydraulics`, SR-01) make a passing key `reported`; the
 * lead criterion caps `green` at `green-ref`; `boundaryLimited` is carried as a display label. */
export const applyS2Rules = (result: CaseResult, receipt: CaseReceipt | undefined, references: ReferenceLookup, gamma: GammaCheck, rulings: S2Rulings = { rc14Band: ownerRc14Band }): CaseResult => {
  if (receipt === undefined || result.status === 'stale' || result.status === 'not run') return result
  const compared = gamma.comparisons ?? receipt.gammaComparisons
  const refusals = receiptRefusals(receipt, { ...gamma, comparisons: compared }, rulings)
  const keys = result.keys.map((verdict): KeyVerdict => {
    const entry = receipt.keys.find(k => k.key === verdict.key)
    if (entry === undefined || entry.status !== 'measured') return verdict
    // SR-01: `MP p held (W2-23)` and D2-66's direction-only hold are boundary-limited only (D2-08, D2-40, D2-66); `MP link hydraulics (W2-23, D2-17)`, a key
    // reading the link's Δp or the suction pressure through it, is also not evidence (D2-17).
    const held = entry.labels?.includes('MP p held (W2-23)') === true || entry.labels?.includes('MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)') === true, hydraulics = entry.labels?.includes('MP link hydraulics (W2-23, D2-17)') === true
    const labels = entry.boundaryLimited === true || held || hydraulics ? ['boundary-limited'] : []
    const measuredAt = new Set(entry.elements.map(place))
    const missing = verdict.tolerance?.source === 'gate' ? (references(verdict.key) ?? []).map(place).filter(p => !measuredAt.has(p)) : []
    if (missing.length > 0 && passes(verdict.status)) return { ...verdict, status: 'absent', reason: `reference elements not measured: ${missing.join(', ')}`, labels }
    const reasons = [
      ...refusals.filter(r => r.keys === undefined || r.keys.includes(verdict.key)).map(r => r.reason),
      ...(hydraulics ? ['MP link hydraulics (W2-23, D2-17): boundary-limited, not counted as evidence (D2-17)'] : []),
    ]
    const capped = entry.label === 'lead criterion (W2-01)' && verdict.status === 'green'
    const status: KeyStatus = reasons.length > 0 && passes(verdict.status) ? 'reported' : capped ? 'green-ref' : verdict.status
    const all = [verdict.reason, ...reasons, ...(capped && status === 'green-ref' ? ['capped at green-ref: lead criterion (W2-01) (D2-07)'] : [])].filter((r): r is string => r !== undefined)
    return { ...verdict, status, ...(all.length > 0 ? { reason: all.join('; ') } : {}), ...(labels.length > 0 ? { labels } : {}) }
  })
  // D2-16: the worst γ error per point, pass or fail.
  const worst = new Map<string, { site: string; relativeError: number | null }>()
  // A missing NeqSim value (null) is the worst there is at its point.
  const rank = (e: number | null | undefined) => (e === undefined ? -Infinity : e === null ? Infinity : e)
  for (const item of compared?.items ?? []) if (rank(item.relativeError) > rank(worst.get(item.pointId)?.relativeError)) worst.set(item.pointId, item)
  const notes = [...worst].map(([pointId, w]) => `derived γ, worst relative error against NeqSim at ${pointId}: ${w.relativeError} (${w.site}; tolerance ${gamma.classA})`)
  // D2-14 (SE-R05): openings above the owner's figure flagged, and the direction-only element's result per point.
  for (const o of receipt.openings ?? []) for (const r of o.records.filter(x => x.flagged)) notes.push(`${o.valveTag} flagged above ${o.flagAbove.fraction} (${o.flagAbove.source}) at ${r.pointId}/${r.state}: ${r.opening_fraction}`)
  // D2-63: a boundary-limited row's items are reported with its label, never counted passed (RC-53, RC-14).
  for (const p of receipt.safety?.points ?? []) for (const n of p.nodes) for (const e of n.notEvaluated.filter(x => x.boundaryLimited === true)) notes.push(`${e.causeId}@${p.pointId} (${e.label}): ${(e.limits ?? []).join(', ')} not evaluated, boundary-limited; reported, never counted passed (D2-63)`)
  for (const p of receipt.directionOnly?.points ?? []) notes.push(`${receipt.directionOnly!.valveTag} (${receipt.directionOnly!.label}) at ${p.pointId}: reverse flow blocked ${p.reverseFlowBlocked}, ${p.switches} switches (D2-14)`)
  return { ...result, reasons: [...result.reasons, ...notes], keys }
}
