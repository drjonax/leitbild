// F2 field integrator (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). One implicit integrator for the
// whole field (owner Q3 (a)): BDF2 at a fixed step on the scan grid (REL: Radau IIA only on a red receipt), Newton on
// the step equation (a banded LU in a reverse Cuthill–McKee order, sparse.ts, brought forward from plan-RC-13 by D2-32; one cached factorisation per BDF order) with a coloured finite-difference Jacobian (columns grouped by the system's sparsity pattern),
// reused across scan restarts and refreshed only when Newton fails, its contraction degrades, or an event
// re-initialises the state (CDR, the requirement on the runtime). Restart rule at every scan and event: y kept, history
// discarded, the first step after it is BDF1. Validity events stop the step (the field keeps its last scan). E-12 is
// counted, not located; at E-2 the scan puts the travel at its stop, and the Jacobian is built anew.
// Each accepted step is handed to the system (`accepted`): the F0 hold and the direction-only check update there
// (interfaces §1, §4), and the field logs presence mismatches only at accepted states (D2-30).
import { crossesZero, fractionToZero, type LinkDrop } from '../equipment/low-drop.ts'
import type { TablePhase } from '../properties/table-reader.ts'
import { assertAmounts, bringBack, createLeftOutLog, decideTraces, substanceSteps, type LeftOutRecord, type SubstanceSlice } from '../properties/traces.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import type { AdvanceReport, IntegratorState, KernelSystem } from './integrator.ts'
import { addEntry, bandOrder, createBandMatrix, factorBanded, solveBanded, type BandMatrix, type BandOrder } from './sparse.ts'

/** Column-compressed sparsity of df/dy: rows touched by column j are rows[columnStart[j] .. columnStart[j+1]). */
export interface JacobianPattern { readonly size: number; readonly columnStart: Int32Array; readonly rows: Int32Array }

/** Structurally orthogonal column groups: one residual evaluation per colour. */
export interface Colouring { readonly colourOf: Int32Array; readonly colours: number }

/** What the implicit integrator needs beyond `KernelSystem`. */
/** What a long step's choice reads: the scans since anything changed, the next step's scans, the last long step's rate,
 * what the logic stood at, and the last distances to the limits. */
interface Calm { scans: number; next: number; rate: Float64Array | undefined; state: string | undefined; distances: { readonly at: number; readonly values: ReadonlyArray<number> } | undefined }
/** What the solver carries over a scan: its matrix (`entries` absent where the next step builds a new one) and the calm. */
export interface SavedIteration { readonly entries: Float64Array | undefined; readonly fresh: boolean; /** Absent in an older state. */ readonly calm?: Calm | undefined }

export interface ImplicitKernelSystem extends KernelSystem {
  readonly pattern: () => JacobianPattern
  /** The component moles in y, per inventory (traces.ts); a system without any has no phase split. */
  readonly substances?: ReadonlyArray<SubstanceSlice> | undefined
  /** Per-row rate scale of f (plan-RC-47 Settings: N rows mol/s, U rows W, W rows kg/s²): a residual row is converged
   * when |r_i| / scale_i is at most the Newton tolerance; the step residual is divided by γ h first (NUM, case-RC-47). */
  readonly scale: () => Float64Array
  /** E-12 donor sides at y, two entries per line face (convective, drift), each +1 or -1; a change between accepted
   * steps is one counted crossing. */
  readonly donorSides: (y: Float64Array) => Int8Array
  /** The links that may reverse, each with its pressure difference at the last derivative evaluation (CR-50). */
  readonly linkDrops?: (() => ReadonlyArray<LinkDrop>) | undefined
  /** TRIAL (`trialRefreshLink`): the state ranges of the two volumes at each link of `linkDrops`, in its order. */
  readonly linkVolumes?: (() => ReadonlyArray<ReadonlyArray<readonly [number, number]>>) | undefined
  /** E-2: valves whose travel stands at a stop at y; a change at a scan refreshes the iteration matrix. */
  readonly endStops: (y: Float64Array) => ReadonlyArray<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }>
  /** An accepted step's end state (t, y), before the next step starts: the per-step hook (SE-04, NUM-02). */
  readonly accepted?: ((t_s: number, y: Float64Array) => void) | undefined
  /** TRIAL (`trialLongStep`): what the logic and the on/off valves stand at after a scan; a changed `state` ends a long step
   * there, and none starts while an on/off valve strokes (`moving`). */
  readonly discrete?: (() => { readonly state: string; readonly moving: boolean }) | undefined
  /** TRIAL (`trialLongStep`): `evaluate` for a scan inside a long step: only what the logic reads. */
  readonly evaluateRead?: ((t_s: number, y: Float64Array) => void) | undefined
  /** TRIAL (`trialLongStep`): every limit the logic reads, with its variable's value at the last `evaluate`. */
  readonly distances?: (() => ReadonlyArray<{ readonly variableId: string; readonly value: number; readonly limit: number }>) | undefined
  /** TRIAL (`trialLongStep`): the step last accepted holds only to (t, y), the scan at which something changed. */
  readonly cut?: ((t_s: number, y: Float64Array) => void) | undefined
  /** The phases present and α^g per volume at the last derivative evaluation (E-1 counts, E-13's minimum over the
   * line cells). Added by NUM in case-RC-47: F2Diagnostics needs them and the system was the only source. */
  readonly phaseState: () => ReadonlyArray<{ readonly volumeId: string; readonly phases: ReadonlyArray<TablePhase>; readonly gasVolumeFraction: number; readonly lineCell: boolean; /** No water phase in the held split. */ readonly dry?: boolean }>
}

/** No default (CDR Unresolved decisions 4 gives no source): plan-RC-47 names each value. */
export interface NewtonSettings {
  readonly tolerance: number
  /** TRIAL (`newton=100`): the limit before it was loosened. A step whose loose solution takes a nearly absent substance
   * below zero is solved again to this one before it is judged. */
  readonly strict?: number | undefined
  readonly maxIterations: number
  /** Mean contraction (r_k / r_0)^(1/k) of the scaled step residual over one Jacobian's iterates (k ≥ 2) above which
   * the Jacobian is refreshed at the iterate (D2-32: on slow convergence, not on a rhythm). */
  readonly contractionLimit: number
}

export interface Bdf2Options {
  readonly scanPeriod_s: number
  /** Fixed steps per scan interval. History is discarded at every scan, so 1 is BDF1 throughout; RC-47 runs 2 (BDF1,
   * then BDF2). 4, the halving diagnostic, is parked with plan-RC-13 (REL). */
  readonly stepsPerScan: 1 | 2
  readonly newton: NewtonSettings
  /** TRIAL, off by default (tools/small-tests.ts `--refresh-link`): where Newton is slow and its worst rows belong to the two
   * volumes at one link, only those volumes' columns are formed again, once a step, before the whole Jacobian is. */
  readonly trialRefreshLink?: boolean | undefined
  /** TRIAL, off by default (tools/small-tests.ts `--step`): in calm stretches one BDF1 step over several scans, up to
   * `maximum_s`. It has one rate, so the state at each scan inside it lies on the line between its ends and holds the
   * step's own balance; the logic scans there every period as always, and the step ends at the first scan that changes
   * anything (alarm, trip, command, valve). A step doubles after a good one. It is halved where Newton fails, or where the
   * change of an inventory's rate over it, times half the step, is above `error_s` seconds of the feed. */
  readonly trialLongStep?: { readonly maximum_s: number; readonly error_s: number; readonly calmScans: number; readonly limitWithin_s: number } | undefined
}

/** TRIAL: a long step's error limit (s of the feed), the scans without a change before one starts, and when no long step is
 * taken for a limit of the logic: a value moving so fast that the time given would cover the distance left to it. */
export const trialLongStepDefaults = { error_s: 0.05, calmScans: 10, limitWithin_s: 10 } as const // xbuild:literal trial settings

/** Convergence diagnostics for the receipt (`diagnostics.integrator`). */
export interface F2Diagnostics {
  readonly bdf1Steps: number
  readonly bdf2Steps: number
  readonly newtonIterations: number
  readonly maxNewtonIterationsPerStep: number
  readonly worstContraction: number
  readonly maxScaledResidual: number
  readonly residualEvaluations: number
  readonly jacobianBuilds: number
  readonly jacobianReuses: number
  /** TRIAL: the rebuilds of one link's columns, beside `jacobianBuilds`. */
  readonly linkRebuilds?: number | undefined
  /** TRIAL: the long steps taken, those ended at a scan inside them, and those done again shorter. */
  readonly longSteps?: { readonly taken: number; readonly cut: number; readonly repeated: number; readonly nearLimit: number } | undefined
  readonly refreshes: { readonly newtonFailed: number; readonly rateDegraded: number; readonly event: number }
  readonly donorSwitches: { readonly convective: number; readonly drift: number }
  /** Newton updates halved because the full update left a law's domain (a validity event or an `unsupported` at the
   * iterate, never at an accepted state, D2-33); the full update is always tried first. */
  readonly dampedIterates: number
  /** Newton updates shortened because the full one carried a link from beyond Δp_reg to the other sign (CR-50). */
  readonly shortenedToZero: number
  /** BDF2 steps whose extrapolated predictor left a law's domain and started from y instead (D2-33; fix-rc52 evidence). */
  readonly predictorFallbacks: number
  /** E-1: β sign changes per volume between accepted steps, counted, not located (a non-zero count in RC-47 is a finding). */
  readonly phaseAppearance: ReadonlyArray<{ readonly volumeId: string; readonly count: number }>
  /** E-13: the smallest α^g over the run's cells; at 0 the `zero-gas bound (CDR Field closure item 4)` applies. */
  readonly minimumGasFraction: number
  /** The substances left out of the phase split over the accepted steps (traces.ts): a log, no gate key. */
  readonly leftOut?: LeftOutRecord | undefined
}

export interface F2AdvanceReport extends AdvanceReport { readonly diagnostics: F2Diagnostics }

/** The field's F2 integrator; not an `Integrator` (F0/F1) because it needs the implicit system. */
export interface F2Integrator {
  readonly id: 'f2-bdf2-scan'
  readonly fidelity: 'F2'
  readonly scanPeriod_s: number
  readonly advance: (system: ImplicitKernelSystem, from_s: number, to_s: number) => F2AdvanceReport
  /** Parked (as F1, RC-40): raises. When built it must carry the reused iteration matrix (CDR, Events point 2). */
  readonly checkpoint: () => IntegratorState
  readonly restore: (saved: IntegratorState) => void
  /** The iteration matrix in use, on its pattern, whether it is new, and the calm stretch so far, so that a restored
   * run takes the same steps. The history is discarded at every scan, so nothing else crosses one. */
  readonly saveState: () => SavedIteration
  readonly loadState: (saved: SavedIteration | undefined) => void
}

/** D2-33 (refining SE-03), one rule for every Newton of the F2 kernel (integrator, init-f2 damped Newton, line start):
 * a trial iterate (line-search trial, damped update, FD probe) that leaves a law's domain, a validity event or an
 * `UnsupportedError` (Δp ≤ 0 at a link, an unbuilt branch), is backtracked and never accepted; at the floor with the
 * refusal standing, that refusal stops the run with its unit named. Any other error is a defect and passes through. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const isDomainRefusal = (error: unknown): error is ValidityEvent | UnsupportedError => error instanceof ValidityEvent || error instanceof UnsupportedError

/** Columns coloured so that no two in a colour share a row (greedy, pattern order); a column not included gets none (−1). */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const colourColumns = (pattern: JacobianPattern, include: (column: number) => boolean = () => true): Colouring => {
  const { size, columnStart, rows } = pattern
  const columnsOfRow: number[][] = Array.from({ length: rows.reduce((top, r) => Math.max(top, r + 1), size) }, () => [])
  for (let j = 0; j < size; j++) for (let k = columnStart[j]!; k < columnStart[j + 1]!; k++) columnsOfRow[rows[k]!]!.push(j)
  const colourOf = new Int32Array(size).fill(-1)
  let colours = 0
  const taken = new Int32Array(size + 1).fill(-1)
  for (let j = 0; j < size; j++) {
    if (!include(j)) continue
    for (let k = columnStart[j]!; k < columnStart[j + 1]!; k++) for (const other of columnsOfRow[rows[k]!]!) if (colourOf[other]! >= 0) taken[colourOf[other]!] = j
    let c = 0
    while (taken[c] === j) c++
    colourOf[j] = c
    colours = Math.max(colours, c + 1)
  }
  return { colourOf, colours }
}

/** Dense LU with partial pivoting, row-major, in place; the pivot rows. A zero pivot is a singular iteration matrix. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const factorDense = (A: Float64Array, n: number): Int32Array => {
  const pivot = new Int32Array(n)
  for (let k = 0; k < n; k++) {
    let p = k
    for (let i = k + 1; i < n; i++) if (Math.abs(A[i * n + k]!) > Math.abs(A[p * n + k]!)) p = i
    pivot[k] = p
    if (!(A[p * n + k]! !== 0)) throw new ValidityEvent('integrator-not-converged', `singular iteration matrix at column ${k}`)
    if (p !== k) for (let j = 0; j < n; j++) { const t = A[k * n + j]!; A[k * n + j] = A[p * n + j]!; A[p * n + j] = t }
    const rowK = A.subarray(k * n, k * n + n)
    for (let i = k + 1; i < n; i++) {
      const l = (A[i * n + k]! /= rowK[k]!)
      if (l === 0) continue
      const rowI = A.subarray(i * n, i * n + n)
      for (let j = k + 1; j < n; j++) rowI[j]! -= l * rowK[j]!
    }
  }
  return pivot
}
/** Solves the factored system in place (b becomes x). */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const solveDense = (A: Float64Array, pivot: Int32Array, b: Float64Array): void => {
  const n = b.length
  for (let k = 0; k < n; k++) { const p = pivot[k]!; if (p !== k) { const t = b[k]!; b[k] = b[p]!; b[p] = t } }
  for (let i = 0; i < n; i++) { let s = b[i]!; for (let j = 0; j < i; j++) s -= A[i * n + j]! * b[j]!; b[i] = s }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]!; for (let j = i + 1; j < n; j++) s -= A[i * n + j]! * b[j]!; b[i] = s / A[i * n + i]! }
}

/** Below this share of its step a probe reads the flash's own digits; such a one keeps its whole step. */
const shortestProbe = 1e-3 // xbuild:literal numerical
/** The least share of a probe that brings a link to zero difference, by the secant. */
const shareToZero = (before: ReadonlyArray<LinkDrop>, after: ReadonlyArray<LinkDrop>): number =>
  Math.min(1, ...before.map(({ drop_Pa: b }, k) => (b !== 0 && Math.sign(after[k]!.drop_Pa) === -Math.sign(b) ? b / (b - after[k]!.drop_Pa) : 1)))

/** Dense ∂f/∂y (row-major, `rows` × n) by coloured forward differences: one evaluation per colour, entries only on
 * the pattern (row indices below `rows`); `stepOf(j)` is column j's increment; `drops` reads the links' differences at
 * the last evaluation. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const colouredJacobian = (rows: number, evaluate: (y: Float64Array, out: Float64Array) => void, y: Float64Array, pattern: JacobianPattern, colouring: Colouring, stepOf: (j: number) => number, drops: () => ReadonlyArray<LinkDrop> = () => []): Float64Array => {
  const n = pattern.size
  const J = new Float64Array(rows * n), f0 = new Float64Array(rows), f1 = new Float64Array(rows), yp = Float64Array.from(y), step = new Float64Array(n)
  evaluate(y, f0)
  const drops0 = drops()
  for (let colour = 0; colour < colouring.colours; colour++) {
    for (let j = 0; j < n; j++) if (colouring.colourOf[j] === colour) { step[j] = stepOf(j); yp[j] = y[j]! + step[j]! }
    // D2-33: a probe that leaves a law's domain is taken on the other side of y (a backward difference for its colour).
    // So is one that carries a link over zero difference: the two slopes differ with the two volumes' fluids, and the
    // solver takes the slope of the side the iterate is on (CR-50). Where no probe behind stays there either (it crosses
    // too, or takes a substance below zero), the forward one goes half the way to zero.
    const turn = () => { for (let j = 0; j < n; j++) if (colouring.colourOf[j] === colour) { step[j] = -step[j]!; yp[j] = y[j]! + step[j]! } }
    let turned = false
    try { evaluate(yp, f1) } catch (error) {
      if (!isDomainRefusal(error)) throw error
      turned = true; turn(); evaluate(yp, f1)
    }
    if (!turned && crossesZero(drops0, drops())) {
      turn()
      let stays = false
      try { evaluate(yp, f1); stays = !crossesZero(drops0, drops()) } catch (error) { if (!isDomainRefusal(error)) throw error }
      if (!stays) {
        turn(); evaluate(yp, f1)
        const part = shareToZero(drops0, drops()) / 2 // xbuild:literal numerical
        if (part >= shortestProbe) {
          for (let j = 0; j < n; j++) if (colouring.colourOf[j] === colour) { step[j] = step[j]! * part; yp[j] = y[j]! + step[j]! }
          evaluate(yp, f1)
        }
      }
    }
    for (let j = 0; j < n; j++) {
      if (colouring.colourOf[j] !== colour) continue
      for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) { const r = pattern.rows[k]!; J[r * n + j] = (f1[r]! - f0[r]!) / step[j]! }
      yp[j] = y[j]!
    }
  }
  return J
}

/** TRIAL (`trialRefreshLink`): the link whose two volumes hold every row of size a tenth of the worst or more. */
const worstLink = (links: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, sizeOf: (row: number) => number, n: number) => {
  let worst = 0
  for (let i = 0; i < n; i++) worst = Math.max(worst, sizeOf(i))
  return links.find(link => { for (let i = 0; i < n; i++) if (sizeOf(i) >= worst / 10 && !link.some(([a, b]) => i >= a && i < b)) return false; return true }) // xbuild:literal numerical, trial
}
/** The smallest fraction of a Newton update tried when the full one leaves a law's domain (numerical setting). */
const minimumIterateDamping = 2 ** -10 // xbuild:literal numerical: iterate damping floor, not a plant value
/** Secants towards zero difference within one update, and how near a secant's own length counts as landed (numerical). */
const maxLandings = 8, landedWithin = 1e-6 // xbuild:literal numerical: not plant values
/** Jacobian refreshes at the iterate within one step before Newton is declared failed (numerical setting). */
const maxRefreshesPerStep = 8 // xbuild:literal numerical: refreshes per step, not a plant value
const gridSlack = 1e-9 // xbuild:literal tolerance in scan periods for floating-point division, not a plant value (as integrator.ts)
// BDF coefficients at a constant step: y_{n+1} = a_0 y_n + a_1 y_{n-1} + γ h f(y_{n+1}).
const bdf1 = { history: [1, 0], gamma: 1 } as const
const bdf2 = { history: [4 / 3, -1 / 3], gamma: 2 / 3 } as const // xbuild:literal BDF2 coefficients (Hairer & Wanner II, III.1)

/** id `f2-bdf2-scan`, fidelity F2. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
// spec: model/operating-equations.md#stiffness-and-integration-of-the-line
export const createBdf2Integrator = (options: Bdf2Options): F2Integrator => {
  const { scanPeriod_s, stepsPerScan, newton } = options
  if (!(scanPeriod_s > 0 && (stepsPerScan === 1 || stepsPerScan === 2) && newton.tolerance > 0 && Number.isInteger(newton.maxIterations) && newton.maxIterations >= 1 && newton.contractionLimit > 0 && newton.contractionLimit < 1)) throw new Error(`unsupported: F2 integrator options ${JSON.stringify(options)}`)
  const shortStep_s = scanPeriod_s / stepsPerScan, long = options.trialLongStep
  const newCalm = (): Calm => ({ scans: 0, next: 2, rate: undefined, state: undefined, distances: undefined }) // xbuild:literal trial: the first long step spans two scans
  const calm = newCalm()
  let cache: { system: ImplicitKernelSystem; colouring: Colouring; pattern: JacobianPattern; band: BandOrder; J?: Float64Array | undefined; lu: Map<number, BandMatrix>; linkColourings: Map<string, Colouring>; fresh: boolean } | undefined
  let loaded: SavedIteration | undefined
  const index = (t_s: number) => Math.floor(t_s / scanPeriod_s + gridSlack)
  return {
    id: 'f2-bdf2-scan', fidelity: 'F2', scanPeriod_s,
    advance: (system, from_s, to_s) => {
      if (system.events !== undefined) unsupported('case-RC-53', 'event location in f2-bdf2-scan (E-2)')
      const n = system.size
      const d = { bdf1Steps: 0, bdf2Steps: 0, newtonIterations: 0, maxNewtonIterationsPerStep: 0, worstContraction: 0, maxScaledResidual: 0, residualEvaluations: 0, jacobianBuilds: 0, jacobianReuses: 0, refreshes: { newtonFailed: 0, rateDegraded: 0, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, dampedIterates: 0, shortenedToZero: 0, predictorFallbacks: 0 }
      let linkRebuilds = 0, h = shortStep_s
      const longSteps = { taken: 0, cut: 0, repeated: 0, nearLimit: 0 }
      const appearance = new Map<string, number>(), phasesOf = new Map<string, string>()
      let minimumGasFraction = Number.POSITIVE_INFINITY
      if (cache?.system !== system) { const pattern = system.pattern(); cache = { system, pattern, colouring: colourColumns(pattern), band: bandOrder(pattern), lu: new Map(), linkColourings: new Map(), fresh: false }; if (loaded?.entries !== undefined) { const { columnStart, rows } = pattern, J = new Float64Array(n * n); if (rows.length !== loaded.entries.length) throw new Error(`unsupported: a saved iteration matrix of ${loaded.entries.length} entries on a pattern of ${rows.length}`); for (let j = 0; j < n; j++) for (let k = columnStart[j]!; k < columnStart[j + 1]!; k++) J[rows[k]! * n + j] = loaded.entries[k]!; cache.J = J; cache.fresh = loaded.fresh; loaded = undefined } }
      const c = cache
      const scale = system.scale(), substances = system.substances ?? [], leftOut = createLeftOutLog()
      const f = (t: number, y: Float64Array, dy: Float64Array) => { d.residualEvaluations++; system.derivative(t, y, dy) }
      // Coloured FD Jacobian at (t, y), kept with the pattern's entries; I − γ h J is factored (banded) only for a γ h
      // in use, once per Jacobian (CDR: refactorised when γ h changes or on a refresh).
      const refresh = (t: number, y: Float64Array) => {
        c.J = colouredJacobian(n, (x, out) => f(t, x, out), y, c.pattern, c.colouring, substanceSteps(substances, y, j => Math.sqrt(Number.EPSILON) * Math.max(Math.abs(y[j]!), h * scale[j]!)), system.linkDrops)
        c.lu.clear()
        c.fresh = true
        d.jacobianBuilds++
      }
      // TRIAL: the columns of one link's volumes at (t, y), the rest of J kept.
      const refreshLink = (t: number, y: Float64Array, link: ReadonlyArray<readonly [number, number]>) => {
        const J = c.J!, key = JSON.stringify(link), within = (j: number) => link.some(([a, b]) => j >= a && j < b)
        const colouring = c.linkColourings.get(key) ?? c.linkColourings.set(key, colourColumns(c.pattern, within)).get(key)!
        const part = colouredJacobian(n, (x, out) => f(t, x, out), y, c.pattern, colouring, substanceSteps(substances, y, j => Math.sqrt(Number.EPSILON) * Math.max(Math.abs(y[j]!), h * scale[j]!)), system.linkDrops)
        for (let j = 0; j < n; j++) if (within(j)) for (let k = c.pattern.columnStart[j]!; k < c.pattern.columnStart[j + 1]!; k++) { const r = c.pattern.rows[k]!; J[r * n + j] = part[r * n + j]! }
        c.lu.clear()
        c.fresh = true
        linkRebuilds++
      }
      const factored = (gamma: number): BandMatrix => {
        const known = c.lu.get(gamma * h)
        if (known !== undefined) return known
        const J = c.J!, A = createBandMatrix(c.band)
        for (let j = 0; j < n; j++) for (let k = c.pattern.columnStart[j]!; k < c.pattern.columnStart[j + 1]!; k++) { const r = c.pattern.rows[k]!; addEntry(A, r, j, -gamma * h * J[r * n + j]!) }
        for (let i = 0; i < n; i++) addEntry(A, i, i, 1)
        factorBanded(A)
        c.lu.set(gamma * h, A)
        return A
      }
      // One step from y (history yPrev for BDF2) to t; returns y_{n+1}.
      let reached = newton.tolerance // TRIAL: `newton.strict` while a step is solved again
      const step = (t: number, y: Float64Array, yPrev: Float64Array | undefined, predictor?: Float64Array, refreshes = maxRefreshesPerStep): Float64Array => {
        const method = yPrev === undefined ? bdf1 : bdf2
        const base = Float64Array.from(y, (v, i) => method.history[0] * v + (yPrev === undefined ? 0 : method.history[1] * yPrev[i]!))
        const G = new Float64Array(n), fy = new Float64Array(n)
        // The iterate carries over a refresh: a fresh Jacobian is formed at the current iterate (full Newton where the
        // simplified one stalls, as at a link with a small drop, where the flow goes as √Δp), up to a labelled cap.
        const x = yPrev === undefined ? Float64Array.from(predictor ?? y) : Float64Array.from(y, (v, i) => 2 * v - yPrev[i]!)
        let refreshedHere = 0, fellBack = false, linkTried = false
        for (;;) {
          if (c.J === undefined) refresh(t, x)
          const lu = factored(method.gamma)
          let first = 0, previous = 0
          let degraded = false, damped = false, overZero = false
          // D2-33: BDF2's extrapolated predictor is a trial iterate; outside a law's domain it falls back to y (accepted).
          try { f(t, x, fy) } catch (error) { if ((yPrev ?? predictor) === undefined || fellBack || !isDomainRefusal(error)) throw error; fellBack = true; d.predictorFallbacks++; x.set(y); f(t, x, fy) }
          for (let k = 0; k <= newton.maxIterations; k++) {
            let size = 0
            for (let i = 0; i < n; i++) { G[i] = x[i]! - base[i]! - method.gamma * h * fy[i]!; size = Math.max(size, Math.abs(G[i]!) / (method.gamma * h * scale[i]!)) }
            if (size <= reached) {
              d.newtonIterations += k; d.maxNewtonIterationsPerStep = Math.max(d.maxNewtonIterationsPerStep, k); d.maxScaledResidual = Math.max(d.maxScaledResidual, size)
              if (c.fresh) c.fresh = false; else d.jacobianReuses++
              return x
            }
            // The last update carried a link over zero difference: the two slopes differ with the two volumes' fluids, and the
            // slope is that of the side the iterate is on (CR-50). Kept from the other side, it sends the iterate back, and
            // the refresh two updates later, on the first side again, never sees the second.
            if (overZero) break
            if (k === 0) first = size; else d.worstContraction = Math.max(d.worstContraction, size / previous)
            previous = size
            // Slow convergence (D2-32): the mean contraction of the scaled step residual (the norm the tolerance tests)
            // since this Jacobian's first iterate, (r_k / r_0)^(1/k), above the limit from the second update on. One
            // poor first update (the √Δp link from the predictor) is not a degraded rate; damped iterates are not in
            // the contraction regime, so after one only the iteration cap refreshes.
            if (k >= 2 && !damped && (size / first) ** (1 / k) > newton.contractionLimit) { degraded = true; break }
            if (k === newton.maxIterations) break
            solveBanded(lu, G)
            // The full update first; where its iterate leaves a law's domain, halve it (the iterate is not a state of
            // the run, D2-33). At the floor the iterate's own refusal stands and stops the run with its unit.
            // A link carried from beyond Δp_reg to the other sign: the update is shortened so that it lands on zero (CR-50).
            let lambda = 1, landings = 0
            const dropsBefore = system.linkDrops?.() ?? []
            for (;;) {
              const trial = Float64Array.from(x, (v, i) => v - lambda * G[i]!)
              try {
                f(t, trial, fy)
                const part = dropsBefore.length === 0 || landings === maxLandings ? undefined : fractionToZero(dropsBefore, system.linkDrops!())
                if (part !== undefined && part < 1 - landedWithin) { lambda *= part; if (landings++ === 0) d.shortenedToZero++; continue }
                x.set(trial); break
              } catch (error) {
                if (!isDomainRefusal(error) || lambda <= minimumIterateDamping) throw error
                lambda /= 2; d.dampedIterates++
              }
            }
            if (lambda < 1) damped = true
            // Landed on zero: the slope there is the cubic's own, not the one beyond Δp_reg, so a Jacobian from the other
            // side sends the iterate back and the two cycle. The slope is taken at the side the iterate is on (CR-50).
            if (landings > 0) break // counted in shortenedToZero
            overZero = dropsBefore.length > 0 && crossesZero(dropsBefore, system.linkDrops!())
          }
          if (c.fresh && ++refreshedHere > refreshes) throw new ValidityEvent('integrator-not-converged', `Newton did not reach ${reached} at t = ${t} s after ${refreshes} Jacobian refreshes at its iterates (BDF${yPrev === undefined ? 1 : 2})`)
          if (degraded) d.refreshes.rateDegraded++; else d.refreshes.newtonFailed++
          // After an update G holds the update itself, so the step residual is formed again at the iterate.
          const link = options.trialRefreshLink !== true || linkTried ? undefined : worstLink(system.linkVolumes?.() ?? [], i => Math.abs(x[i]! - base[i]! - method.gamma * h * fy[i]!) / scale[i]!, n)
          if (link !== undefined) { linkTried = true; refreshLink(t, x, link); continue }
          c.J = undefined
        }
      }
      let y: Float64Array = Float64Array.from(system.state())
      let donors = system.donorSides(y)
      const stopsAt = (x: Float64Array) => system.endStops(x).map(e => `${e.valveTag} ${e.stop}`).join()
      let stopped = stopsAt(y)
      let scans = 0, steps = 0
      /** Whether anything changed since it was last asked: then the calm starts anew. */
      const changed = (): boolean => {
        const now = system.discrete!(), other = now.state !== calm.state
        calm.state = now.state
        if (other || now.moving) Object.assign(calm, { scans: 0, next: 2, rate: undefined }) // xbuild:literal trial, as above
        return other || now.moving
      }
      /** TRIAL: one long step from scan `from` over at most `most` scans; the scans it covered, 0 where none was possible. */
      const longStep = (from: number, most: number): number => {
        // No long step where a value moves fast for the distance left to a limit, to it or from it (a long step damps
        // a swing, so its next peak could stay under the limit), or could reach one within twice the step at the rate it has.
        const distances = () => system.distances?.() ?? [], start = distances(), last = calm.distances
        const near = (now: { readonly value: number; readonly limit: number }, before: number, over_s: number) => {
          const left = Math.abs(now.value - now.limit), moved = Math.abs(now.value - before)
          return moved > 0 && left * over_s <= moved * long!.limitWithin_s
        }
        calm.distances = { at: from, values: start.map(d => d.value) }
        if (last !== undefined && last.at < from && start.some((d, i) => near(d, last.values[i]!, (from - last.at) * scanPeriod_s))) { longSteps.nearLimit++; Object.assign(calm, { next: 2, rate: undefined }); return 0 } // xbuild:literal trial, as above
        for (let m = Math.min(calm.next, most, Math.round(long!.maximum_s / scanPeriod_s)); m >= 2; m = Math.floor(m / 2)) { // xbuild:literal trial: halved
          h = m * scanPeriod_s
          let next: Float64Array
          try {
            decideTraces(substances, y)
            const go = () => step((from + m) * scanPeriod_s, y, undefined, calm.rate === undefined ? undefined : Float64Array.from(y, (v, i) => v + h * calm.rate![i]!), 1)
            next = go()
            while (bringBack(substances, next) > 0) { leftOut.repeat(); c.J = undefined; next = go() }
            assertAmounts(substances, next)
          } catch (error) { if (!isDomainRefusal(error)) throw error; longSteps.repeated++; c.J = undefined; Object.assign(calm, { scans: 0, next: 2, rate: undefined }); return 0 } // xbuild:literal trial, as above
          const rate = Float64Array.from(next, (v, i) => (v - y[i]!) / h), before = calm.rate
          let error_s = 0
          if (before !== undefined) for (const q of substances) for (let i = q.at; i < q.at + q.nc; i++) error_s = Math.max(error_s, h / 2 * Math.abs(rate[i]! - before[i]!) / scale[i]!) // xbuild:literal BDF1's error, h²/2 y″
          if (error_s > long!.error_s) { longSteps.repeated++; continue }
          if (start.length > 0) {
            system.setState(Float64Array.from(next)); (system.evaluateRead ?? system.evaluate)((from + m) * scanPeriod_s, next)
            const end = distances()
            if (end.some((e, i) => near(e, start[i]!.value, h) || Math.abs(e.value - start[i]!.value) >= Math.abs(e.value - e.limit) || (e.value > e.limit) !== (start[i]!.value > e.limit))) { system.setState(Float64Array.from(y)); longSteps.nearLimit++; continue }
          }
          d.bdf1Steps++; steps++; longSteps.taken++
          system.accepted?.((from + m) * scanPeriod_s, next)
          const y0 = y
          for (let k = 1; k <= m; k++) {
            const t = (from + k) * scanPeriod_s, here = k === m ? next : Float64Array.from(y0, (v, i) => v + k / m * (next[i]! - v))
            system.setState(Float64Array.from(here))
            if (k === m || system.evaluateRead === undefined) system.evaluate(t, here); else system.evaluateRead(t, here)
            system.scan(t)
            scans++
            y = Float64Array.from(system.state())
            const other = changed() || y.some((v, i) => v !== here[i])
            if (!other) calm.scans++
            if (other && k < m) { longSteps.cut++; system.evaluate(t, y); system.cut?.(t, here); calm.rate = undefined; return k }
          }
          calm.rate = calm.scans === 0 ? undefined : rate
          calm.next = calm.scans === 0 ? 2 : 2 * m // xbuild:literal trial, as above
          return m
        }
        Object.assign(calm, { scans: 0, next: 2, rate: undefined }) // xbuild:literal trial, as above
        return 0
      }
      if (long !== undefined) changed()
      for (let s = index(from_s) + 1; s <= index(to_s); s++) {
        if (long !== undefined && calm.scans >= long.calmScans && s < index(to_s)) {
          const covered = longStep(s - 1, index(to_s) - s + 1)
          h = shortStep_s
          if (covered > 0) {
            const stops = stopsAt(y)
            if (stops !== stopped) { stopped = stops; c.J = undefined; d.refreshes.event++ }
            donors = system.donorSides(y)
            s += covered - 1
            continue
          }
        }
        let prev: Float64Array | undefined // history discarded at every scan (restart rule): the first step is BDF1
        for (let m = 1; m <= stepsPerScan; m++) {
          const t = m === stepsPerScan ? s * scanPeriod_s * (1 - Number.EPSILON) : (s - 1) * scanPeriod_s + m * h // the scan's left limit
          // The split's substances are chosen here, at the step's start, and held through it; a left-out one that ends
          // above the bar comes in and the same step is done again from y (at most once per substance and volume).
          decideTraces(substances, y)
          const solve = () => {
            let end = step(t, y, prev)
            while (bringBack(substances, end) > 0) { leftOut.repeat(); c.J = undefined; end = step(t, y, prev) }
            assertAmounts(substances, end)
            return end
          }
          let next: Float64Array
          try { next = solve() } catch (error) {
            if (newton.strict === undefined || !(error instanceof ValidityEvent && error.reasonId === 'negative-amount')) throw error
            reached = newton.strict; c.J = undefined
            try { next = solve() } finally { reached = newton.tolerance }
          }
          if (prev === undefined) d.bdf1Steps++; else d.bdf2Steps++
          steps++
          prev = y; y = next
          system.accepted?.(t, y)
          const sides = system.donorSides(y)
          sides.forEach((side, k) => { if (side !== donors[k]) { if (k % 2 === 0) d.donorSwitches.convective++; else d.donorSwitches.drift++ } })
          donors = sides
          const states = system.phaseState()
          leftOut.add(substances, y, new Set(states.flatMap(v => (v.dry === true ? [v.volumeId] : []))))
          for (const v of states) {
            const now = v.phases.join(',')
            const before = phasesOf.get(v.volumeId)
            if (before !== undefined && before !== now) appearance.set(v.volumeId, (appearance.get(v.volumeId) ?? 0) + 1)
            phasesOf.set(v.volumeId, now)
            if (v.lineCell) minimumGasFraction = Math.min(minimumGasFraction, v.gasVolumeFraction)
          }
        }
        system.setState(Float64Array.from(y))
        system.evaluate(s * scanPeriod_s, y)
        system.scan(s * scanPeriod_s)
        scans++
        // E-2: the scan may have put a travel at its stop, or let it leave one. The history is discarded here anyway.
        y = Float64Array.from(system.state())
        const stops = stopsAt(y)
        if (stops !== stopped) { stopped = stops; c.J = undefined; d.refreshes.event++ }
        if (long !== undefined && !changed()) calm.scans++
      }
      const phaseAppearance = [...appearance].map(([volumeId, count]) => ({ volumeId, count }))
      return { steps, restarts: scans, scans, diagnostics: { ...d, ...(options.trialRefreshLink === true ? { linkRebuilds } : {}), ...(long === undefined ? {} : { longSteps }), phaseAppearance, minimumGasFraction, ...(substances.length === 0 ? {} : { leftOut: leftOut.report() }) } }
    },
    saveState: () => {
      const saved = { ...calm, rate: calm.rate === undefined ? undefined : Float64Array.from(calm.rate) }
      if (cache?.J === undefined) return { entries: loaded?.entries, fresh: loaded?.fresh ?? false, calm: saved }
      const { J, fresh, pattern: { size, columnStart, rows } } = cache, entries = new Float64Array(rows.length)
      for (let j = 0; j < size; j++) for (let k = columnStart[j]!; k < columnStart[j + 1]!; k++) entries[k] = J[rows[k]! * size + j]!
      return { entries, fresh, calm: saved }
    },
    loadState: saved => { cache = undefined; loaded = saved; Object.assign(calm, saved?.calm ?? newCalm()) },
    checkpoint: () => unsupported('RC-40 (F2 checkpoint, with the reused iteration matrix)', 'the F2 checkpoint'),
    restore: () => unsupported('RC-40 (F2 checkpoint, with the reused iteration matrix)', 'the F2 restore'),
  }
}
