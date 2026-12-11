// CA level and interface loops at F1-RC03 (IC; interface by SE at plan-RC-03, body in code-controllers): the
// discrete positional PI with back-calculation at the control-node scan, `action`, split range, modes auto and
// manual with bumpless switching both ways, a bumpless start from the hot reference's `controllerOutput_fraction`.
// Loops: 20LIC1001, 20LIC1002. A loop with `trackingTriggers` is refused until its signal source exists. Level
// set-point writes are parked (RC-04).
import type { Indication, VariableId } from '../measurement/measurement.ts'
import type { WriteCommand, WriteResult } from '../network/subsystem.ts'

export type LoopMode = 'auto' | 'manual'

/** Logic state of a CA loop (not part of y); owner: controllers. */
export interface ControllerState {
  loopTag: string
  mode: LoopMode
  setPoint: number
  /** Output fraction 0..1 before the split range. */
  output: number
  integral: number
}

export interface SplitRangeLeg {
  readonly valveTag: string
  readonly outputStart_fraction: number
  readonly outputEnd_fraction: number
}

/** A CA loop as the law reads it, from an op01-loops-separation#loops element. A `single` loop has one leg over the
 * whole output. */
export interface LevelLoop {
  readonly loopTag: string
  readonly controlledVariableTag: string
  readonly variableId: VariableId
  readonly action: 'direct' | 'reverse'
  readonly proportionalGain_si: number
  readonly integralTime_s: number
  readonly legs: ReadonlyArray<SplitRangeLeg>
  readonly modes: ReadonlyArray<LoopMode>
  readonly setPointRangeLow_si: number
  readonly setPointRangeHigh_si: number
}

/** The loop element resolved; refused: a template other than CA, a nonzero derivative time, `trackingTriggers`. */
// spec: control/loops-separation.md#level-and-interface-loops
// spec: control/loops-separation.md#selected-values
export const levelLoop = (element: Readonly<Record<string, unknown>>, variableId: VariableId): LevelLoop => {
  throw new Error('unsupported: levelLoop is built in code-controllers')
}

/** Auto at the set point with the integral chosen so the first output equals the hot reference's output (bumpless). */
// spec: systems/separation/hp-separator.md#control
export const startController = (loop: LevelLoop, setPoint: number, output_fraction: number, indication: Indication): ControllerState => {
  throw new Error('unsupported: startController is built in code-controllers')
}

/** One scan of the CA law on the indication (auto only; manual holds the output). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const scanController = (loop: LevelLoop, state: ControllerState, indication: Indication, scanPeriod_s: number): void => {
  throw new Error('unsupported: scanController is built in code-controllers')
}

/** Each leg's valve demand (fraction) from the output. */
// spec: control/loops-separation.md#split-ranges-of-the-water-valves
export const valveDemands = (loop: LevelLoop, output: number): ReadonlyArray<{ readonly valveTag: string; readonly demand_fraction: number }> => {
  throw new Error('unsupported: valveDemands is built in code-controllers')
}

/** Validates a write at `write` time (refusals `mode-not-allowed`, `out-of-range`); the subsystem queues it and calls
 * `applyWrite` at the next scan. A `set-point` write to a level loop is refused (parked to RC-04). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const validateWrite = (loop: LevelLoop, command: WriteCommand): WriteResult => {
  throw new Error('unsupported: validateWrite is built in code-controllers')
}

/** Applies a validated mode write, bumpless: manual takes `output` (or holds), auto re-seeds the integral. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const applyWrite = (loop: LevelLoop, state: ControllerState, command: WriteCommand, indication: Indication): void => {
  throw new Error('unsupported: applyWrite is built in code-controllers')
}
