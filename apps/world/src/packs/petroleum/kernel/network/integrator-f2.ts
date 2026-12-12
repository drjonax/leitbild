// F2 field integrator (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). One implicit integrator for the
// whole field (owner Q3 (a)): BDF2 at a fixed step on the scan grid (REL: Radau IIA only on a red receipt), Newton on
// the step equation (a dense LU, two cached factorisations, BDF1 and BDF2; sparse.ts parked with plan-RC-13, REL) with a coloured finite-difference Jacobian (columns grouped by the system's sparsity pattern),
// reused across scan restarts and refreshed only when Newton fails, its contraction degrades, or an event
// re-initialises the state (CDR, the requirement on the runtime). Restart rule at every scan and event: y kept, history
// discarded, the first step after it is BDF1. Validity events stop the step (the field keeps its last scan). E-12 is
// counted, not located; E-2 is detected at the accepted step's end and applied there (not located; interfaces.md).
import type { ValidityReasonId } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import type { AdvanceReport, IntegratorState, KernelSystem } from './integrator.ts'
import type { KernelEvent } from './integrator-f1.ts'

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
  /** Per-state magnitude: a residual is converged when every |r_i| / scale_i is at most the Newton tolerance. */
  readonly scale: () => Float64Array
  /** E-12 donor sides at y, two entries per line face (convective, drift), each +1 or -1; a change between accepted
   * steps is one counted crossing. */
  readonly donorSides: (y: Float64Array) => Int8Array
  /** E-2: valves whose travel reached a stop at y, and the mode change (closed link 0; closed face valve: W held 0). */
  readonly endStops: (y: Float64Array) => ReadonlyArray<{ readonly valveTag: string; readonly stop: 'closed' | 'open' }>
  readonly applyEndStop: (valveTag: string, stop: 'closed' | 'open') => void
}

/** No default (CDR Unresolved decisions 4 gives no source): plan-RC-47 names each value. */
export interface NewtonSettings {
  readonly tolerance: number
  readonly maxIterations: number
  /** Contraction rate ||dx_k+1|| / ||dx_k|| above which the reused Jacobian is refreshed. */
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
export const colourColumns = (pattern: JacobianPattern): Colouring => unsupported(unit, `colourColumns(${pattern.size})`)

/** id `f2-bdf2-scan`, fidelity F2. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
// spec: model/operating-equations.md#stiffness-and-integration-of-the-line
export const createBdf2Integrator = (options: Bdf2Options): F2Integrator => unsupported(unit, `createBdf2Integrator(${options.scanPeriod_s} s, ${options.stepsPerScan} steps per scan)`)
