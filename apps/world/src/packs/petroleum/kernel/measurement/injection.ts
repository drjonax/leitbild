// Failure injection and the S2 safety-node bindings (IC; unit `interfaces-rc53`; REL logic-rc53: measurement/ at 125).
// A failed indication is held from the failure's instant; truth is untouched (RC-53: 20LT5001 fails high, Q-PLAN53-3
// (a)). One wrapped measurement per platform, read by its loops and safety nodes alike (SP-03). A safety-node tag binds
// by its C&E row's `limit` key (W-19): 20LT5004 (LALL) reaches 20VA005's total level, not the failed 20LT5001.
import { one } from '../../blocks/reader.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { unsupported } from '../unsupported.ts'
import { bindingOf, type Measurement, type TagBinding } from './measurement.ts'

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

/** A platform's one measurement with its failures: built before the start with none; `arm` sets them once (t = 0⁺). */
export interface ArmableMeasurement extends Measurement { readonly arm: (failures: ReadonlyArray<SignalFailure>) => void }

/** Fail-high of `tag` at its signal row's `rangeHigh_si` (op01-signals-s2, codegen), quality good, from `from_s`. */
// spec: interfaces/signal-register.md#measurements-and-states
// spec: connections/hub-inlet-and-slug-catcher.md#measurement-control-and-failure
export const failHigh = (tag: string, from_s: number): SignalFailure => {
  const value = one(op01SignalsS2.get('signals') as ReadonlyArray<{ readonly tagId: string; readonly rangeHigh_si?: unknown }>, row => row.tagId === tag, `op01-signals-s2 row ${tag}`).rangeHigh_si
  if (typeof value !== 'number') return unsupported('code-logic', `injection.ts: fail-high of ${tag} (op01-signals-s2 rangeHigh_si absent)`)
  return { kind: 'held', tag, value, quality: 'good', from_s, label: 'fail-high at rangeHigh_si (Q-PLAN53-3)' }
}

/** `measurement` wrapped once per platform: after `arm`, a failed tag reads its held value for samples after `from_s`.
 * Refused: a second `arm`, two failures on one tag, a failure on a tag never bound (at the next sample). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const withFailures = (measurement: Measurement): ArmableMeasurement => {
  let byTag: ReadonlyMap<string, SignalFailure> | undefined
  return {
    arm: failures => {
      if (byTag !== undefined) return unsupported('code-logic', 'injection.ts: a second arming of one measurement')
      byTag = new Map(failures.map(failure => [failure.tag, failure]))
      if (byTag.size !== failures.length) unsupported('code-logic', 'injection.ts: two failures on one tag')
    },
    has: tag => measurement.has(tag),
    sample: (t_s, truth) => { measurement.sample(t_s, truth); for (const tag of byTag?.keys() ?? []) measurement.read(tag) },
    read: tag => {
      const indication = measurement.read(tag)
      const failure = byTag?.get(tag)
      return failure !== undefined && indication.sampled_s > failure.from_s ? { ...indication, value: failure.value } : indication
    },
    saveState: () => measurement.saveState(),
    loadState: saved => { measurement.loadState(saved) },
  }
}

const tripKey = /^(op01-s-mp-separator#|op01-s-hub-inlet#)(oilBayLevel|interfaceLevel|level)Trip(?:Low|High)_m$/
const stackKey = /^op01-design-basis-s2#pressureStacksS2\[volumeId=[^\]]+\]\.trip(?:Low|High)Pressure_Pa$/

/** With the separation as joined parts, the trip keys of its other vessels and of the S1 stacks besides. */
const separationTripKey = /^(op01-s-hp-separator#|op01-s-lp-separator#|op01-s-coalescer-stabilisation#)(oilBayLevel|interfaceLevel|level)Trip(?:Low|High)_m$/
const separationStackKey = /^op01-design-basis#pressureStacks\[volumeId=[^\]]+\]\.trip(?:Low|High)Pressure_Pa$/

/** Whether `tripBindingOf` binds `limit` (an F2 volume's trip key; the part's truth may still lack the variable). */
// spec: interfaces/signal-register.md#measurements-and-states
export const tripBindable = (limit: string, separation = false): boolean => stackKey.test(limit) || tripKey.test(limit) || (separation && (separationStackKey.test(limit) || separationTripKey.test(limit)))

/** A safety-node transmitter's binding by its row's `limit`: a 20VA005 or 20VA002 trip key, or an S2 pressure stack
 * (the line's: its first cell from the `from` end, 13PT0011, Q-PLAN14-2 (a)). With
 * `separation` those of `separationTripKey` and `separationStackKey` too. Any other key is refused. */
// spec: interfaces/signal-register.md#measurements-and-states
// spec: connections/multiphase-pipeline.md#measurement-control-and-failure
export const tripBindingOf = (tag: string, limit: string, separation = false): TagBinding => {
  if (stackKey.test(limit) || (separation && separationStackKey.test(limit))) return bindingOf(tag, limit)
  if (tripKey.test(limit)) return bindingOf(tag, limit.replace(tripKey, '$1$2Normal_m'))
  if (separation && separationTripKey.test(limit)) return bindingOf(tag, limit.replace(separationTripKey, '$1$2Normal_m'), true)
  return unsupported('code-logic', `injection.ts: the trip binding of ${tag} by ${limit}`)
}
