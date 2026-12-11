// F1 integrator `f1-scan-rk4` (NUM; interface by SE at plan-RC-03, body in code-integrator-f1): classical RK4, one
// step per control-node scan, restarted at every scan; the step never depends on pace. `substeps` (1 in production)
// is set by the case runner's `--substeps 2` convergence diagnostic only, and is not checkpointed. The F1 checkpoint is
// parked (RC-40): `checkpoint()` raises `unsupported`. The E-2 valve-stop ledger is cut (a clamp in the travel law).
import type { Integrator } from './integrator.ts'

/** The integrator's event ledger (restart rule of operating-equations). */
export type KernelEvent =
  | { readonly kind: 'scan'; readonly t_s: number }
  | { readonly kind: 'boundary-step'; readonly streamId: string; readonly t_s: number }

export interface ScanRk4Options {
  readonly scanPeriod_s: number
  readonly substeps: number
  /** Boundary steps (surge on and off); each must fall on the scan grid, else the run is refused. */
  readonly boundarySteps: ReadonlyArray<Extract<KernelEvent, { kind: 'boundary-step' }>>
}

/** Refuses a boundary step off the scan grid. */
// spec: model/computational-design-review.md#events-and-re-initialisation
// spec: model/operating-equations.md#events-and-restart-from-the-conserved-state
export const assertOnScanGrid = (events: ReadonlyArray<KernelEvent>, scanPeriod_s: number): void => {
  throw new Error('unsupported: assertOnScanGrid is built in code-integrator-f1')
}

/** id `f1-scan-rk4`, fidelity F1, behind the field's `Integrator`. */
// spec: model/computational-design-review.md#integrator
// spec: model/operating-equations.md#stiffness-and-integration
export const createScanRk4Integrator = (options: ScanRk4Options): Integrator => {
  throw new Error('unsupported: createScanRk4Integrator is built in code-integrator-f1')
}
