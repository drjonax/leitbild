// propertyPhasePresenceMismatch_count, the S2 slice count (mismatch-rule, LB; owner D2-39): counted the page's way from
// presence-check.json, the generating-model re-flash of RC-47's logged states (calc/presence-check-s2-run/presence_check.py),
// linked to the receipt by its sha256 as the γ check is (SE-R03). The runtime corner log (D2-27/D2-30) is a note only.
import type { CaseReceipt, PresenceCheck } from './receipt.ts'
import type { KeyVerdict } from './rules.ts'
import { countVerdict } from './s2-rules.ts'

/** The presence check the gate applies (D2-39): presence-check.json beside the receipt, why it is missing, and the
 * receipt's own sha256 the check file must name. */
export interface PresenceCheckInput { readonly check?: PresenceCheck | undefined; readonly problem?: string | undefined; readonly receiptSha256?: string | undefined }

/** D2-27/D2-30 runtime corner log, shown as a diagnostic note (D2-39), never the count. */
const cornerLog = (rc47: CaseReceipt): string | undefined => {
  if (rc47.presenceMismatches === undefined) return undefined
  const states = new Map<string, string[]>()
  for (const m of rc47.presenceMismatches) {
    const at = `${m.volumeId}@${m.pointId} (${m.pressure_Pa} Pa, ${m.temperature_K} K)`
    states.set(at, [...(states.get(at) ?? []), ...m.phases.map(x => `${x.phase} ${x.split} vs corner ${x.table}`)])
  }
  return `diagnostic, not the count (D2-39): the runtime corner log holds ${states.size} state(s)${states.size === 0 ? '' : `: ${[...states].map(([at, phases]) => `${at}: ${phases.join(', ')}`).join('; ')}`}`
}

// spec: model/build-readiness.md#keys-per-gate
/** propertyPhasePresenceMismatch_count (D2-39; phase-properties.md *Phase presence*, *Property gate keys*): the logged
 * states of RC-47 at gating states where one of the split and the generating-model re-flash at the state's exact
 * composition and (p, T) holds a phase present and the other absent (D-8), counted per state; boundary phases are
 * reported, never counted. Read from presence-check.json,
 * linked to the receipt by sha256; every logged state must be checked. Absent without the receipt, its logged states or
 * the check. The runtime corner log is a note. */
export const propertyPhasePresenceMismatch = (limit: unknown, rc47: CaseReceipt | undefined, input: PresenceCheckInput = {}): KeyVerdict => {
  const key = 'propertyPhasePresenceMismatch_count'
  if (rc47 === undefined) return { key, status: 'absent', reason: 'RC-47 receipt absent' }
  const note = cornerLog(rc47)
  const absent = (why: string): KeyVerdict => ({ key, status: 'absent', reason: [why, note].filter(Boolean).join('; ') })
  if (rc47.loggedStates === undefined) return absent('RC-47 receipt carries no loggedStates to re-flash (D2-39; the kernel field in wip/mismatch-rule.md)')
  const { check } = input
  if (check === undefined) return absent(`${rc47.loggedStates.output} not checked: ${input.problem ?? `${rc47.loggedStates.output} absent`} (D2-39)`)
  if (input.receiptSha256 === undefined || check.provenance.receipt.sha256 !== input.receiptSha256) return absent(`${rc47.loggedStates.output} checked another receipt (sha256 ${check.provenance.receipt.sha256}, this one ${input.receiptSha256}) (D2-39)`)
  if (check.case !== rc47.case) return absent(`${rc47.loggedStates.output} is of ${check.case}, not ${rc47.case}`)
  const at = (s: { pointId: string; volumeId: string; familyId: string; pressure_Pa: number; temperature_K: number }) => `${s.volumeId}/${s.familyId}@${s.pointId} (${s.pressure_Pa} Pa, ${s.temperature_K} K)`
  const checked = new Map<string, number>()
  for (const i of check.items) checked.set(at(i), (checked.get(at(i)) ?? 0) + 1)
  const unchecked = rc47.loggedStates.states.filter(s => {
    const n = checked.get(at(s)) ?? 0
    if (n > 0) checked.set(at(s), n - 1)
    return n === 0
  })
  if (unchecked.length > 0) return absent(`logged states not re-flashed: ${unchecked.map(at).join(', ')} (D2-39)`)
  const counted = check.items.filter(i => i.gating && i.mismatch)
  const items = counted.map(i => `${at(i)}: ${i.phases.filter(p => p.mismatch).map(p => `${p.phase} split ${p.split} (β ${p.splitBeta}) vs re-flash ${p.reFlash} (β ${p.reFlashBeta})`).join(', ')}`)
  const verdict = countVerdict(key, limit, counted.length, items)
  const gating = check.items.filter(i => i.gating).length
  const boundary = check.items.filter(i => i.gating && i.boundary.length > 0).length
  const context = `${check.items.length} logged states re-flashed, ${gating} at gating states (${check.gatingRule.rule}), ${boundary} with a phase at boundary (reported, not counted)`
  return { ...verdict, reason: [verdict.reason, context, note].filter(Boolean).join('; ') }
}
