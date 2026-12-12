import { describe, expect, test } from 'bun:test'
import { caseReceiptSchema, type CaseReceipt, type ReceiptKey } from './receipt.ts'
import { referenceLookup, type ReferenceBlock } from './references.ts'
import { judgeCase, judgeKey, type Fence, type KeyStatus } from './rules.ts'
import { gateMarkdown, gateReport } from './report.ts'

// Fixture fence: contract keys, with the values present at a pretend pin.
const contract = [
  'rc01MassClosureError_fraction', 'rc01MassClosureTolerance_fraction', 'rc01MassRateError_fraction', 'rc01MassRateTolerance_fraction',
  'rc01PressureError_Pa', 'rc01PressureTolerance_Pa', 'rc02EnvelopeError_count', 'rc02EnvelopeTolerance_count',
  'rc03PeakLevelError_m', 'rc03PeakLevelTolerance_m', 'rc04RecycleValveTimingError_s', 'rc04RecycleValveTimingTolerance_s',
  'rc04CheckError_count', 'rc04CheckTolerance_count', 'rc05FinalElementError_count', 'rc05FinalElementTolerance_count',
]
const values: Record<string, unknown> = {
  rc01MassClosureTolerance_fraction: 1e-6,
  rc02EnvelopeTolerance_count: 0,
  rc03PeakLevelTolerance_m: 'about 0.03',
  rc04RecycleValveTimingTolerance_s: true,
  rc04CheckTolerance_count: 0,
}
const fence: Fence = {
  contract: key => contract.includes(key),
  has: key => key in values,
  value: key => values[key],
}

// Fixture reference block: RC-01 mass rate has item tolerances on A, group tolerance on B; context groups never gate.
const block: ReferenceBlock = {
  meta: { keys: { rc01: { type: 'object', class: 'A' }, rc02: { type: 'object', class: 'A' }, rc03: { type: 'object', class: 'A' }, rc04: { type: 'object', class: 'A' }, rc05: { type: 'object', class: 'A' }, rc06: { type: 'object', class: 'A' }, receipts: { type: 'array', class: 'B' }, sources: { type: 'object', class: 'B' }, proposed: { type: 'array', class: 'B' } } },
  require: key => {
    if (key !== 'rc01') return { receipt: 'x', references: [] }
    const tol = (value_si: number) => ({ value_si, unit: '1', kind: 'relative', basis: 'fixture' })
    return {
      receipt: 'rc01-reference-s1',
      references: [
        { measuredKey: 'op01-s1-gates#rc01MassRateError_fraction', role: 'gated', tolerance: tol(0.1), items: [
          { element: 'A', fieldLifePoint: 'plateau', massFlow_kg_per_s: 10, tolerance: tol(0.01) },
          { element: 'B', fieldLifePoint: 'plateau', massFlow_kg_per_s: 5 },
        ] },
        { measuredKey: 'op01-s1-gates#rc01MassRateError_fraction', role: 'context', tolerance: tol(0), items: [{ element: 'C' }] },
        { measuredKey: 'op01-s1-gates#rc01PressureError_Pa', role: 'gated', items: [{ element: 'A', fieldLifePoint: 'plateau' }] },
      ],
    }
  },
}
const refs = referenceLookup(block, 'RC-01', 'op01-s1-gates')
const none = referenceLookup(block, 'RC-04', 'op01-s1-gates')

const measured = (key: string, value: number, elements: Array<{ element: string; error: number; imposed?: boolean }> = []): ReceiptKey =>
  ({ key, status: 'measured', value, elements: elements.map(e => ({ fieldLifePoint: 'plateau', ...e })) })

const rows: Array<[string, string, ReceiptKey | undefined, KeyStatus, string?]> = [
  ['key missing from the fence fails', 'rc09NoSuchError_s', measured('rc09NoSuchError_s', 0), 'red', 'not in the gate fence'],
  ['key missing from the receipt is absent', 'rc01MassClosureError_fraction', undefined, 'absent', 'not in the receipt'],
  ['absent key keeps its reason', 'rc01MassClosureError_fraction', { key: 'rc01MassClosureError_fraction', status: 'absent', reason: 'W-06' }, 'absent', 'W-06'],
  ['green at the gate tolerance', 'rc01MassClosureError_fraction', measured('rc01MassClosureError_fraction', 1e-6), 'green'],
  ['red above the gate tolerance', 'rc01MassClosureError_fraction', measured('rc01MassClosureError_fraction', 1.5e-6), 'red'],
  ['halted above twice the gate tolerance', 'rc01MassClosureError_fraction', measured('rc01MassClosureError_fraction', 2.1e-6), 'halted'],
  ['string tolerance fails', 'rc03PeakLevelError_m', measured('rc03PeakLevelError_m', 0), 'red', 'holds a string'],
  ['boolean tolerance fails', 'rc04RecycleValveTimingError_s', measured('rc04RecycleValveTimingError_s', 0), 'red', 'holds a boolean'],
  ['count with limit 0 passes at exactly 0', 'rc04CheckError_count', measured('rc04CheckError_count', 0), 'green'],
  ['count with limit 0 fails at 1 (red, not halted)', 'rc04CheckError_count', measured('rc04CheckError_count', 1), 'red'],
  ['zero is not a stand-in for an absent tolerance', 'rc05FinalElementError_count', measured('rc05FinalElementError_count', 0), 'reported', 'no gated reference'],
  ['green-ref on item and group tolerances', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0.09, [{ element: 'A', error: 0.01 }, { element: 'B', error: 0.09 }]), 'green-ref'],
  ['item tolerance wins over the group', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0.015, [{ element: 'A', error: 0.015 }, { element: 'B', error: 0 }]), 'red', 'A@plateau'],
  ['halted at more than 2x an item tolerance', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0.03, [{ element: 'A', error: 0.03 }, { element: 'B', error: 0 }]), 'halted'],
  ['a gated reference element not measured is absent', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0, [{ element: 'A', error: 0 }]), 'absent', 'B@plateau'],
  ['context group never gates', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0, [{ element: 'A', error: 0 }, { element: 'B', error: 0 }, { element: 'C', error: 1 }]), 'reported', 'C@plateau'],
  ['reference item without tolerance is reported', 'rc01PressureError_Pa', measured('rc01PressureError_Pa', 1, [{ element: 'A', error: 1 }]), 'reported', 'no reference tolerance'],
  ['imposed element makes the key reported', 'rc01MassRateError_fraction', measured('rc01MassRateError_fraction', 0, [{ element: 'A', error: 0, imposed: true }, { element: 'B', error: 0 }]), 'reported', 'imposed'],
  ['imposed beats a gate tolerance', 'rc01MassClosureError_fraction', measured('rc01MassClosureError_fraction', 0, [{ element: 'A', error: 0, imposed: true }]), 'reported', 'imposed'],
  ['negative error fails', 'rc01MassClosureError_fraction', measured('rc01MassClosureError_fraction', -1e-9), 'red', 'negative'],
]

describe('judgeKey', () => {
  test.each(rows.map(([name, key, entry, status, reason]) => ({ name, key, entry, status, reason })))('$name', ({ key, entry, status, reason }) => {
    const lookup = key.startsWith('rc01') ? refs : none
    const result = judgeKey(fence, lookup, key, entry)
    expect(result.status).toBe(status)
    if (typeof reason === 'string') expect(result.reason).toContain(reason)
    if (status === 'halted') expect(result.decision).toContain('owner decision')
  })
})

const pin = 'c'.repeat(40)
const pageSha = 'a'.repeat(64)
const receipt = (over: Partial<CaseReceipt> = {}): CaseReceipt => caseReceiptSchema.parse({
  case: 'RC-01', pin, leitbild: { commit: 'abcdef1' }, fidelity: 'F0',
  consumedPages: [{ page: 'model/reference-cases.md', sha256: pageSha }],
  commands: [{ t_s: 10, actor: 'operator', command: 'write', input: { tag: '20PIC1001' } }],
  keys: [measured('rc01MassClosureError_fraction', 0)],
  perf: { simulated_s: 600, wall_s: 4, cpu_s: 4, scans: 6000, restarts: 0 },
  ...over,
})
const run = { pin, commit: 'abcdef1234567', pageSha256: () => pageSha }

describe('judgeCase', () => {
  const keys = ['rc01MassClosureError_fraction', 'rc01MassRateError_fraction']
  test.each([
    ['fresh', receipt(), run, 'judged'],
    ['stale by pin', receipt({ pin: 'd'.repeat(40) }), run, 'stale'],
    ['stale by commit', receipt({ leitbild: { commit: '1234567' } }), run, 'stale'],
    ['stale by page sha256', receipt(), { ...run, pageSha256: () => 'b'.repeat(64) }, 'stale'],
  ] as const)('%s', (_name, r, under, status) => {
    const result = judgeCase(fence, refs, 'RC-01', keys, r, under)
    expect(result.status).toBe(status)
    if (status === 'stale') expect(result.keys.every(k => k.status === 'stale')).toBe(true)
    else expect(result.keys.map(k => k.status)).toEqual(['green', 'absent'])
  })

  test('no receipt is not run; a halted key halts the case and names the decision', () => {
    expect(judgeCase(fence, refs, 'RC-01', keys, undefined, run).status).toBe('not run')
    const halted = judgeCase(fence, refs, 'RC-01', keys, receipt({ keys: [measured('rc01MassClosureError_fraction', 1)] }), run)
    expect(halted.status).toBe('halted')
    expect(halted.reasons[0]).toContain('rc01MassClosureError_fraction')
  })

  test('the report counts statuses and flags proposed references', () => {
    const report = gateReport('S1', pin, 'abcdef1', ['rc01'], [{ receipt: 'calc/rc01-s1-run/receipt.json', ...judgeCase(fence, refs, 'RC-01', keys, receipt(), run) }, { caseId: 'RC-02', status: 'not run', reasons: [], keys: [] }])
    expect(report.counts).toMatchObject({ green: 1, absent: 1, 'not run': 1 })
    expect(gateMarkdown(report)).toContain('lists rc01 as proposed')
  })
})
