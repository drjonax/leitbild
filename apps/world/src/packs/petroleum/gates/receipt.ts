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
}).strict()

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
})

export type CaseReceipt = z.output<typeof caseReceiptSchema>
export type ReceiptKey = CaseReceipt['keys'][number]
export type ReceiptElement = z.output<typeof element>
