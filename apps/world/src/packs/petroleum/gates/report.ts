// gate.md (one row per key, counts at the top) and the same data as JSON for the build-readiness ledger.
import type { CaseResult, KeyVerdict } from './rules.ts'

export interface GateReport {
  readonly slice: string
  readonly pin: string
  readonly commit: string
  readonly counts: Readonly<Record<string, number>>
  /** Reference-output keys still listed as proposed: proposedValuesInUse_count stays red at a stage exit. */
  readonly proposedReferences: ReadonlyArray<string>
  readonly cases: ReadonlyArray<CaseResult & { readonly receipt?: string }>
}

const order = ['green', 'green-ref', 'red', 'absent', 'reported', 'stale', 'halted'] as const

// spec: model/build-readiness.md#keys-per-gate
export const gateReport = (slice: string, pin: string, commit: string, proposed: ReadonlyArray<string>, cases: GateReport['cases']): GateReport => {
  const counts: Record<string, number> = Object.fromEntries(order.map(s => [s, 0]))
  for (const c of cases) for (const k of c.keys) counts[k.status] = (counts[k.status] ?? 0) + 1
  counts['not run'] = cases.filter(c => c.status === 'not run').length
  counts['invalid'] = cases.filter(c => c.status === 'invalid').length
  return { slice, pin, commit, counts, proposedReferences: [...proposed], cases }
}

const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ')
const limit = (k: KeyVerdict): string =>
  k.tolerance === undefined ? '—' : k.tolerance.source === 'gate' ? `${k.tolerance.value} (gate)` : 'per item (reference)'

// spec: model/build-readiness.md#keys-per-gate
export const gateMarkdown = (report: GateReport): string => {
  const lines = [
    `# Gate ${report.slice}`,
    '',
    `Pin \`${report.pin}\`, Leitbild commit \`${report.commit}\`.`,
    '',
    order.map(s => `${s} ${report.counts[s]}`).join(' · ') + ` · cases not run ${report.counts['not run']} · invalid receipts ${report.counts['invalid']}`,
    '',
  ]
  if (report.proposedReferences.length > 0) {
    lines.push(`**Proposed:** op01-rc-reference-outputs lists ${report.proposedReferences.join(', ')} as proposed; proposedValuesInUse_count stays red at a stage exit.`, '')
  }
  for (const c of report.cases) {
    lines.push(`## ${c.caseId}: ${c.status}`, '')
    for (const reason of c.reasons) lines.push(`- ${cell(reason)}`)
    if (c.reasons.length > 0) lines.push('')
    if (c.keys.length === 0) continue
    lines.push('| Key | Tolerance | Measured | Status | Receipt |', '| --- | --- | --- | --- | --- |')
    for (const k of c.keys) {
      lines.push(`| \`${k.key}\` | ${limit(k)} | ${k.measured ?? '—'} | ${k.status} | ${cell([c.receipt, k.reason].filter(Boolean).join(': '))} |`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
