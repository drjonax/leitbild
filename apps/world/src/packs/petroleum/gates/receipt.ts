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
  /** S2, plan-RC-47: the interim forms the key's value passed through (each a label, not a status change). */
  labels: z.array(z.enum(['derived γ (W2-05)', 'held-drop (W-17)', 'direction-only (W2-16)', 'zero-gas bound (CDR Field closure item 4)'])).optional(),
}).strict()

/** S2, D2-07: how steadiness was judged (kernel/network/init-f2.ts `SteadinessRecord`). */
const steadiness = z.discriminatedUnion('method', [
  z.object({
    label: z.literal('lead criterion (W2-01)'), method: z.literal('steady-solve'), newtonTolerance: finite, maxScaledResidual: finite, iterations: z.number().int().nonnegative(), steady: z.boolean(),
    /** RC-47: the run with scan and loops live before the solve; its largest relative change is logged, not judged. */
    preRun: z.object({ duration_s: finite.nonnegative(), maxRelativeChange: finite }).strict().optional(),
  }).strict(),
  z.object({ label: z.literal('lead criterion (W2-01)'), method: z.literal('window'), window_s: finite, relativeChangeLimit: finite, maxRelativeChange: finite, loops: z.array(z.object({ loopTag: z.string().min(1), inBand: z.boolean() }).strict()), steady: z.boolean() }).strict(),
])

/** S2, D2-13 (OQ-1): derived γ against NeqSim (the outside reference, `check-gamma` in the case run) at the RC-47 choke
 * and valve states. A miss (`pass: false`) is raised: no key of the receipt passes (gates unit). */
const gammaComparisons = z.object({
  label: z.literal('derived γ (W2-05)'),
  reference: z.object({ tool: z.literal('NeqSim'), version: z.string().min(1), output: z.string().min(1) }).strict(),
  /** Relative tolerance and its source (SE: class B of xwrite/bands.json, 0.1; γ moves only the solved openings). */
  tolerance: z.object({ rel: finite.positive(), source: z.string().min(1) }).strict(),
  /** The bound applied before the comparison: c_v > 0, c_p > c_v, γ ≤ upper (blocks/property-derivation-basis.ts). */
  upperBound: z.object({ value: finite, source: z.string().min(1) }).strict(),
  items: z.array(z.object({
    site: z.string().min(1), pointId: z.string().min(1), volumeId: z.string().min(1),
    pressure_Pa: finite, temperature_K: finite, derived: finite, reference: finite, relativeError: finite, pass: z.boolean(),
  }).strict()).min(1),
}).strict()

/** S2, D2-14 (OQ-2): 20PV5001's opening at every RC-47 state, flagged above the owner's "about 90 %". */
const openings = z.object({
  valveTag: z.string().min(1),
  /** The owner's figure, quoted as such (D2-14). */
  flagAbove: z.object({ fraction: z.literal(0.9), source: z.literal('owner D2-14 ("about 90 % open")') }).strict(), // xbuild:literal owner D2-14 figure, quoted
  records: z.array(z.object({
    pointId: z.string().min(1), state: z.enum(['start', 'run-max', 'run-min', 'steady']), opening_fraction: finite, flagged: z.boolean(),
  }).strict()),
}).strict()

/** S2, D2-14: the direction-only element for 20NRV5001 per point: its setting, whether reverse flow was blocked, and
 * how many times it switched. */
const directionOnly = z.object({
  valveTag: z.string().min(1),
  label: z.literal('direction-only (W2-16)'),
  setting: z.object({ reopen_Pa: finite.positive(), label: z.literal('xbuild:literal (D2-14 hysteresis)') }).strict(),
  points: z.array(z.object({ pointId: z.string().min(1), reverseFlowBlocked: z.boolean(), switches: z.number().int().nonnegative() }).strict()),
}).strict()

const boundaryNode = z.object({
  volumeId: z.enum(['OP01.S.20VA002', 'OP01.S.27VG001']),
  reason: z.enum(['flow across the F0 boundary at 20VA002', 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)']),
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
  /** S2, D2-08 and D2-12: present when any key is `boundaryLimited`; one entry per F0 boundary node crossed. */
  boundary: z.object({ fidelity: z.literal('F0'), nodes: z.array(boundaryNode).min(1) }).strict().optional(),
  steadiness: steadiness.optional(),
  gammaComparisons: gammaComparisons.optional(),
  openings: z.array(openings).optional(),
  directionOnly: directionOnly.optional(),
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
