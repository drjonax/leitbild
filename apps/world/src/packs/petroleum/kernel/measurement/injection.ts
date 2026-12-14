// Failure injection and the S2 safety-node bindings (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`;
// REL plan-rc53-rc13-rc14: one held value and the quality flag, measurement/ at 100). A failed transmitter's indication
// is held at a value with a quality from the failure's instant on; truth is untouched. RC-53 (owner Q-PLAN53-3 (a)):
// 20LT5001 fails high, held at op01-signals-s2#signals[tagId=OP01.S.20LT5001].rangeHigh_si with quality good (an
// undetected failure inside the range), from t = 0⁺: samples at t > from_s read it, the start never does. A safety-node
// tag binds by its C&E row's `limit` key, as the S1 tags do (W-19), so 20LT5004 (LALL) reaches the total level of
// 20VA005, not the failed 20LT5001. 13PT0011 binds to the line's first cell from the Carl-Gustaf end (Q-PLAN14-2 (a)).
import { unsupported } from '../unsupported.ts'
import type { Measurement, TagBinding } from './measurement.ts'

export type IndicationQuality = 'good'

/** A transmitter failure: `tag`'s indication held at `value` with `quality` for samples after `from_s`. */
export interface SignalFailure {
  readonly kind: 'held'
  readonly tag: string
  readonly value: number
  readonly quality: IndicationQuality
  readonly from_s: number
  readonly label: 'fail-high at rangeHigh_si (Q-PLAN53-3)'
}

/** Fail-high of `tag` at its signal row's `rangeHigh_si` (op01-signals-s2, codegen), quality good, from `from_s`. */
// spec: interfaces/signal-register.md#measurements-and-states-s2
// spec: connections/hub-inlet-and-slug-catcher.md#measurement-control-and-failure
export const failHigh = (tag: string, from_s: number): SignalFailure => unsupported('code-measurement-injection', `fail-high of ${tag} from ${from_s} s`)

/** `measurement` with the failures applied at `read` (each failed tag reads its held value once a sample after
 * `from_s` exists); a failure on a tag never bound is refused. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const withFailures = (measurement: Measurement, failures: ReadonlyArray<SignalFailure>): Measurement => unsupported('code-measurement-injection', `${failures.length} failures on ${typeof measurement}`)

/** The binding of a safety-node transmitter by its C&E row's `limit` key: a vessel trip key (`<fence>#level…Trip…_m`)
 * or a pressure stack (`op01-design-basis(-s2)#pressureStacks(S2)[volumeId=<id>].<key>_Pa`); `pressure.<line itemId>`
 * is the line's first cell from its `from` end (Q-PLAN14-2 (a)). Any other key is refused. */
// spec: interfaces/signal-register.md#measurements-and-states-s2
// spec: connections/multiphase-pipeline.md#measurement-control-and-failure
export const tripBindingOf = (tag: string, limit: string): TagBinding => unsupported('code-measurement-injection', `the trip binding of ${tag} by ${limit}`)
