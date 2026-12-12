// F2 initialisation and the steady solve (NUM; interface by SE, xbuild 2026-12-12-s2; body in case-RC-47). The field
// solves its own steady state at t = 0 from the field hot reference (`op01-field-hot-reference#fieldStreams`,
// `#fieldEquipment`): a damped Newton solve, after a short integration, over the conserved states, the line's
// distributed state from its end states, and the valve openings and controller outputs (Q61: openings solved, not
// copied). It never copies `#linePackResults` into the cells. The start residual f(y0) goes to the receipt, never
// scaled away. D2-07 (i) (lead criterion, W2-01): RC-47 and RC-48 to RC-50 are steady when every scaled residual of
// the same solve is at most the Newton tolerance; RC-52's window criterion is the case's (record type below).
import { unsupported } from '../unsupported.ts'
import type { ImplicitKernelSystem, NewtonSettings } from './integrator-f2.ts'

const unit = 'case-RC-47 (init-f2)'

/** What closes an opening solved at t = 0 (`#field-hot-reference-s2-1`): a CA loop's CV = SP; a CG choke's producer
 * rate = the plateau rate per well; 20HV5001 (hand-set, no loop) the point's `line-arrival` pressure. */
export type OpeningTarget =
  | { readonly kind: 'loop'; readonly loopTag: string }
  | { readonly kind: 'well-rate'; readonly wellId: string; readonly ref: 'op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s' }
  | { readonly kind: 'pressure'; readonly volumeId: string; readonly ref: `op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=${string}].pressure_Pa` }

/** What the steady solve needs beyond the implicit system. */
export interface SteadySystem extends ImplicitKernelSystem {
  /** Openings solved at t = 0, each with the row that closes it. */
  readonly openings: ReadonlyArray<{ readonly valveTag: string; readonly target: OpeningTarget }>
  /** f(y) rows, then one row per opening: (CV - SP)/span for a loop, (q - target)/target for a rate, (p - target)/p
   * for a pressure. */
  readonly steadyResidual: (y: Float64Array, openings: Float64Array, r: Float64Array) => void
  /** y from the field hot reference at `pointId`: inventories at their p, T, levels and compositions (OE-05 to OE-07),
   * the line from its end states. The guess only; the solve moves it. */
  readonly startGuess: (pointId: string, y: Float64Array) => void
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

/** The steadiness record a case receipt carries (D2-07). `steady-solve`: RC-47, RC-48 to RC-50. `window`: RC-52 (over
 * the last window simulated, every conserved quantity's relative change and each loop's CV inside `controlBand_si`). */
export type SteadinessRecord =
  | { readonly label: typeof leadCriterionLabel; readonly method: 'steady-solve'; readonly newtonTolerance: number; readonly maxScaledResidual: number; readonly iterations: number; readonly steady: boolean
      /** RC-47: the run with scan and loops live before the solve (60 s, D2-07 (ii)'s window as a lead value); its
       * largest relative change of a conserved quantity is a logged diagnostic, not a criterion (REL). */
      readonly preRun?: { readonly duration_s: number; readonly maxRelativeChange: number } }
  | { readonly label: typeof leadCriterionLabel; readonly method: 'window'; readonly window_s: number; readonly relativeChangeLimit: number; readonly maxRelativeChange: number; readonly loops: ReadonlyArray<{ readonly loopTag: string; readonly inBand: boolean }>; readonly steady: boolean }

/** Steady start at `pointId`; a solve that does not reach the tolerance raises `start-not-converged`. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
// spec: model/operating-equations.md#initialisation-from-the-hot-reference
export const initF2 = (system: SteadySystem, pointId: string, settings: DampedNewtonSettings): F2Start =>
  unsupported(unit, `initF2(${system.size} states, ${pointId}, tolerance ${settings.tolerance})`)

/** D2-07 (i): the same damped Newton from y, steady when every scaled residual is at most the tolerance. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const steadySolve = (system: SteadySystem, y: Float64Array, settings: DampedNewtonSettings): { readonly start: F2Start; readonly record: SteadinessRecord } =>
  unsupported(unit, `steadySolve(${system.size} states from ${y.length}, tolerance ${settings.tolerance})`)
