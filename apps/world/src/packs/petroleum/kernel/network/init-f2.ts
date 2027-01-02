// F2 initialisation and the steady solve (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). The field
// solves its own steady state at t = 0 from the field hot reference (`op01-field-hot-reference#fieldStreams`,
// `#fieldEquipment`): a damped Newton solve, after a short integration, over the conserved states, the line's
// distributed state from its end states, and the valve openings and controller outputs (Q61: openings solved, not
// copied). It never copies `#linePackResults` into the cells. The start residual f(y0) goes to the receipt, never
// scaled away. D2-07 (i) (lead criterion, W2-01): RC-47 and RC-48 to RC-50 are steady when every scaled residual of
// the same solve is at most the Newton tolerance; RC-52's window criterion is the case's (record type below).
// The short integration is BDF1 with the logic scans off and the openings held at their guess (the F0 hold and the
// direction-only check update per accepted step, SE-04); the Newton Jacobian is coloured on the f pattern for y (each
// opening row reads one volume, whose states never share a colour) and dense for the openings, refreshed when the
// residual's contraction exceeds the limit. Trials follow D2-33 (integrator-f2.ts isDomainRefusal).
import { decideTraces, substanceSteps } from '../properties/traces.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { colourColumns, isDomainRefusal, colouredJacobian, createBdf2Integrator, factorDense, solveDense, type ImplicitKernelSystem, type NewtonSettings } from './integrator-f2.ts'

/** What closes an opening solved at t = 0 (`#field-hot-reference-s2-1`): a CA loop's CV = SP; a CG choke's producer
 * rate = the plateau rate per well; 20HV5001 (hand-set, no loop) the point's `line-arrival` pressure. */
export type OpeningTarget =
  | { readonly kind: 'loop'; readonly loopTag: string }
  | { readonly kind: 'well-rate'; readonly wellId: string; readonly ref: 'op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s' }
  | { readonly kind: 'pressure'; readonly volumeId: string; readonly ref: `op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=${string}].pressure_Pa` }

/** What the steady solve needs beyond the implicit system. NUM additions (case-RC-47): `openingGuess`, `applyOpenings`,
 * `openingPattern`, `rowOwner`, `hotReferenceCheck`. A loop target is listed once per loop; its unknown is the CA output (a split range
 * maps it to its legs inside the system). */
export interface SteadySystem extends ImplicitKernelSystem {
  /** Openings solved at t = 0, each with the row that closes it. */
  readonly openings: ReadonlyArray<{ readonly valveTag: string; readonly target: OpeningTarget }>
  /** f(y) rows, then one row per opening: (CV - SP)/span for a loop, (q - target)/target for a rate, (p - target)/p
   * for a pressure. */
  readonly steadyResidual: (y: Float64Array, openings: Float64Array, r: Float64Array) => void
  /** y from the field hot reference at `pointId`: inventories at their p, T, levels and compositions (OE-05 to OE-07),
   * the line from its end states. The guess only; the solve moves it. */
  readonly startGuess: (pointId: string, y: Float64Array) => void
  /** The openings' start guess at `pointId` (`#fieldEquipment`), or the running field's current ones (undefined). */
  readonly openingGuess: (pointId: string | undefined) => Float64Array
  /** Per opening row, the y columns it reads (the CV's volume, the well's manifold and choke travel, the arrival cell). */
  readonly openingPattern: () => ReadonlyArray<ReadonlyArray<number>>
  /** Holds the openings (valve demands, loop outputs) for `derivative` until the next call. */
  readonly applyOpenings: (openings: Float64Array) => void
  /** Owner of f row i: `<volumeId>.N[i]`, `.U`, `<faceId>.W`, `<valveTag>.h`. */
  readonly rowOwner: (row: number) => string
  /** The class-B check of the re-solved y against the hot reference (CDR, Start offsets). */
  readonly hotReferenceCheck: (y: Float64Array) => ReadonlyArray<{ readonly element: string; readonly relativeError: number }>
  /** D2-31: the start integration on or off (each HY-4 link keeps its t = 0 branch while on). */
  readonly startIntegration?: ((on: boolean) => void) | undefined
  /** A converged steady state (the start, or a D2-07 steady solve) at (y, openings): an accepted state (NUM-02). */
  readonly converged?: ((y: Float64Array, openings: Float64Array) => void) | undefined
}

/** No default; plan-RC-47 names each value (CDR Unresolved decisions 4). */
export interface DampedNewtonSettings extends NewtonSettings {
  /** Smallest step fraction of the damping line search before the solve is refused (`start-not-converged`). */
  readonly minimumDamping_fraction: number
  /** Length of the short integration before the solve, s (the receipts' route). */
  readonly preIntegration_s: number
}

/** The start residual and the class-B check of the re-solve against the hot reference (CDR, Start offsets). */
export interface StartResidual {
  readonly maxScaled: number
  readonly iterations: number
  /** The largest scaled rows, owner named (`<volumeId>.N[i]`, `<volumeId>.U`, `<faceId>.W`, `<valveTag>.h`, `<loopTag>`). */
  readonly worst: ReadonlyArray<{ readonly owner: string; readonly scaled: number }>
  readonly hotReferenceCheck: ReadonlyArray<{ readonly element: string; readonly relativeError: number }>
}

export interface F2Start {
  readonly y0: Float64Array
  readonly openings: ReadonlyArray<{ readonly valveTag: string; readonly opening_fraction: number }>
  /** Bumpless controller starts (controllers.ts startController) from the solved openings. */
  readonly controllerOutputs: ReadonlyArray<{ readonly loopTag: string; readonly output_fraction: number }>
  readonly residual: StartResidual
}

/** D2-07 label; keys it caps are at most `green-ref`. */
export const leadCriterionLabel = 'lead criterion (W2-01)'

/** The steadiness record a case receipt carries (D2-07): `steady-solve`, RC-47 and RC-48 to RC-50; `window`, RC-52. */
export type SteadinessRecord = SteadySolveRecord | WindowRecord
export type SteadySolveRecord = { readonly label: typeof leadCriterionLabel; readonly method: 'steady-solve'; readonly newtonTolerance: number; readonly maxScaledResidual: number; readonly iterations: number; readonly steady: boolean
  /** RC-47: the run with scan and loops live before the solve (60 s, D2-07 (ii)'s window as a lead value); its
   * largest relative change of a conserved quantity is a logged diagnostic, not a criterion (REL). */
  readonly preRun?: { readonly duration_s: number; readonly maxRelativeChange: number } }
/** D2-07 (ii) (RC-52, D2-41): the first steady window of `window_s` (the window's largest relative change of the scoped
 * inventories against `relativeChangeLimit`, each live loop's CV in band at every scan), or the last window before the
 * cap with `steady` false. */
export type WindowRecord = {
  readonly label: typeof leadCriterionLabel; readonly method: 'window'; readonly scope: string; readonly window_s: number; readonly start_s: number; readonly end_s: number; readonly cap_s: number
  readonly relativeChangeLimit: number; readonly maxRelativeChange: number; readonly loops: ReadonlyArray<{ readonly loopTag: string; readonly inBand: boolean; readonly band: number; readonly source: string }>; readonly steady: boolean
}

const preIntegrationSteps = 300 // xbuild:literal BDF1 steps of the short integration (numerical, recorded in the receipt)
const worstRows = 5 // xbuild:literal rows listed in StartResidual.worst (report length), not a plant value
/** Non-monotone line search (Grippo, Lampariello and Lucidi, SIAM J. Numer. Anal. 23 (1986)): a trial is accepted
 * when its scaled max residual is below the largest of the last `nonMonotoneWindow` accepted ones (numerical setting,
 * fix-steady-rc47). The S2 table is bilinear in (ln p, T), so f has kinks at the grid lines; at rf1 the line and
 * manifold pressures cross the 4.899 MPa line on the way to the root, and a monotone max-norm search stalled there. */
const nonMonotoneWindow = 5 // xbuild:literal numerical: accepted residuals remembered by the line search, not a plant value

/** The damped Newton over z = (y, openings) from (y, u); returns the solution and its residual record. */
const dampedNewton = (system: SteadySystem, y: Float64Array, u: Float64Array, settings: DampedNewtonSettings): F2Start & { readonly converged: boolean } => {
  const n = system.size, m = system.openings.length, N = n + m
  const scale = system.scale(), f = system.pattern(), reads = system.openingPattern()
  // f's pattern with the opening rows appended (row n + k reads `reads[k]`), coloured over y.
  const extra = Array.from({ length: n }, () => [] as number[])
  reads.forEach((columns, k) => columns.forEach(j => extra[j]!.push(n + k)))
  const columnStart = new Int32Array(n + 1), rows: number[] = []
  for (let j = 0; j < n; j++) { for (let k = f.columnStart[j]!; k < f.columnStart[j + 1]!; k++) rows.push(f.rows[k]!); rows.push(...extra[j]!); columnStart[j + 1] = rows.length }
  const pattern = { size: n, columnStart, rows: Int32Array.from(rows) }, colouring = colourColumns(pattern)
  const substances = system.substances ?? []
  const residual = (yz: Float64Array, uz: Float64Array, r: Float64Array): number => {
    system.steadyResidual(yz, uz, r)
    let size = 0
    for (let i = 0; i < N; i++) { r[i] = i < n ? r[i]! / scale[i]! : r[i]!; size = Math.max(size, Math.abs(r[i]!)) }
    return size
  }
  const r = new Float64Array(N), trial = new Float64Array(N)
  let refused: Error | undefined
  const accepted: number[] = []
  decideTraces(substances, y)
  let size = residual(y, u, r), lu: { A: Float64Array; pivot: Int32Array } | undefined, iterations = 0, previous = Number.POSITIVE_INFINITY, fresh = false
  for (; iterations < settings.maxIterations; iterations++) {
    // The split's substances are chosen at each iterate (a steady solve has no time step) and held through its trials.
    if (decideTraces(substances, y)) { size = residual(y, u, r); lu = undefined }
    if (size <= settings.tolerance) break
    if (lu === undefined || size / previous > settings.contractionLimit) {
      const fy = colouredJacobian(N, (x, out) => { residual(x, u, out) }, y, pattern, colouring, substanceSteps(substances, y, j => Math.sqrt(Number.EPSILON) * Math.max(Math.abs(y[j]!), scale[j]!)))
      const A = new Float64Array(N * N)
      for (let i = 0; i < N; i++) A.set(fy.subarray(i * n, i * n + n), i * N)
      // Every row against the openings, by forward differences (m evaluations).
      for (let k = 0; k < m; k++) {
        const up = Float64Array.from(u)
        let hk = Math.sqrt(Number.EPSILON) * Math.max(Math.abs(u[k]!), 1)
        up[k]! += hk
        // D2-33: a probe that leaves a law's domain is taken on the other side.
        try { residual(y, up, trial) } catch (error) { if (!isDomainRefusal(error)) throw error; hk = -hk; up[k] = u[k]! + hk; residual(y, up, trial) }
        for (let i = 0; i < N; i++) A[i * N + n + k] = (trial[i]! - r[i]!) / hk
      }
      lu = { A, pivot: factorDense(A, N) }
      fresh = true
    }
    const step = Float64Array.from(r, v => -v)
    solveDense(lu.A, lu.pivot, step)
    let lambda = 1, next = Number.POSITIVE_INFINITY
    const bar = Math.max(size, ...accepted)
    const yt = new Float64Array(n), ut = new Float64Array(m)
    refused = undefined
    for (; lambda >= settings.minimumDamping_fraction; lambda /= 2) {
      for (let i = 0; i < n; i++) yt[i] = y[i]! + lambda * step[i]!
      for (let k = 0; k < m; k++) ut[k] = u[k]! + lambda * step[n + k]!
      // D2-33: a trial outside a law's domain (validity event or `unsupported`) is a failed trial; at the floor it stops.
      try { next = residual(yt, ut, trial); refused = undefined } catch (error) { if (!isDomainRefusal(error)) throw error; next = Number.POSITIVE_INFINITY; refused = error }
      if (next < bar) break
    }
    if (!(next < bar)) { if (fresh) { if (refused !== undefined) throw refused; break } lu = undefined; continue } // a stale Jacobian failed the line search: refresh once; a fresh one ends with the refusal still standing at the floor
    accepted.push(size); if (accepted.length > nonMonotoneWindow) accepted.shift()
    y = Float64Array.from(yt); u = Float64Array.from(ut); r.set(trial); previous = size; size = next; fresh = false
  }
  const order = [...r.keys()].sort((a, b) => Math.abs(r[b]!) - Math.abs(r[a]!)).slice(0, worstRows)
  const owner = (i: number) => (i < n ? system.rowOwner(i) : (t => (t.kind === 'loop' ? t.loopTag : system.openings[i - n]!.valveTag))(system.openings[i - n]!.target))
  return {
    converged: size <= settings.tolerance, y0: y,
    openings: system.openings.map((o, k) => ({ valveTag: o.valveTag, opening_fraction: u[k]! })),
    controllerOutputs: system.openings.flatMap((o, k) => (o.target.kind === 'loop' ? [{ loopTag: o.target.loopTag, output_fraction: u[k]! }] : [])),
    residual: { maxScaled: size, iterations, worst: order.map(i => ({ owner: owner(i), scaled: Math.abs(r[i]!) })), hotReferenceCheck: system.hotReferenceCheck(y) },
  }
}

/** Steady start at `pointId`; a solve that does not reach the tolerance raises `start-not-converged`. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
// spec: model/operating-equations.md#initialisation-from-the-hot-reference
export const initF2 = (system: SteadySystem, pointId: string, settings: DampedNewtonSettings): F2Start => {
  const y = new Float64Array(system.size)
  system.startGuess(pointId, y)
  const u = system.openingGuess(pointId)
  if (u.length !== system.openings.length || !(settings.preIntegration_s >= 0)) throw new Error(`unsupported: ${u.length} opening guesses for ${system.openings.length} openings, pre-integration ${settings.preIntegration_s} s`)
  system.applyOpenings(u)
  system.setState(y)
  if (settings.preIntegration_s > 0) {
    const step = settings.preIntegration_s / preIntegrationSteps
    system.startIntegration?.(true) // D2-31: HY-4 branches held at t = 0 for the start integration only
    try { createBdf2Integrator({ scanPeriod_s: step, stepsPerScan: 1, newton: settings }).advance({ ...system, scan: () => {} }, 0, settings.preIntegration_s) } catch (error) {
      if (error instanceof ValidityEvent) throw new ValidityEvent('start-not-converged', `the short integration at ${pointId} stopped: ${error.message}`)
      throw error
    } finally { system.startIntegration?.(false) }
  }
  const solved = dampedNewton(system, Float64Array.from(system.state()), u, settings)
  if (!solved.converged) throw new ValidityEvent('start-not-converged', `damped Newton at ${pointId}: max scaled residual ${solved.residual.maxScaled} > ${settings.tolerance} after ${solved.residual.iterations} iterations (worst ${solved.residual.worst.map(w => `${w.owner} ${w.scaled}`).join(', ')})`)
  const { converged: _, ...start } = solved
  system.converged?.(start.y0, Float64Array.from(start.openings, o => o.opening_fraction))
  return start
}

/** D2-07 (i): the same damped Newton from y, steady when every scaled residual is at most the tolerance. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const steadySolve = (system: SteadySystem, y: Float64Array, settings: DampedNewtonSettings): { readonly start: F2Start; readonly record: SteadySolveRecord } => {
  const { converged, ...start } = dampedNewton(system, Float64Array.from(y), system.openingGuess(undefined), settings)
  if (converged) system.converged?.(start.y0, Float64Array.from(start.openings, o => o.opening_fraction))
  return { start, record: { label: leadCriterionLabel, method: 'steady-solve', newtonTolerance: settings.tolerance, maxScaledResidual: start.residual.maxScaled, iterations: start.residual.iterations, steady: converged } }
}
