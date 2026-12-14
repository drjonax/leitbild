// propertyPhasePresenceMismatch_count, the S2 slice count (mismatch-rule, LB; owner D2-39): counted the page's way from
// presence-check.json, the generating-model re-flash of each gating run's logged states (calc/presence-check-s2-run/
// presence_check.py), linked to its receipt by sha256 as the γ check is (SE-R03). Every judged S2 receipt that logs
// states counts (D2-43, SR-09: RC-47 and RC-52 alike). The runtime corner log (D2-27/D2-30) is a note only.
import type { CaseReceipt, PresenceCheck } from './receipt.ts'
import type { KeyVerdict } from './rules.ts'
import { countVerdict } from './s2-counts.ts'

/** The presence check the gate applies (D2-39): presence-check.json beside the receipt, why it is missing, and the
 * receipt's own sha256 the check file must name. */
export interface PresenceCheckInput { readonly check?: PresenceCheck | undefined; readonly problem?: string | undefined; readonly receiptSha256?: string | undefined }
/** A judged S2 receipt with its presence check. */
export interface PresenceRun { readonly receipt: CaseReceipt; readonly input: PresenceCheckInput }

/** D2-27/D2-30 runtime corner log, shown as a diagnostic note (D2-39), never the count. */
const cornerLog = (receipts: ReadonlyArray<CaseReceipt>): string | undefined => {
  if (receipts.every(r => r.presenceMismatches === undefined)) return undefined
  const states = new Map<string, string[]>()
  for (const r of receipts) for (const m of r.presenceMismatches ?? []) {
    const at = `${m.volumeId}@${m.pointId} (${m.pressure_Pa} Pa, ${m.temperature_K} K)`
    states.set(at, [...(states.get(at) ?? []), ...m.phases.map(x => `${x.phase} ${x.split} vs corner ${x.table}`)])
  }
  return `diagnostic, not the count (D2-39): the runtime corner log holds ${states.size} state(s)${states.size === 0 ? '' : `: ${[...states].map(([at, phases]) => `${at}: ${phases.join(', ')}`).join('; ')}`}`
}
type Place = { pointId: string; volumeId: string; familyId: string; pressure_Pa: number; temperature_K: number }
const at = (s: Place) => `${s.volumeId}/${s.familyId}@${s.pointId} (${s.pressure_Pa} Pa, ${s.temperature_K} K)`

/** Why one run's check cannot be counted, or undefined. */
const problemOf = ({ receipt, input }: PresenceRun): string | undefined => {
  const logged = receipt.loggedStates!, { check } = input, name = `${receipt.case} ${logged.output}`
  if (check === undefined) return `${name} not checked: ${input.problem ?? `${logged.output} absent`} (D2-39)`
  if (input.receiptSha256 === undefined || check.provenance.receipt.sha256 !== input.receiptSha256) return `${name} checked another receipt (sha256 ${check.provenance.receipt.sha256}, this one ${input.receiptSha256}) (D2-39)`
  if (check.case !== receipt.case) return `${name} is of ${check.case}, not ${receipt.case}`
  const checked = new Map<string, number>()
  for (const i of check.items) checked.set(at(i), (checked.get(at(i)) ?? 0) + 1)
  const unchecked = logged.states.filter(s => { const n = checked.get(at(s)) ?? 0; if (n > 0) checked.set(at(s), n - 1); return n === 0 })
  return unchecked.length > 0 ? `${receipt.case} logged states not re-flashed: ${unchecked.map(at).join(', ')} (D2-39)` : undefined
}

// spec: model/build-readiness.md#keys-per-gate
/** propertyPhasePresenceMismatch_count (D2-39, D2-43; phase-properties.md *Phase presence*, *Property gate keys*): the
 * logged states of every judged S2 run that logs them, at gating states, where one of the split and the generating-model
 * re-flash at the state's exact composition and (p, T) holds a phase present and the other absent (D-8), counted per
 * state over the union; boundary phases are reported, never counted. Each run's check is read from its
 * presence-check.json, linked to its receipt by sha256; every logged state must be checked. Absent without the RC-47
 * receipt or its logged states, or when any logging run lacks its check. The runtime corner log is a note. */
export const propertyPhasePresenceMismatch = (limit: unknown, runs: ReadonlyArray<PresenceRun>): KeyVerdict => {
  const key = 'propertyPhasePresenceMismatch_count'
  const rc47 = runs.find(r => r.receipt.case === 'RC-47')
  if (rc47 === undefined) return { key, status: 'absent', reason: 'RC-47 receipt absent' }
  const note = cornerLog(runs.map(r => r.receipt))
  const absent = (why: string): KeyVerdict => ({ key, status: 'absent', reason: [why, note].filter(Boolean).join('; ') })
  if (rc47.receipt.loggedStates === undefined) return absent('RC-47 receipt carries no loggedStates to re-flash (D2-39; the kernel field in wip/mismatch-rule.md)')
  const logging = runs.filter(r => r.receipt.loggedStates !== undefined)
  const problems = logging.flatMap(r => problemOf(r) ?? [])
  if (problems.length > 0) return absent(problems.join('; '))
  const checks = logging.map(r => ({ caseId: r.receipt.case, check: r.input.check! }))
  const counted = checks.flatMap(({ caseId, check }) => check.items.filter(i => i.gating && i.mismatch).map(i => ({ caseId, i })))
  const items = counted.map(({ caseId, i }) => `${caseId} ${at(i)}: ${i.phases.filter(p => p.mismatch).map(p => `${p.phase} split ${p.split} (β ${p.splitBeta}) vs re-flash ${p.reFlash} (β ${p.reFlashBeta})`).join(', ')}`)
  const verdict = countVerdict(key, limit, counted.length, items)
  const all = checks.flatMap(c => c.check.items), gating = all.filter(i => i.gating)
  const context = `${all.length} logged states re-flashed over ${checks.map(c => c.caseId).join(', ')}, ${gating.length} at gating states (${checks[0]!.check.gatingRule.rule}), ${gating.filter(i => i.boundary.length > 0).length} with a phase at boundary (reported, not counted)`
  return { ...verdict, reason: [verdict.reason, context, note].filter(Boolean).join('; ') }
}
