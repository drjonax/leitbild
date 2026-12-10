// The integrator port (NUM; owner decision 2: the integrator sits behind an interface; owner Q3: one integrator per
// field). The pack's runtime and the headless case runner advance the kernel only through the field, which holds
// one integrator. The D4/D5 benchmark on it is provisional until S2.

/** The field's dynamic system: one differential state vector under one step-size control, the algebraic network
 * evaluated at a state, optional event functions, and the logic scans on the control-node grid (D-08). */
export interface KernelSystem {
  /** Length of the differential state; 0 at F0, where every volume is a zero-holdup split node. */
  readonly size: number
  readonly state: () => Float64Array
  readonly setState: (y: Float64Array) => void
  /** dy/dt at (t_s, y), written into dy. */
  readonly derivative: (t_s: number, y: Float64Array, dy: Float64Array) => void
  /** Brings the algebraic part (the network) to the state y at time t_s. */
  readonly evaluate: (t_s: number, y: Float64Array) => void
  /** Event functions; a sign change between steps is an event to locate. */
  readonly events?: ((t_s: number, y: Float64Array) => Float64Array) | undefined
  readonly onEvent?: ((t_s: number, index: number) => void) | undefined
  /** The logic scans of instant t_s, in the system's own scan order, not the integrator's. */
  readonly scan: (t_s: number) => void
}

export interface AdvanceReport {
  readonly steps: number
  readonly restarts: number
  readonly scans: number
}

/** What an integrator carries across a checkpoint so that a restored run continues as the unbroken one. */
export interface IntegratorState {
  readonly id: string
  readonly state: ReadonlyArray<number>
}

export interface Integrator {
  readonly id: string
  /** Model fidelity the integrator implements (D-05); the receipt's `fidelity`. */
  readonly fidelity: 'F0' | 'F1'
  /** Control-node scan period; scans fall on its whole multiples. */
  readonly scanPeriod_s: number
  readonly advance: (system: KernelSystem, from_s: number, to_s: number) => AdvanceReport
  readonly checkpoint: () => IntegratorState
  readonly restore: (saved: IntegratorState) => void
}

const gridSlack = 1e-9 // xbuild:literal tolerance in scan periods for floating-point division, not a plant value

/** F0 integrator: no differential state, so a step is one network evaluation on the control-node scan grid,
 * followed by that instant's scan. Events are located on the grid; there is nothing to restart. */
// spec: model/computational-design-review.md#integrator
export const createScanGridIntegrator = (scanPeriod_s: number): Integrator => {
  if (!(scanPeriod_s > 0)) throw new Error('unsupported: a scan period must be positive')
  const id = 'f0-scan-grid'
  return {
    id, fidelity: 'F0', scanPeriod_s,
    advance: (system, from_s, to_s) => {
      if (system.size !== 0) throw new Error('unsupported: the F0 integrator has no differential state to integrate')
      const y = system.state()
      let steps = 0
      // Scan instants are whole multiples of the period, so a pause boundary never shifts the grid. Indices are
      // counted on the grid, not by multiplying back, so 10.1 s on a 0.1 s grid is scan 101 despite rounding.
      const index = (t_s: number) => Math.floor(t_s / scanPeriod_s + gridSlack)
      for (let k = index(from_s) + 1; k <= index(to_s); k++) {
        const t = k * scanPeriod_s
        system.evaluate(t, y)
        system.scan(t)
        steps++
      }
      return { steps, restarts: 0, scans: steps }
    },
    checkpoint: () => ({ id, state: [] }),
    restore: saved => {
      if (saved.id !== id || saved.state.length !== 0) throw new Error(`unsupported: integrator state of ${saved.id} cannot restore ${id}`)
    },
  }
}
