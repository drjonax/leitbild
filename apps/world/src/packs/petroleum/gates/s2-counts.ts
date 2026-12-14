// The S2 slice counts the gate runner computes (LB; split from gates/s2-rules.ts per REL case-rc53-rc14): a count key
// against its fence limit, the performance keys from the RC-47 receipt, templateRangeEndCasesNotPassed_count and
// assemblyRefusalUntested_count from the pack's own junit outcomes.
import type { RegisterRow } from '../scenario/field-rules/register.ts'
import type { CaseReceipt } from './receipt.ts'
import { compare, type CaseResult, type KeyStatus, type KeyVerdict } from './rules.ts'

const passes = (status: KeyStatus): boolean => status === 'green' || status === 'green-ref'
const place = (e: { readonly element?: string | undefined; readonly fieldLifePoint?: string | undefined }): string => `${e.element ?? '(case)'}@${e.fieldLifePoint ?? '-'}`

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
