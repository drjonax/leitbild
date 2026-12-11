// F1 integrator `f1-scan-rk4` (NUM; interface by SE at plan-RC-03, body in code-integrator-f1): classical RK4, one
// step per control-node scan, restarted at every scan; the step never depends on pace. `substeps` (1 in production)
// is set by the case runner's `--substeps 2` convergence diagnostic only, and is not checkpointed. The F1 checkpoint is
// parked (RC-40): `checkpoint()` raises `unsupported`. The E-2 valve-stop ledger is cut (a clamp in the travel law).
import type { Integrator, KernelSystem } from './integrator.ts'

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

const gridSlack = 1e-9 // xbuild:literal tolerance in scan periods for floating-point division, not a plant value (as integrator.ts)
const scanIndex = (t_s: number, scanPeriod_s: number) => Math.floor(t_s / scanPeriod_s + gridSlack)

/** Refuses a boundary step off the scan grid. */
// spec: model/computational-design-review.md#events-and-re-initialisation
// spec: model/operating-equations.md#events-and-restart-from-the-conserved-state
export const assertOnScanGrid = (events: ReadonlyArray<KernelEvent>, scanPeriod_s: number): void => {
  if (!(scanPeriod_s > 0)) throw new Error('unsupported: a scan period must be positive')
  const off = events.filter(e => Math.abs(e.t_s / scanPeriod_s - Math.round(e.t_s / scanPeriod_s)) > gridSlack)
  if (off.length > 0) throw new Error(`unsupported: ${off.map(e => `${e.kind} at ${e.t_s} s`).join(', ')} off the ${scanPeriod_s} s scan grid; the run is refused`)
}

/** id `f1-scan-rk4`, fidelity F1, behind the field's `Integrator`. A boundary source is right-continuous (a step at
 * t_e holds from t_e on): a step ending on a scan instant evaluates its last stage just before it, so each step sees
 * one boundary value and the change takes effect with the restart there. */
// spec: model/computational-design-review.md#integrator
// spec: model/operating-equations.md#stiffness-and-integration
export const createScanRk4Integrator = (options: ScanRk4Options): Integrator => {
  const { scanPeriod_s, substeps } = options
  if (!(Number.isInteger(substeps) && substeps >= 1)) throw new Error(`unsupported: substeps ${substeps}; a whole number of RK4 steps per scan`)
  assertOnScanGrid(options.boundarySteps, scanPeriod_s)
  const id = 'f1-scan-rk4'
  const rk4 = (system: KernelSystem, y: Float64Array, from_s: number, to_s: number): void => {
    const n = y.length
    const fresh = () => new Float64Array(n)
    const [k1, k2, k3, k4, stage] = [fresh(), fresh(), fresh(), fresh(), fresh()]
    const h = to_s - from_s
    const along = (k: Float64Array, factor: number) => { for (let i = 0; i < n; i++) stage[i] = y[i]! + factor * h * k[i]!; return stage }
    const end = to_s * (1 - Number.EPSILON) // the left limit of the step's end instant
    system.derivative(from_s, y, k1)
    system.derivative(from_s + h / 2, along(k1, 1 / 2), k2)
    system.derivative(from_s + h / 2, along(k2, 1 / 2), k3)
    system.derivative(end, along(k3, 1), k4)
    for (let i = 0; i < n; i++) y[i]! += h / 6 * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!) // xbuild:literal classical RK4 weights 1/6, 2/6, 2/6, 1/6
  }
  return {
    id, fidelity: 'F1', scanPeriod_s,
    advance: (system, from_s, to_s) => {
      if (system.events !== undefined) throw new Error('unsupported: event location is not built in f1-scan-rk4 (F1-RC03 has none to locate)')
      const y = Float64Array.from(system.state())
      let scans = 0
      // The state stands at the last scan instant; each interval between scans is integrated afresh (restart, E-3).
      for (let k = scanIndex(from_s, scanPeriod_s) + 1; k <= scanIndex(to_s, scanPeriod_s); k++) {
        const [start, stop] = [(k - 1) * scanPeriod_s, k * scanPeriod_s]
        for (let s = 0; s < substeps; s++) rk4(system, y, start + s * scanPeriod_s / substeps, s === substeps - 1 ? stop : start + (s + 1) * scanPeriod_s / substeps)
        system.setState(Float64Array.from(y))
        system.evaluate(stop, y)
        system.scan(stop)
        scans++
      }
      return { steps: scans * substeps, restarts: scans, scans }
    },
    checkpoint: () => { throw new Error('unsupported: the F1 checkpoint is parked (RC-40)') },
    restore: () => { throw new Error('unsupported: the F1 checkpoint is parked (RC-40)') },
  }
}
