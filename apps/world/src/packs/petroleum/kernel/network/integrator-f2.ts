// F2 field integrator (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). One implicit integrator for the
// whole field (owner Q3 (a)): BDF2 at a fixed step on the scan grid (REL: Radau IIA only on a red receipt), Newton on
// the step equation (a banded LU in a reverse Cuthill–McKee order, sparse.ts, brought forward from plan-RC-13 by D2-32; one cached factorisation per BDF order) with a coloured finite-difference Jacobian (columns grouped by the system's sparsity pattern),
// reused across scan restarts and refreshed only when Newton fails, its contraction degrades, or an event
// re-initialises the state (CDR, the requirement on the runtime). Restart rule at every scan and event: y kept, history
// discarded, the first step after it is BDF1. Validity events stop the step (the field keeps its last scan). E-12 is
// counted, not located; E-2 is detected at the accepted step's end and applied there (not located; interfaces.md).
import type { TablePhase } from '../properties/table-reader.ts'
import { ValidityEvent, type ValidityReasonId } from '../properties/validity.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import type { AdvanceReport, IntegratorState, KernelSystem } from './integrator.ts'
import { assertOnScanGrid, type KernelEvent } from './integrator-f1.ts'
import { addEntry, bandOrder, createBandMatrix, factorBanded, solveBanded, type BandMatrix, type BandOrder } from './sparse.ts'

const unit = 'case-RC-47 (integrator-f2)'

/** The F2 event ledger: the F1 kinds (scan, boundary step on the grid) plus E-2 at a valve with a travel. */
export type F2KernelEvent =
  | KernelEvent
  | { readonly kind: 'valve-end-stop'; readonly valveTag: string; readonly stop: 'closed' | 'open'; readonly t_s: number; readonly located: false }

/** Column-compressed sparsity of df/dy: rows touched by column j are rows[columnStart[j] .. columnStart[j+1]). */
export interface JacobianPattern { readonly size: number; readonly columnStart: Int32Array; readonly rows: Int32Array }

/** Structurally orthogonal column groups: one residual evaluation per colour. */
export interface Colouring { readonly colourOf: Int32Array; readonly colours: number }

/** What the implicit integrator needs beyond `KernelSystem`. */
export interface ImplicitKernelSystem extends KernelSystem {
  readonly pattern: () => JacobianPattern
  /** Per-row rate scale of f (plan-RC-47 Settings: N rows mol/s, U rows W, W rows kg/s²): a residual row is converged
   * when |r_i| / scale_i is at most the Newton tolerance; the step residual is divided by γ h first (NUM, case-RC-47). */
  readonly scale: () => Float64Array
  /** E-12 donor sides at y, two entries per line face (convective, drift), each +1 or -1; a change between accepted
   * steps is one counted crossing. */
  readonly donorSides: (y: Float64Array) => Int8Array
  /** E-2: valves whose travel reached a stop at y, and the mode change (closed link 0; closed face valve: W held 0). */
  readonly endStops: (y: Float64Array) => ReadonlyArray<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }>
  readonly applyEndStop: (valveTag: string, stop: 'closed' | 'open') => void
  /** The phases present and α^g per volume at the last derivative evaluation (E-1 counts, E-13's minimum over the
   * line cells). Added by NUM in case-RC-47: F2Diagnostics needs them and the system was the only source. */
  readonly phaseState: () => ReadonlyArray<{ readonly volumeId: string; readonly phases: ReadonlyArray<TablePhase>; readonly gasVolumeFraction: number; readonly lineCell: boolean }>
}

/** No default (CDR Unresolved decisions 4 gives no source): plan-RC-47 names each value. */
export interface NewtonSettings {
  readonly tolerance: number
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
  /** Boundary steps (RC-52's CG inflow step); each on the scan grid, else the run is refused (assertOnScanGrid). */
  readonly boundarySteps: ReadonlyArray<Extract<KernelEvent, { kind: 'boundary-step' }>>
}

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
  readonly refreshes: { readonly newtonFailed: number; readonly rateDegraded: number; readonly event: number }
  readonly donorSwitches: { readonly convective: number; readonly drift: number }
  readonly endStops: ReadonlyArray<Extract<F2KernelEvent, { kind: 'valve-end-stop' }>>
  /** Newton updates halved because the full update left a law's domain (an `unsupported` or validity event at the
   * iterate, never at an accepted state); the full update is always tried first. */
  readonly dampedIterates: number
  /** Roots crossed twice within one control-node period (OE Chattering), listed, never damped. */
  readonly chattering: number
  /** E-1: β sign changes per volume between accepted steps, counted, not located (a non-zero count in RC-47 is a finding). */
  readonly phaseAppearance: ReadonlyArray<{ readonly volumeId: string; readonly count: number }>
  /** E-13: the smallest α^g over the run's cells; at 0 the `zero-gas bound (CDR Field closure item 4)` applies. */
  readonly minimumGasFraction: number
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
}


/** Newton failing after a Jacobian refresh at the fixed step is this validity event (no step reduction). */
export const integratorFailure: ValidityReasonId = 'integrator-not-converged'

/** Columns coloured so that no two in a colour share a row (greedy, pattern order). */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const colourColumns = (pattern: JacobianPattern): Colouring => {
  const { size, columnStart, rows } = pattern
  const columnsOfRow: number[][] = Array.from({ length: rows.reduce((top, r) => Math.max(top, r + 1), size) }, () => [])
  for (let j = 0; j < size; j++) for (let k = columnStart[j]!; k < columnStart[j + 1]!; k++) columnsOfRow[rows[k]!]!.push(j)
  const colourOf = new Int32Array(size).fill(-1)
  let colours = 0
  const taken = new Int32Array(size + 1).fill(-1)
  for (let j = 0; j < size; j++) {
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

/** Dense ∂f/∂y (row-major, `rows` × n) by coloured forward differences: one evaluation per colour, entries only on
 * the pattern (row indices below `rows`); `stepOf(j)` is column j's increment. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const colouredJacobian = (rows: number, evaluate: (y: Float64Array, out: Float64Array) => void, y: Float64Array, pattern: JacobianPattern, colouring: Colouring, stepOf: (j: number) => number): Float64Array => {
  const n = pattern.size
  const J = new Float64Array(rows * n), f0 = new Float64Array(rows), f1 = new Float64Array(rows), yp = Float64Array.from(y), step = new Float64Array(n)
  evaluate(y, f0)
  for (let colour = 0; colour < colouring.colours; colour++) {
    for (let j = 0; j < n; j++) if (colouring.colourOf[j] === colour) { step[j] = stepOf(j); yp[j] = y[j]! + step[j]! }
    evaluate(yp, f1)
    for (let j = 0; j < n; j++) {
      if (colouring.colourOf[j] !== colour) continue
      for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) { const r = pattern.rows[k]!; J[r * n + j] = (f1[r]! - f0[r]!) / step[j]! }
      yp[j] = y[j]!
    }
  }
  return J
}

/** Wall seconds per component, summed over every F2 integrator of the process (diagnostic only; never read by the
 * solve): the cost line of the receipt and the D2-32 benchmark. */
export const integratorCost = { jacobian_s: 0, factorisation_s: 0, solve_s: 0, refreshes: 0, factorisations: 0, newtonFailed: 0, rateDegraded: 0 }
const clock = () => performance.now() / 1000 // xbuild:literal ms to s, diagnostic clock

/** The smallest fraction of a Newton update tried when the full one leaves a law's domain (numerical setting). */
const minimumIterateDamping = 2 ** -10 // xbuild:literal numerical: iterate damping floor, not a plant value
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
  assertOnScanGrid(options.boundarySteps, scanPeriod_s)
  const h = scanPeriod_s / stepsPerScan
  let cache: { system: ImplicitKernelSystem; colouring: Colouring; pattern: JacobianPattern; band: BandOrder; J?: Float64Array | undefined; lu: Map<number, BandMatrix>; fresh: boolean } | undefined
  const index = (t_s: number) => Math.floor(t_s / scanPeriod_s + gridSlack)
  return {
    id: 'f2-bdf2-scan', fidelity: 'F2', scanPeriod_s,
    advance: (system, from_s, to_s) => {
      if (system.events !== undefined) throw new Error('unsupported: event location is not built in f2-bdf2-scan (E-2 is located in case-RC-53)')
      const n = system.size
      const d = { bdf1Steps: 0, bdf2Steps: 0, newtonIterations: 0, maxNewtonIterationsPerStep: 0, worstContraction: 0, maxScaledResidual: 0, residualEvaluations: 0, jacobianBuilds: 0, jacobianReuses: 0, refreshes: { newtonFailed: 0, rateDegraded: 0, event: 0 }, donorSwitches: { convective: 0, drift: 0 }, chattering: 0, dampedIterates: 0 }
      const appearance = new Map<string, number>(), phasesOf = new Map<string, string>()
      let minimumGasFraction = Number.POSITIVE_INFINITY
      if (cache?.system !== system) { const pattern = system.pattern(); cache = { system, pattern, colouring: colourColumns(pattern), band: bandOrder(pattern), lu: new Map(), fresh: false } }
      const c = cache
      const scale = system.scale()
      const f = (t: number, y: Float64Array, dy: Float64Array) => { d.residualEvaluations++; system.derivative(t, y, dy) }
      // Coloured FD Jacobian at (t, y), kept with the pattern's entries; I − γ h J is factored (banded) only for a γ h
      // in use, once per Jacobian (CDR: refactorised when γ h changes or on a refresh).
      const refresh = (t: number, y: Float64Array) => {
        const at = clock()
        c.J = colouredJacobian(n, (x, out) => f(t, x, out), y, c.pattern, c.colouring, j => Math.sqrt(Number.EPSILON) * Math.max(Math.abs(y[j]!), h * scale[j]!))
        integratorCost.jacobian_s += clock() - at; integratorCost.refreshes++
        c.lu.clear()
        c.fresh = true
        d.jacobianBuilds++
      }
      const factored = (gamma: number): BandMatrix => {
        const known = c.lu.get(gamma)
        if (known !== undefined) return known
        const at = clock(), J = c.J!, A = createBandMatrix(c.band)
        for (let j = 0; j < n; j++) for (let k = c.pattern.columnStart[j]!; k < c.pattern.columnStart[j + 1]!; k++) { const r = c.pattern.rows[k]!; addEntry(A, r, j, -gamma * h * J[r * n + j]!) }
        for (let i = 0; i < n; i++) addEntry(A, i, i, 1)
        factorBanded(A)
        c.lu.set(gamma, A)
        integratorCost.factorisation_s += clock() - at; integratorCost.factorisations++
        return A
      }
      // One step from y (history yPrev for BDF2) to t; returns y_{n+1}.
      const step = (t: number, y: Float64Array, yPrev: Float64Array | undefined): Float64Array => {
        const method = yPrev === undefined ? bdf1 : bdf2
        const base = Float64Array.from(y, (v, i) => method.history[0] * v + (yPrev === undefined ? 0 : method.history[1] * yPrev[i]!))
        const G = new Float64Array(n), fy = new Float64Array(n)
        // The iterate carries over a refresh: a fresh Jacobian is formed at the current iterate (full Newton where the
        // simplified one stalls, as at a link with a small drop, where the flow goes as √Δp), up to a labelled cap.
        const x = yPrev === undefined ? Float64Array.from(y) : Float64Array.from(y, (v, i) => 2 * v - yPrev[i]!)
        let refreshedHere = 0
        for (;;) {
          if (c.J === undefined) refresh(t, x)
          const lu = factored(method.gamma)
          let first = 0, previous = 0
          let degraded = false, damped = false
          f(t, x, fy)
          for (let k = 0; k <= newton.maxIterations; k++) {
            let size = 0
            for (let i = 0; i < n; i++) { G[i] = x[i]! - base[i]! - method.gamma * h * fy[i]!; size = Math.max(size, Math.abs(G[i]!) / (method.gamma * h * scale[i]!)) }
            if (size <= newton.tolerance) {
              d.newtonIterations += k; d.maxNewtonIterationsPerStep = Math.max(d.maxNewtonIterationsPerStep, k); d.maxScaledResidual = Math.max(d.maxScaledResidual, size)
              if (c.fresh) c.fresh = false; else d.jacobianReuses++
              return x
            }
            if (k === 0) first = size; else d.worstContraction = Math.max(d.worstContraction, size / previous)
            previous = size
            // Slow convergence (D2-32): the mean contraction of the scaled step residual (the norm the tolerance tests)
            // since this Jacobian's first iterate, (r_k / r_0)^(1/k), above the limit from the second update on. One
            // poor first update (the √Δp link from the predictor) is not a degraded rate; damped iterates are not in
            // the contraction regime, so after one only the iteration cap refreshes.
            if (k >= 2 && !damped && (size / first) ** (1 / k) > newton.contractionLimit) { degraded = true; break }
            if (k === newton.maxIterations) break
            const atSolve = clock()
            solveBanded(lu, G)
            integratorCost.solve_s += clock() - atSolve
            // The full update first; where its iterate leaves a law's domain, halve it (the iterate is not a state of
            // the run). At the floor the iterate's own error stands.
            let lambda = 1
            for (;;) {
              const trial = Float64Array.from(x, (v, i) => v - lambda * G[i]!)
              try { f(t, trial, fy); x.set(trial); break } catch (error) {
                if (!(error instanceof UnsupportedError || error instanceof ValidityEvent) || lambda <= minimumIterateDamping) throw error
                lambda /= 2; d.dampedIterates++
              }
            }
            if (lambda < 1) damped = true
          }
          if (c.fresh && ++refreshedHere > maxRefreshesPerStep) throw new ValidityEvent('integrator-not-converged', `Newton did not reach ${newton.tolerance} at t = ${t} s after ${maxRefreshesPerStep} Jacobian refreshes at its iterates (BDF${yPrev === undefined ? 1 : 2})`)
          if (degraded) { d.refreshes.rateDegraded++; integratorCost.rateDegraded++ } else { d.refreshes.newtonFailed++; integratorCost.newtonFailed++ }
          c.J = undefined
        }
      }
      let y: Float64Array = Float64Array.from(system.state())
      let donors = system.donorSides(y)
      let scans = 0, steps = 0
      for (let s = index(from_s) + 1; s <= index(to_s); s++) {
        let prev: Float64Array | undefined // history discarded at every scan (restart rule): the first step is BDF1
        for (let m = 1; m <= stepsPerScan; m++) {
          const t = m === stepsPerScan ? s * scanPeriod_s * (1 - Number.EPSILON) : (s - 1) * scanPeriod_s + m * h // the scan's left limit
          const next = step(t, y, prev)
          if (prev === undefined) d.bdf1Steps++; else d.bdf2Steps++
          steps++
          prev = y; y = next
          const sides = system.donorSides(y)
          sides.forEach((side, k) => { if (side !== donors[k]) { if (k % 2 === 0) d.donorSwitches.convective++; else d.donorSwitches.drift++ } })
          donors = sides
          for (const v of system.phaseState()) {
            const now = v.phases.join(',')
            const before = phasesOf.get(v.volumeId)
            if (before !== undefined && before !== now) appearance.set(v.volumeId, (appearance.get(v.volumeId) ?? 0) + 1)
            phasesOf.set(v.volumeId, now)
            if (v.lineCell) minimumGasFraction = Math.min(minimumGasFraction, v.gasVolumeFraction)
          }
          const stops = system.endStops(y)
          if (stops.length > 0) unsupported('case-RC-53', `E-2 location (${stops.map(e => `${e.valveTag} ${e.stop}`).join(', ')} at ${t} s)`)
        }
        system.setState(Float64Array.from(y))
        system.evaluate(s * scanPeriod_s, y)
        system.scan(s * scanPeriod_s)
        scans++
      }
      const phaseAppearance = [...appearance].map(([volumeId, count]) => ({ volumeId, count }))
      return { steps, restarts: scans, scans, diagnostics: { ...d, endStops: [], phaseAppearance, minimumGasFraction } }
    },
    checkpoint: () => unsupported('RC-40 (F2 checkpoint, with the reused iteration matrix)', 'the F2 checkpoint'),
    restore: () => unsupported('RC-40 (F2 checkpoint, with the reused iteration matrix)', 'the F2 restore'),
  }
}
