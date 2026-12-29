// The flow law of a link at a small, zero or reversed pressure drop (CR-50). Below Δp_reg every link's law W(Δp) is the
// odd cubic that matches it in value and slope at Δp_reg, so the flow is zero at zero difference with a finite slope.
import { op01OperatingEquations } from '../../blocks/op01-operating-equations.ts'

let trialLimit_Pa: number | undefined
/** TRIAL, off by default (tools/small-tests.ts `--low-drop`): another Δp_reg for this process; no argument takes it away. */
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const setTrialLowDropLimit = (limit_Pa?: number): void => { trialLimit_Pa = limit_Pa }
let trialBlend_Pa: number | undefined
/** TRIAL, off by default (tools/small-tests.ts `--blend-donor`): the pressure difference within which a line's end link
 * carries both sides' fluid at once; no argument takes it away. */
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const setTrialDonorBlend = (width_Pa?: number): void => { trialBlend_Pa = width_Pa }
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const trialDonorBlend_Pa = (): number | undefined => trialBlend_Pa
/** Δp_reg, Pa: a numerical parameter of the page. */
export const lowDropLimit_Pa = (): number => trialLimit_Pa ?? op01OperatingEquations.get('valveLowDropRegularisation_Pa')

/** n = d ln W / d ln Δp at Δp_reg is the slope between these two multiples of it: exact for a power law, and wide enough
 * that the rounding of W doesn't show. */
const either = Math.SQRT2 // xbuild:literal numerical: secant half-width in ln Δp

/** W at drop s·Δp_reg from the law's own flow and exponent at Δp_reg: W_reg (a s + (1 − a) s³), a = (3 − n)/2. */
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const lowDropFlow = (drop_Pa: number, law: (drop_Pa: number) => number): number => {
  const limit = lowDropLimit_Pa()
  if (drop_Pa >= limit) return law(drop_Pa)
  if (drop_Pa === 0) return 0
  const W = law(limit)
  if (W === 0) return 0
  const n = Math.log(law(limit * either) / law(limit / either)) / (2 * Math.log(either))
  const a = (3 - n) / 2, s = drop_Pa / limit
  return W * (a * s + (1 - a) * s ** 3)
}

/** A link's pressure difference at an evaluation, first side less second, and the Δp_reg beyond which its law is its own. */
export interface LinkDrop { readonly drop_Pa: number; readonly limit_Pa: number }

/** The fraction of a Newton step at which the first link carried from beyond Δp_reg to the other sign lands on zero
 * difference, by the secant between the step's ends; undefined where the step carries none across. */
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const fractionToZero = (before: ReadonlyArray<LinkDrop>, after: ReadonlyArray<LinkDrop>): number | undefined => {
  let fraction: number | undefined
  before.forEach(({ drop_Pa: b, limit_Pa }, k) => {
    const a = after[k]!.drop_Pa
    if (Math.abs(b) >= limit_Pa && Math.sign(a) === -Math.sign(b)) fraction = Math.min(fraction ?? 1, b / (b - a))
  })
  return fraction
}

/** Whether any link that has a difference has changed its sign. */
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const crossesZero = (before: ReadonlyArray<LinkDrop>, after: ReadonlyArray<LinkDrop>): boolean =>
  before.some(({ drop_Pa }, k) => drop_Pa !== 0 && Math.sign(after[k]!.drop_Pa) === -Math.sign(drop_Pa))
