// The case receipt a case runner writes to petroKB calc/<rc>-<slice>-run/receipt.json and the gate runner reads.
import { z } from 'zod'

const sha = z.string().regex(/^[0-9a-f]{40}$/)
const finite = z.number().finite()
const commitId = z.string().regex(/^[0-9a-f]{7,40}$/)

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
  /** S2: the interim forms the key's value passed through, per key (SE-R01; labels). `MP p held (W2-23)` (D2-17, D2-40):
   * boundary-limited, a display label only. `MP link hydraulics (W2-23, D2-17)`: the key reads the link's Δp across
   * 20XV2004/20NRV2001 or the suction pressure through it: not evidence (reported, never passed) (SR-01). D2-66's
   * `MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)`: boundary-limited, as `MP p held (W2-23)`. */
  labels: z.array(z.enum(['derived γ (W2-05)', 'held-drop (W-17)', 'direction-only (W2-16)', 'zero-gas bound (CDR Field closure item 4)', 'MP p held (W2-23)', 'MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)', 'MP link hydraulics (W2-23, D2-17)', 'reference-referenced (W-17, W2-26)',
    // interfaces-rc53 (RC-53, RC-14): display labels, not status changes.
    'on-off without C (Q-PLAN53-4)', 'fail-high at rangeHigh_si (Q-PLAN53-3)', 'T90 not modelled (logged)', 'final element at F0 (logic only)', 'bound reference (W2-39, CR-51)',
    'rf1 start with inflow (Q-PLAN53-2; departs from the case text "line shut in"; conservative for the MP rise)'])).optional(),
}).strict()

/** S2, D2-07: how steadiness was judged (kernel/network/init-f2.ts `SteadinessRecord`). */
export const steadinessSchema = z.discriminatedUnion('method', [
  z.object({
    label: z.literal('lead criterion (W2-01)'), method: z.literal('steady-solve'), newtonTolerance: finite, maxScaledResidual: finite, iterations: z.number().int().nonnegative(), steady: z.boolean(),
    /** RC-47: the run with scan and loops live before the solve; its largest relative change is logged, not judged. */
    preRun: z.object({ duration_s: finite.nonnegative(), maxRelativeChange: finite }).strict().optional(),
  }).strict(),
  /** RC-52 (D2-41, SR-08): the window judged (`start_s` to `end_s` after the step, up to `cap_s`) over `scope`; each loop's
   * band with its source. */
  z.object({
    label: z.literal('lead criterion (W2-01)'), method: z.literal('window'), scope: z.string().min(1), window_s: finite, start_s: finite.nonnegative(), end_s: finite.nonnegative(), cap_s: finite.positive(),
    relativeChangeLimit: finite, maxRelativeChange: finite, loops: z.array(z.object({ loopTag: z.string().min(1), inBand: z.boolean(), band: finite, source: z.string().min(1) }).strict()), steady: z.boolean(),
  }).strict(),
])

/** S2, D2-13 (OQ-1): derived γ against NeqSim (the outside reference, `check-gamma` in the case run) at the RC-47 choke
 * and valve states. A miss (`pass: false`) is raised: the keys it affects (`affects`, else every key of the receipt)
 * are not passed, with the reason (gates unit). Written by calc/rc47-s2-run/gamma_check.py as gamma-check.json in the
 * receipt folder (D2-13: output in the receipt folder); a receipt may also carry it inline. */
export const gammaComparisonsSchema = z.object({
  label: z.literal('derived γ (W2-05)'),
  reference: z.object({ tool: z.literal('NeqSim'), version: z.string().min(1), output: z.string().min(1) }).strict(),
  /** Relative tolerance and its source: class A of xwrite/bands.json, 0.01 (owner D2-16, superseding SE's class B). */
  tolerance: z.object({ rel: finite.positive(), source: z.string().min(1) }).strict(),
  /** The bound applied before the comparison: c_v > 0, c_p > c_v, γ ≤ upper (blocks/property-derivation-basis.ts). */
  upperBound: z.object({ value: finite, source: z.string().min(1) }).strict(),
  items: z.array(z.object({
    site: z.string().min(1), pointId: z.string().min(1), volumeId: z.string().min(1),
    /** `reference` and `relativeError` are null only when NeqSim formed no value (`note` says why); the item then fails. */
    pressure_Pa: finite, temperature_K: finite, derived: finite, reference: finite.nullable(), relativeError: finite.nullable(), pass: z.boolean(),
    /** Gate keys the miss affects; left out, every key of the receipt (interfaces §8). */
    affects: z.array(z.string().min(1)).optional(),
    /** Why `reference` could not be formed (e.g. no gas phase in the NeqSim flash): the item then fails. */
    note: z.string().min(1).optional(),
  }).strict()).min(1),
  /** D2-16: the worst γ error per point, pass or fail. */
  worstByPoint: z.array(z.object({ pointId: z.string().min(1), site: z.string().min(1), relativeError: finite.nullable() }).strict()).optional(),
  /** How the check ran (script and generating-model hashes, interpreter, NeqSim jar); not judged. */
  provenance: z.record(z.string(), z.unknown()).optional(),
}).strict()

/** S2, D2-13: the gas-phase states the kernel derived γ at (CG chokes, 20PV5001, the MP link), for the `check-gamma`
 * step: composition over op01-fluid-basis#components, the derived value and the bound applied. */
const gammaStates = z.object({
  label: z.literal('derived γ (W2-05)'),
  components: z.array(z.string().min(1)).min(1),
  upperBound: z.object({ value: finite, source: z.string().min(1) }).strict(),
  /** The output the check writes beside the receipt. */
  output: z.literal('gamma-check.json'),
  states: z.array(z.object({
    site: z.string().min(1), pointId: z.string().min(1), volumeId: z.string().min(1), pressure_Pa: finite.positive(), temperature_K: finite.positive(),
    moleFraction_mol_per_mol: z.array(finite.nonnegative()).min(1), derived: finite, derivedMassRoute: finite.optional(), affects: z.array(z.string().min(1)).optional(),
  }).strict()).min(1),
}).strict()

/** S2, D2-15: each multiphase link's gas mass fraction over the case and every crossing of the HY-4 switch (the
 * kernel's `hy4GasMassFractionSwitch`); a crossing during a case flags its result, not accepted. */
const gasFractionSwitch = z.object({
  threshold: finite, source: z.string().min(1),
  links: z.array(z.object({
    linkId: z.string().min(1), pointId: z.string().min(1), minimum: finite, maximum: finite,
    crossings: z.array(z.object({ step: z.number().int().nonnegative(), t_s: finite }).strict()),
  }).strict()),
}).strict()

/** D2-14: the owner's figure, quoted as such; the case runner flags openings above it. */
export const openingFlagAbove = { fraction: 0.9, source: 'owner D2-14 ("about 90 % open")' } as const // xbuild:literal owner D2-14 figure, quoted

/** S2, D2-14 (OQ-2): 20PV5001's opening at every RC-47 state, flagged above the owner's "about 90 %". */
const openings = z.object({
  valveTag: z.string().min(1),
  /** The owner's figure, quoted as such (D2-14). */
  flagAbove: z.object({ fraction: z.literal(openingFlagAbove.fraction), source: z.literal(openingFlagAbove.source) }).strict(),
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

/** S2, D2-27/D2-30: every distinct runtime state (point, volume, p, T) where a split phase's D-8 class and the table
 * disagree, with its phases; the gate counts states. */
const presenceMismatch = z.object({
  pointId: z.string().min(1), volumeId: z.string().min(1), pressure_Pa: finite, temperature_K: finite,
  phases: z.array(z.object({ phase: z.enum(['gas', 'oil', 'aqueous']), split: z.enum(['present', 'absent']), table: z.enum(['present', 'absent']), beta: finite }).strict()).min(1),
  evaluations: z.number().int().positive().optional(),
}).strict()

const tablePhase = z.enum(['gas', 'oil', 'aqueous'])
/** S2, D2-39: every logged runtime state of the run (point, volume, the face family the split was read on, p, T, exact
 * composition over `components`, ions included) with the split's β per phase of its K-set (`removed`: D-8 absent at
 * that β, kept in the balances, D2-70; the key keeps its name from D2-27); `sampledAt_s`, a window-boundary sample (Q-LOGSCOPE interim (a), the rule in `scope`).
 * calc/presence-check-s2-run/presence_check.py re-flashes each with the generating model into `output`. */
export const loggedStatesSchema = z.object({
  label: z.literal('logged runtime states (D2-39)'),
  components: z.array(z.string().min(1)).min(1),
  output: z.literal('presence-check.json'),
  scope: z.object({ label: z.literal('logged-state scope (Q-LOGSCOPE)'), rule: z.string().min(1) }).strict().optional(),
  states: z.array(z.object({
    pointId: z.string().min(1), volumeId: z.string().min(1), familyId: z.string().min(1),
    pressure_Pa: finite.positive(), temperature_K: finite.positive(), moleFraction_mol_per_mol: z.array(finite).min(1),
    split: z.array(z.object({ phase: tablePhase, beta: finite, removed: z.literal(true).optional() }).strict()).min(1),
    evaluations: z.number().int().positive(), sampledAt_s: finite.nonnegative().optional(),
  }).strict()).min(1),
}).strict()

const d8Class = z.enum(['present', 'boundary', 'absent'])
/** S2, D2-39: presence-check.json beside the receipt (calc/presence-check-s2-run/presence_check.py): per logged state,
 * whether it is a gating state, the split's and the generating-model re-flash's D-8 class per phase, and whether one is
 * present and the other absent; linked to the receipt by its sha256 (`provenance.receipt.sha256`). */
export const presenceCheckSchema = z.object({
  label: z.literal('presence check (D2-39)'),
  case: z.string().regex(/^RC-\d\d$/),
  gatingRule: z.object({ page: z.string().min(1), rule: z.string().min(1), gatedCases: z.array(z.string()) }).strict(),
  items: z.array(z.object({
    pointId: z.string().min(1), volumeId: z.string().min(1), familyId: z.string().min(1), pressure_Pa: finite, temperature_K: finite,
    gating: z.boolean(),
    phases: z.array(z.object({ phase: tablePhase, split: d8Class, splitBeta: finite, reFlash: d8Class, reFlashBeta: finite, mismatch: z.boolean() }).strict()).length(tablePhase.options.length),
    mismatch: z.boolean(),
    boundary: z.array(tablePhase),
  }).strict()),
  mismatchStates_count: z.number().int().nonnegative(),
  mismatchPhases_count: z.number().int().nonnegative(),
  provenance: z.object({ receipt: z.object({ path: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict() }).passthrough(),
}).strict()
export type PresenceCheck = z.output<typeof presenceCheckSchema>

/** S2, D2-31: per point and HY-4 link, the branch held through init's start integration and the gas mass fraction
 * range there (an excursion across 0.8 is recorded, not flagged: the case and steady solve apply the switch). */
const startIntegration = z.object({
  label: z.literal('D2-31: HY-4 branch held at t = 0 in the start integration'),
  links: z.array(z.object({ pointId: z.string().min(1), linkId: z.string().min(1), branch: z.enum(['iec-gas-capped', 'hy4-hem-subcritical']), minimum: finite, maximum: finite, crossedSwitch: z.boolean() }).strict()),
}).strict()

/** S2, D2-29 (SE-R06): the F0 train's implied heat per node and point; a node reading a validity-event stream is marked. */
const impliedHeat = z.object({ label: z.literal('D2-29: F0 held-temperature implied heat per node'), nodes: z.array(z.union([
  z.object({ pointId: z.string().min(1), nodeId: z.string().min(1), W: finite }).strict(),
  z.object({ pointId: z.string().min(1), nodeId: z.string().min(1), status: z.literal('validity event, not evaluated'), streamId: z.string().min(1), reads: z.enum(['outlet', 'inflow']), reasonId: z.string().min(1), detail: z.string().min(1), pressure_Pa: finite, temperature_K: finite }).strict(),
])) }).strict()
/** S2, rc48/49/50CheckError_count (SE-R02): the three clauses of the key note at one template range end. */
const rangeEnd = z.object({ templateCase: z.string().min(1), parameter: z.string().min(1), end: z.enum(['min', 'max']), value: finite,
  instantiation: z.object({ refused: z.boolean(), codes: z.array(z.string()), warnings: z.array(z.string()), expectedWarnings: z.array(z.string()) }).strict(),
  tests: z.array(z.object({ test: z.string().min(1), kind: z.enum(['inside', 'outside']), passed: z.boolean(), packTest: z.string().min(1).optional() }).strict()),
  steadyRun: z.object({ receiptSha256: z.string().regex(/^[0-9a-f]{64}$/), commit: commitId, steady: z.boolean() }).strict().optional(),
}).strict()

const boundaryNode = z.object({
  volumeId: z.enum(['OP01.S.20VA002', 'OP01.S.27VG001']),
  reason: z.enum(['flow across the F0 boundary at 20VA002', 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)']),
}).strict()

const startResidual = z.object({
  maxScaled: finite,
  iterations: z.number().int().nonnegative(),
  worst: z.array(z.object({ owner: z.string().min(1), scaled: finite }).strict()),
  hotReferenceCheck: z.array(z.object({ element: z.string().min(1), relativeError: finite }).strict()),
}).strict()

/** interfaces-rc53: the safety record of RC-53 and RC-14 per point (kernel/logic/safety-node.ts `SafetyNodeRecord` as
 * it is, levels.ts records); the on-off valve records are log only (their instants are in `finalElements`). The gate's
 * s2-rules re-check end states from it. */
const latch = z.object({ tag: z.string().min(1), kind: z.enum(['LB', 'SB']), latched: z.boolean(), at_s: finite.optional(), firstOut: z.array(z.string().min(1)), activatedBy: z.string().min(1).optional() }).strict()
const finalElement = z.object({ tag: z.string().min(1), action: z.enum(['close', 'trip', 'stop', 'abort-sequence', 'none']), commanded_s: finite.optional(), element: z.enum(['on-off', 'heater', 'logic-only']), closed_s: finite.optional(), xgl_s: finite.optional(), label: z.literal('final element at F0 (logic only)').optional() }).strict()
const safetyNode = z.object({
  nodeId: z.string().min(1), scanPeriod_s: finite.positive(), latches: z.array(latch), finalElements: z.array(finalElement),
  notEvaluated: z.array(z.object({ causeId: z.string().min(1), label: z.string().min(1), reason: z.string().min(1), boundaryLimited: z.literal(true).optional(), limits: z.array(z.string().min(1)).optional() }).strict()),
  warnings: z.array(z.object({ causeId: z.string().min(1), label: z.literal('Q-LOGIC (D2-06)'), evaluated: z.literal('MooN on one indication (no channel faults)'), tripped: z.boolean(), at_s: finite.optional() }).strict()),
  received: z.array(z.object({ failureId: z.string().min(1), nodeId: z.string().min(1), lbTag: z.string().min(1), from_s: finite.nonnegative(), label: z.string().min(1) }).strict()),
}).strict()
const safety = z.object({ points: z.array(z.object({
  pointId: z.string().min(1), nodes: z.array(safetyNode).min(1),
  injections: z.array(z.object({ kind: z.enum(['signal-held', 'received-stuck', 'command']), target: z.string().min(1), from_s: finite.nonnegative(), label: z.string().min(1).optional() }).strict()),
  /** RC-14 (D2-65 amended): the end rule, its n, its band (Q-CASE14-2) and what confirmed the maximum (a fall or a
   * plateau within the band); a run cut at the cap (D2-67) has no end and a stop with reasonId `cap`. */
  end: z.object({ rule: z.string().min(1), fallScans: z.number().int().positive().optional(), band: z.object({ kind: z.enum(['relative', 'absolute']), value: finite.positive(), source: z.string().min(1) }).strict().optional(), confirmedBy: z.enum(['fall', 'plateau']).optional(), source: z.string().min(1).optional(), t_s: finite.nonnegative() }).strict().optional(),
}).strict()).min(1) }).strict()

const absent = z.object({
  key: z.string().min(1),
  status: z.literal('absent'),
  reason: z.string().min(1),
}).strict()

export const caseReceiptSchema = z.object({
  case: z.string().regex(/^RC-\d\d$/),
  pin: sha,
  /** SE-R04: `dirty` only on a `--scratch` receipt written from a tree with uncommitted pack code; the gate holds it stale. */
  leitbild: z.object({ commit: commitId, dirty: z.literal(true).optional() }),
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
    /** S2 (F2): Newton iterations and Jacobian refreshes of the implicit integrator, summed over the case's runs. */
    newtonIterations: z.number().int().nonnegative().optional(),
    jacobianRefreshes: z.number().int().nonnegative().optional(),
    /** SE-R07: CPU per phase timed alone; `run` gives integratorBudget_cpu_s_per_s, the whole-point CPU is context. */
    phases: z.array(z.object({ pointId: z.string().min(1), phase: z.enum(['start', 'run', 'steadySolve']), simulated_s: finite.nonnegative(), cpu_s: finite.nonnegative() }).strict()).optional(),
    integratorBudget_cpu_s_per_s: finite.nonnegative().optional(),
  }),
  /** S2, D2-08 and D2-12: present when any key is `boundaryLimited`; one entry per F0 boundary node crossed. */
  boundary: z.object({ fidelity: z.literal('F0'), nodes: z.array(boundaryNode).min(1) }).strict().optional(),
  steadiness: steadinessSchema.optional(),
  /** S2, RC-47 at several points in one receipt: each point's steadiness and start residual (D2-07). */
  points: z.array(z.object({ pointId: z.string().min(1), steadiness: steadinessSchema, start: startResidual, /** Where they differ from the run's `numericalSettings` (RC-48: the whole line). */ settings: z.record(z.string(), finite).optional() }).strict()).optional(),
  /** S2, RC-47: a point a validity event stopped (the case did not run there): the event and the absent keys' reason. */
  /** RC-52 (SR-06): `t_s`, the event's instant after the step; the end's records up to its last completed window stay.
   * D2-54: an unsupported at the line-search floor is a stop with reasonId `unsupported`, its `unit`, `t_s` the last accepted step. */
  stoppedPoints: z.array(z.object({ pointId: z.string().min(1), reasonId: z.string().min(1), volumeId: z.string().min(1).optional(), unit: z.string().min(1).optional(), detail: z.string().min(1), reason: z.string().min(1), t_s: finite.nonnegative().optional() }).strict()).optional(),
  /** RC-52 (D2-56): an end the owner ruled not to run, listed with its ruling; its keys are absent with `reason`. */
  notRunPoints: z.array(z.object({ pointId: z.string().min(1), ruling: z.string().regex(/^D2-\d+$/), reason: z.string().min(1) }).strict()).optional(),
  gammaComparisons: gammaComparisonsSchema.optional(),
  gammaStates: gammaStates.optional(),
  gasFractionSwitch: gasFractionSwitch.optional(),
  openings: z.array(openings).optional(),
  directionOnly: directionOnly.optional(),
  presenceMismatches: z.array(presenceMismatch).optional(),
  loggedStates: loggedStatesSchema.optional(),
  startIntegration: startIntegration.optional(),
  impliedHeat: impliedHeat.optional(),
  rangeEnd: rangeEnd.optional(),
  safety: safety.optional(),
  /** S2, init-f2: the start residual f(y0), never scaled away (`StartResidual`). */
  start: startResidual.optional(),
})

export type CaseReceipt = z.output<typeof caseReceiptSchema>
export type ReceiptKey = CaseReceipt['keys'][number]
export type ReceiptElement = z.output<typeof element>
export type GammaComparisons = z.output<typeof gammaComparisonsSchema>
