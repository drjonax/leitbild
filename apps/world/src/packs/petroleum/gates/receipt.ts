// The case receipt a case runner writes to petroKB calc/<rc>-<slice>-run/receipt.json and the gate runner reads.
import { z } from 'zod'

const sha = z.string().regex(/^[0-9a-f]{40}$/)
const finite = z.number().finite()

const element = z.object({
  /** Stream, system, tag or limit id as op01-rc-reference-outputs names it; left out on a case-wide count. */
  element: z.string().min(1).optional(),
  fieldLifePoint: z.string().min(1).optional(),
  /** The element's error in its reference tolerance's terms: a fraction for a relative one, else the tolerance unit. */
  error: finite,
  /** The element is an input of the run, not solved (it makes the key `reported`). */
  imposed: z.boolean().optional(),
}).strict()

const measured = z.object({
  key: z.string().min(1),
  status: z.literal('measured'),
  /** The gate key's value in the unit its name carries. */
  value: finite,
  elements: z.array(element),
  /** S2, D2-07: a key sampled under the lead's steadiness criterion; the gate caps it at `green-ref`. */
  label: z.literal('lead criterion (W2-01)').optional(),
  /** S2, D2-08: the key reads flow across the F0 boundary at 20VA002; a label, not a status change. The receipt then
   * carries `boundary`. */
  boundaryLimited: z.literal(true).optional(),
}).strict()

/** S2, D2-07: how steadiness was judged (kernel/network/init-f2.ts `SteadinessRecord`). */
const steadiness = z.discriminatedUnion('method', [
  z.object({ label: z.literal('lead criterion (W2-01)'), method: z.literal('steady-solve'), newtonTolerance: finite, maxScaledResidual: finite, iterations: z.number().int().nonnegative(), steady: z.boolean() }).strict(),
  z.object({ label: z.literal('lead criterion (W2-01)'), method: z.literal('window'), window_s: finite, relativeChangeLimit: finite, maxRelativeChange: finite, loops: z.array(z.object({ loopTag: z.string().min(1), inBand: z.boolean() }).strict()), steady: z.boolean() }).strict(),
])

const absent = z.object({
  key: z.string().min(1),
  status: z.literal('absent'),
  reason: z.string().min(1),
}).strict()

export const caseReceiptSchema = z.object({
  case: z.string().regex(/^RC-\d\d$/),
  pin: sha,
  leitbild: z.object({ commit: z.string().regex(/^[0-9a-f]{7,40}$/) }),
  /** Kernel and fidelity label, e.g. "F0". */
  fidelity: z.string().min(1),
  /** Wiki pages the run read, paths under the OP-01 root, with sha256 of the page text at the pin. */
  consumedPages: z.array(z.object({ page: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict()),
  commands: z.array(z.object({
    t_s: finite.nonnegative(),
    actor: z.string().min(1),
    command: z.string().min(1),
    input: z.unknown(),
  }).strict()),
  keys: z.array(z.discriminatedUnion('status', [measured, absent])),
  perf: z.object({
    simulated_s: finite.nonnegative(),
    wall_s: finite.nonnegative(),
    cpu_s: finite.nonnegative(),
    scans: z.number().int().nonnegative(),
    restarts: z.number().int().nonnegative(),
  }),
  /** S2, D2-08: present when any key is `boundaryLimited`. */
  boundary: z.object({ volumeId: z.string().min(1), fidelity: z.literal('F0'), reason: z.literal('flow across the F0 boundary at 20VA002') }).strict().optional(),
  steadiness: steadiness.optional(),
  /** S2, init-f2: the start residual f(y0), never scaled away (`StartResidual`). */
  start: z.object({
    maxScaled: finite,
    iterations: z.number().int().nonnegative(),
    worst: z.array(z.object({ owner: z.string().min(1), scaled: finite }).strict()),
    hotReferenceCheck: z.array(z.object({ element: z.string().min(1), relativeError: finite }).strict()),
  }).strict().optional(),
})

export type CaseReceipt = z.output<typeof caseReceiptSchema>
export type ReceiptKey = CaseReceipt['keys'][number]
export type ReceiptElement = z.output<typeof element>
