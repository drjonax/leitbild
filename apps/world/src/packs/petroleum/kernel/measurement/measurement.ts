// Measurement at F1-RC03 (IC; interface by SE at plan-RC-03, body in code-measurement): an indication is the truth
// variable sampled at the control-node scan and held until the next (zero-order hold). Lag and noise are cut (REL
// plan-2). A fixed binding: a tag is bound to the variable its referencing key names (a loop's set-point ref, an
// alarm's limit), for the 20VA001 level, interface and oil-bay keys and the pressure stack; any other key raises.
// `travel.*` ids are parked to RC-04.
import type { ProcessValues } from '../network/subsystem.ts'

/** Truth variable ids on the read port (`ProcessValues.read`); `<volumeId>` is the kernel volume. */
export type VariableId = `pressure.${string}` | `level.${string}` | `interfaceLevel.${string}` | `oilBayLevel.${string}`

export interface Indication {
  readonly tag: string
  readonly variableId: VariableId
  readonly value: number
  /** The scan instant the value was sampled at. */
  readonly sampled_s: number
}

export interface TagBinding {
  readonly tag: string
  readonly variableId: VariableId
}

/** Sampled at every control-node scan before the loops; logic reads indications only, never truth. */
export interface Measurement {
  readonly sample: (t_s: number, truth: ProcessValues) => void
  /** The held indication of `tag`; a tag never bound, or read before the first sample, raises. */
  readonly read: (tag: string) => Indication
}

/** The variable a block reference names (`op01-s-hp-separator#oilBayLevelNormal_m` → `oilBayLevel.20VA001`,
 * `op01-design-basis#pressureStacks[volumeId=20VA001].<key>` → `pressure.20VA001`); any other raises `unsupported`.
 * W-19: alarm tags (20LT1004–1006) and loop tags (20LT1001–1003) bind by their key, so both reach the same variable. */
// spec: systems/separation/hp-separator.md#instrumentation-and-visibility
export const bindingOf = (tag: string, reference: string): TagBinding => {
  throw new Error('unsupported: bindingOf is built in code-measurement')
}

/** A tag bound to two different variables is refused. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createMeasurement = (bindings: ReadonlyArray<TagBinding>): Measurement => {
  throw new Error('unsupported: createMeasurement is built in code-measurement')
}
