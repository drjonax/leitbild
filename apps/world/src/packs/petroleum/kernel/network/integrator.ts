// The integrator port (NUM; owner decision 2: the integrator sits behind an interface). The pack's runtime and the
// headless case runner both advance the kernel only through it. The D4/D5 benchmark on it is provisional until S2.

export interface KernelSystem {
  /** Size of the differential state; 0 at L0, where every volume is a zero-holdup split node. */
  readonly differentialSize: number
  /** Brings the algebraic part (the network) to the state at time t_s. */
  readonly evaluate: (t_s: number) => void
  /** Logic scans due in (from_s, to_s], run in order at their instants. */
  readonly scan: (t_s: number) => void
}

export interface AdvanceReport {
  readonly steps: number
  readonly restarts: number
  readonly scans: number
}

export interface Integrator {
  readonly id: string
  readonly advance: (system: KernelSystem, from_s: number, to_s: number) => AdvanceReport
}

const gridSlack = 1e-9 // numeric: tolerance in scan periods for floating-point division, not a plant value

/** L0 integrator: no differential state, so a step is one network evaluation on the control-node scan grid,
 * followed by that instant's scan. Events are located on the grid; there is nothing to restart. */
// spec: model/computational-design-review.md#integrator
export const createScanGridIntegrator = (scanPeriod_s: number): Integrator => {
  if (!(scanPeriod_s > 0)) throw new Error('unsupported: a scan period must be positive')
  return {
    id: 'l0-scan-grid',
    advance: (system, from_s, to_s) => {
      if (system.differentialSize !== 0) throw new Error('unsupported: the L0 integrator has no differential state to integrate')
      let steps = 0
      // Scan instants are whole multiples of the period, so a pause boundary never shifts the grid. Indices are
      // counted on the grid, not by multiplying back, so 10.1 s on a 0.1 s grid is scan 101 despite rounding.
      const index = (t_s: number) => Math.floor(t_s / scanPeriod_s + gridSlack)
      for (let k = index(from_s) + 1; k <= index(to_s); k++) {
        const t = k * scanPeriod_s
        system.evaluate(t)
        system.scan(t)
        steps++
      }
      return { steps, restarts: 0, scans: steps }
    },
  }
}
