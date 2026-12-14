// Failure injection and the S2 safety-node bindings (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`;
// REL plan-rc53-rc13-rc14: one held value and the quality flag, measurement/ at 100). A failed transmitter's indication
// is held at a value with a quality from the failure's instant on; truth is untouched. RC-53 (owner Q-PLAN53-3 (a)):
// 20LT5001 fails high, held at op01-signals-s2#signals[tagId=OP01.S.20LT5001].rangeHigh_si with quality good (an
// undetected failure inside the range), from t = 0⁺: samples at t > from_s read it, the start never does. A safety-node
// tag binds by its C&E row's `limit` key, as the S1 tags do (W-19), so 20LT5004 (LALL) reaches the total level of
// 20VA005, not the failed 20LT5001. 13PT0011 binds to the line's first cell from the Carl-Gustaf end (Q-PLAN14-2 (a)).
import { one } from '../../blocks/reader.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { unsupported } from '../unsupported.ts'
import { bindingOf, type Measurement, type TagBinding } from './measurement.ts'

export type IndicationQuality = 'good'

/** A transmitter failure: `tag`'s indication held at `value` with `quality` for samples after `from_s`. */
export interface SignalFailure {
  readonly kind: 'held'; readonly tag: string; readonly value: number; readonly quality: IndicationQuality; readonly from_s: number
  readonly label: 'fail-high at rangeHigh_si (Q-PLAN53-3)'
}

/** Fail-high of `tag` at its signal row's `rangeHigh_si` (op01-signals-s2, codegen), quality good, from `from_s`. */
// spec: interfaces/signal-register.md#measurements-and-states-s2
// spec: connections/hub-inlet-and-slug-catcher.md#measurement-control-and-failure
export const failHigh = (tag: string, from_s: number): SignalFailure => {
  const value = one(op01SignalsS2.get('signals') as ReadonlyArray<{ readonly tagId: string; readonly rangeHigh_si?: unknown }>, row => row.tagId === tag, `op01-signals-s2 row ${tag}`).rangeHigh_si
  if (typeof value !== 'number') return unsupported('code-measurement-injection', `fail-high of ${tag}: op01-signals-s2 rangeHigh_si absent`)
  return { kind: 'held', tag, value, quality: 'good', from_s, label: 'fail-high at rangeHigh_si (Q-PLAN53-3)' }
}

/** `measurement` with the failures applied at `read` (each failed tag reads its held value once a sample after
 * `from_s` exists); a failure on a tag never bound is refused. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const withFailures = (measurement: Measurement, failures: ReadonlyArray<SignalFailure>): Measurement => {
  const byTag = new Map(failures.map(failure => [failure.tag, failure]))
  if (byTag.size !== failures.length) return unsupported('code-measurement-injection', 'two failures on one tag')
  return {
    sample: (t_s, truth) => { measurement.sample(t_s, truth); for (const tag of byTag.keys()) measurement.read(tag) },
    read: tag => {
      const indication = measurement.read(tag)
      const failure = byTag.get(tag)
      return failure !== undefined && indication.sampled_s > failure.from_s ? { ...indication, value: failure.value } : indication
    },
  }
}

const tripKey = /^(op01-s-(?:hp|mp)-separator#|op01-s-hub-inlet#)(oilBayLevel|interfaceLevel|level)Trip(?:Low|High)_m$/
const stackKey = /^op01-design-basis(?:-s2)?#pressureStacks(?:S2)?\[volumeId=[^\]]+\]\.trip(?:Low|High)Pressure_Pa$/

/** The binding of a safety-node transmitter by its C&E row's `limit` key: a vessel trip key (`<fence>#level…Trip…_m`)
 * or a pressure stack (`op01-design-basis(-s2)#pressureStacks(S2)[volumeId=<id>].<key>_Pa`); `pressure.<line itemId>`
 * is the line's first cell from its `from` end (Q-PLAN14-2 (a)). Any other key is refused. */
// spec: interfaces/signal-register.md#measurements-and-states-s2
// spec: connections/multiphase-pipeline.md#measurement-control-and-failure
export const tripBindingOf = (tag: string, limit: string): TagBinding => {
  if (stackKey.test(limit)) return bindingOf(tag, limit)
  if (tripKey.test(limit)) return bindingOf(tag, limit.replace(tripKey, '$1$2Normal_m'))
  return unsupported('code-measurement-injection', `the trip binding of ${tag} by ${limit}`)
}
