// S2 rules on a judged case (LB, wire-rc47) and the two slice counts the gate runner computes. Labels never change a
// status (D2-08); a refusal turns a passing key into `reported` (not passed) with its reason and leaves a failing one as
// it is. Owner rulings: D2-07 lead criterion cap, D2-08/D2-12 boundary-limited, D2-17 not evidence, D2-13/D2-16 γ
// against NeqSim (class A from xwrite/bands.json at the pin, every γ state compared, the check file linked to this
// receipt by its sha256: SE-R03), D2-15 the HY-4 switch crossing; D2-14's flags and direction-only result as notes;
// RC-53/RC-14: D2-63's boundary-limited items as notes, RC-14's end rule only at the owner's n (D2-65).
import { rc14FallScans } from '../kernel/case/rc14.ts'
import type { RegisterRow } from '../scenario/field-rules/register.ts'
import type { CaseReceipt, GammaComparisons } from './receipt.ts'
import type { ReferenceLookup } from './references.ts'
import { compare, type CaseResult, type KeyStatus, type KeyVerdict } from './rules.ts'

const passes = (status: KeyStatus): boolean => status === 'green' || status === 'green-ref'
const place = (e: { readonly element?: string | undefined; readonly fieldLifePoint?: string | undefined }): string => `${e.element ?? '(case)'}@${e.fieldLifePoint ?? '-'}`

/** The γ check the gate applies (SE-R03): class A of bands.json at the pin, the comparisons (from gamma-check.json beside
 * the receipt, or inline), why they are missing, and the receipt's own sha256 a check file must name. */
export interface GammaCheck { readonly classA: number; readonly comparisons?: GammaComparisons | undefined; readonly problem?: string | undefined; readonly receiptSha256?: string | undefined }

/** What refuses keys of an S2 receipt, each with the keys it reaches (undefined: every key of the receipt). */
const receiptRefusals = (receipt: CaseReceipt, gamma: GammaCheck): Array<{ readonly reason: string; readonly keys?: ReadonlyArray<string> }> => {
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
  // RC-14 (D2-65): only the owner's n confirms the line's maximum.
  for (const p of receipt.safety?.points ?? []) if (p.end !== undefined && p.end.fallScans !== rc14FallScans) out.push({ reason: `${p.pointId}: end rule over ${p.end.fallScans} scans, not the owner's ${rc14FallScans} (Q-PLAN14-6 (a), D2-65)`, keys: ['rc14LinePeakPressureError_Pa'] })
  return out
}

// spec: model/build-readiness.md#keys-per-gate
/** The S2 rules on a judged case: every gated reference place must be measured even under a gate tolerance; the
 * receipt's refusals (steadiness, γ, HY-4 crossing) and D2-17's not-evidence label (`MP link hydraulics`, SR-01) make a passing key `reported`; the
 * lead criterion caps `green` at `green-ref`; `boundaryLimited` is carried as a display label. */
export const applyS2Rules = (result: CaseResult, receipt: CaseReceipt | undefined, references: ReferenceLookup, gamma: GammaCheck): CaseResult => {
  if (receipt === undefined || result.status === 'stale' || result.status === 'not run') return result
  const compared = gamma.comparisons ?? receipt.gammaComparisons
  const refusals = receiptRefusals(receipt, { ...gamma, comparisons: compared })
  const keys = result.keys.map((verdict): KeyVerdict => {
    const entry = receipt.keys.find(k => k.key === verdict.key)
    if (entry === undefined || entry.status !== 'measured') return verdict
    // SR-01: `MP p held (W2-23)` is boundary-limited only (D2-08, D2-40); `MP link hydraulics (W2-23, D2-17)`, a key
    // reading the link's Δp or the suction pressure through it, is also not evidence (D2-17).
    const held = entry.labels?.includes('MP p held (W2-23)') === true, hydraulics = entry.labels?.includes('MP link hydraulics (W2-23, D2-17)') === true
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

// spec: model/build-readiness.md#keys-per-gate
/** A slice-level count key against its limit in the fence (a `_count` with limit 0 passes only at 0; presence-rule.ts too). */
export const countVerdict = (key: string, limit: unknown, count: number, items: ReadonlyArray<string>): KeyVerdict => {
  if (typeof limit !== 'number') return { key, status: 'red', measured: count, reason: `${key} holds a ${typeof limit}, not a number` }
  const verdict = compare(key, count, limit, 'gate', 'green')
  return { key, tolerance: { source: 'gate', value: limit }, measured: count, ...verdict, ...(items.length > 0 ? { reason: [verdict.reason, items.join('; ')].filter(Boolean).join(': ') } : {}) }
}

// spec: model/build-readiness.md#keys-per-gate
/** The op01-s2-gates performance keys from the RC-47 receipt (case-RC-47 fix; CDR Performance budget): integratorBudget is
 * the run-phase figure (advance(60) CPU per simulated second, SE-R07), red above the budget, halted above 2x, never
 * unjudged; realtimeFactor and paceFloor are absent with the measurement condition a headless receipt does not meet. */
export const performanceBudget = (limit: (key: string) => unknown, rc47: CaseReceipt | undefined): KeyVerdict[] => {
  const key = 'integratorBudget_cpu_s_per_s', budget = limit(key), figure = rc47?.perf.integratorBudget_cpu_s_per_s
  const basis = `run-phase CPU per simulated second (advance(60) timed alone, logic scans included); per point ${(rc47?.perf.phases ?? []).filter(p => p.phase === 'run' && p.simulated_s > 0).map(p => `${p.pointId} ${p.cpu_s / p.simulated_s}`).join(', ')}`
  const integrator: KeyVerdict = figure === undefined && typeof budget === 'number'
    ? { key, status: 'absent', tolerance: { source: 'gate', value: budget }, reason: rc47 === undefined ? 'RC-47 receipt absent' : 'the RC-47 receipt has no run phase (no point ran)' }
    : countVerdict(key, budget, figure ?? Number.NaN, [basis])
  return [integrator,
    { key: 'realtimeFactor_sim_s_per_wall_s', status: 'absent', reason: 'measurement condition not met: the factor is the full model at maximum pace over the busiest case with every scan event and the sequence write checks included (CDR Performance budget); the RC-47 receipt is a steady 60 s run and records no wall time of the run phase alone' },
    { key: 'paceFloor_sim_s_per_wall_s', status: 'absent', reason: 'measurement condition not met: the floor is the achieved pace over each 10 s of wall time while a task with a time available is active, maximum pace off (CDR Performance budget); a headless receipt runs at maximum pace' }]
}
export interface TemplateCase { readonly caseId?: string; readonly status: string }

// spec: model/build-readiness.md#keys-per-gate
/** templateRangeEndCasesNotPassed_count: each `run-in-s2` template case counts unless its own keys pass and every
 * RC-47 key passes with an element at its point within the key's gate tolerance (absent counts as not passed). */
export const templateRangeEndCasesNotPassed = (limit: unknown, templateCases: ReadonlyArray<TemplateCase>, results: ReadonlyArray<CaseResult>, rc47: CaseReceipt | undefined): KeyVerdict => {
  const closure = results.find(r => r.caseId === 'RC-47')
  const notPassed = templateCases.filter(t => t.status === 'run-in-s2').flatMap(t => {
    const own = results.find(r => r.caseId === t.caseId)
    const why = [
      ...(own === undefined || own.keys.length === 0 ? [`${own?.status ?? 'not run'}`] : own.keys.filter(k => !passes(k.status)).map(k => `${k.key} ${k.status}`)),
      ...(closure === undefined || closure.keys.length === 0 ? [`RC-47 ${closure?.status ?? 'not run'}`] : closure.keys.flatMap(k => {
        if (!passes(k.status)) return [`${k.key} ${k.status}`]
        const entry = rc47?.keys.find(e => e.key === k.key)
        const at = entry?.status === 'measured' ? entry.elements.filter(e => e.fieldLifePoint === t.caseId) : []
        if (at.length === 0) return [`${k.key} absent at ${t.caseId}`]
        const tol = k.tolerance?.value
        return tol === undefined ? [] : at.filter(e => !(e.error <= tol)).map(e => `${k.key} ${place(e)} ${e.error} > ${tol}`)
      })),
    ]
    return why.length === 0 ? [] : [`${t.caseId}: ${why.join(', ')}`]
  })
  return countVerdict('templateRangeEndCasesNotPassed_count', limit, notPassed.length, notPassed)
}

// spec: model/build-readiness.md#keys-per-gate
/** Outcome per test name of a `bun test --reporter=junit` file: passed only with no failure, error or skip inside. */
export const junitOutcomes = (xml: string): ReadonlyMap<string, boolean> => {
  const unescape = (text: string) => text.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  const outcomes = new Map<string, boolean>()
  for (const match of xml.matchAll(/<testcase\b(?<attributes>[^>]*?)(\/>|>(?<body>[\s\S]*?)<\/testcase>)/g)) {
    const name = /\bname="(?<name>[^"]*)"/.exec(match.groups!.attributes!)
    if (name === null) continue
    const body = match.groups!.body
    const passed = body === undefined || !/<(failure|error|skipped)\b/.test(body)
    const id = unescape(name.groups!.name!)
    outcomes.set(id, (outcomes.get(id) ?? true) && passed)
  }
  return outcomes
}

// spec: model/build-readiness.md#keys-per-gate
/** assemblyRefusalUntested_count: register rows with a stated limit whose inside or outside test ids did not pass in the
 * pack's own test run (a missing id counts as not passed). Never read from the reference predicate. */
export const assemblyRefusalUntested = (limit: unknown, register: ReadonlyArray<RegisterRow>, outcomes: ReadonlyMap<string, boolean>): KeyVerdict => {
  const untested = register.filter(row => row.limitStated === true).flatMap(row => {
    const failed = [...row.inside, ...row.outside].filter(id => outcomes.get(id) !== true)
    return failed.length === 0 && row.inside.length > 0 && row.outside.length > 0 ? [] : [`${row.code}${row.scope === undefined ? '' : ` (${row.scope})`}: ${failed.length === 0 ? 'no inside or no outside test' : failed.join(', ')}`]
  })
  return countVerdict('assemblyRefusalUntested_count', limit, untested.length, untested)
}
