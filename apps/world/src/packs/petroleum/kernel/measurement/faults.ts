// Transmitter faults on demand (op01-instrument-model#failureSignatures): frozen, drifting, biased, unavailable. A fault changes one
// signal's reading for every reader (loops, safety nodes, alarms, permissives); the truth is untouched and no alarm is
// written. One fault per class and signal: a new one takes the old one's place, and bias and drift add. A signal
// without a fault passes unchanged, bit for bit. An unavailable signal keeps its last value and says so (`quality`): a trip
// on it acts unless a second reading stands beside it, a loop on it holds its output. Not built: dropout (no refresh schedule to miss).
import { op01InstrumentModel } from '../../blocks/op01-instrument-model.ts'
import { op01Signals } from '../../blocks/op01-signals.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { one } from '../../blocks/reader.ts'
import { tripPairs } from '../logic/trip-pairs.ts'
import { unsupported } from '../unsupported.ts'
import type { Indication, Measurement } from './measurement.ts'

export type SignalFaultClass = 'frozen' | 'drift' | 'bias' | 'unavailable'
/** `size`: bias, a signed fraction of the calibrated span; drift, that fraction per second. Absent, the page's default. */
export interface SignalFaultRequest { readonly fault: SignalFaultClass; readonly size?: number | undefined }
interface SignalFault { readonly from_s: number; readonly until_s: number; readonly size: number; readonly held?: Indication | undefined }
interface Span { readonly low: number; readonly high: number; readonly accuracy: number }
export type SavedFaults = ReadonlyArray<readonly [string, ReadonlyArray<readonly [SignalFaultClass, SignalFault]>]>

export interface SignalFaults {
  /** Why the request can't be met; undefined where it can. */
  readonly refusal: (tag: string, request: SignalFaultRequest) => string | undefined
  /** From the sample at `t_s` on; `last` is the reading before it, which a frozen signal keeps. */
  readonly inject: (tag: string, request: SignalFaultRequest, t_s: number, last: Indication) => void
  readonly remove: (tag: string, fault?: SignalFaultClass) => void
  /** `measurement` with the faults in force; the readers see only this one. */
  readonly on: (measurement: Measurement) => Measurement
  readonly active: () => ReadonlyArray<{ readonly tag: string; readonly fault: SignalFaultClass; readonly from_s: number }>
  readonly saveState: () => SavedFaults
  readonly loadState: (saved: SavedFaults) => void
}

const signature = (failureClass: SignalFaultClass) => one(op01InstrumentModel.get('failureSignatures') as ReadonlyArray<{ readonly failureClass: string; readonly parameters: Readonly<Record<string, unknown>> }>, s => s.failureClass === failureClass, `op01-instrument-model#failureSignatures[failureClass=${failureClass}]`).parameters
const number = (failureClass: SignalFaultClass, key: string): number => { const v = signature(failureClass)[key]; return typeof v === 'number' ? v : unsupported('a contract change', `op01-instrument-model#failureSignatures ${failureClass}.${key}`) }
/** A trip's second reading that stands in a later register block has the range of the first, as it has there (op01-signals-s5 and -s6b). */
const spanOf = (tag: string): Span | undefined => {
  const row = ([...op01SignalsS2.get('signals'), ...op01Signals.get('signals')] as ReadonlyArray<Readonly<Record<string, unknown>>>).find(r => r.tagId === tag && r.kind === 'measurement')
  const first = row === undefined ? tripPairs().find(pair => pair.secondTag === tag)?.firstTag : undefined
  if (first !== undefined) return spanOf(first)
  return typeof row?.rangeLow_si === 'number' && typeof row.rangeHigh_si === 'number' ? { low: row.rangeLow_si, high: row.rangeHigh_si, accuracy: Number(row.accuracy_si ?? 0) } : undefined
}
const defaultSize = (fault: SignalFaultClass): number => (fault === 'frozen' || fault === 'unavailable' ? 0 : (signature(fault).signDefault === 'negative' ? -1 : 1) * number(fault, fault === 'bias' ? 'offset_fraction' : 'driftRate_fraction_per_s'))

/** The faults of one platform's signals. */
// spec: model/instrumentation.md#failures-that-can-be-injected
// spec: model/instrumentation.md#faults
export const createSignalFaults = (): SignalFaults => {
  let faults = new Map<string, Map<SignalFaultClass, SignalFault>>()
  const readings = new Map<string, Indication>()
  const read = (raw: Indication, on: ReadonlyMap<SignalFaultClass, SignalFault>): Indication => {
    const { low, high } = spanOf(raw.tag)!, span = high - low, t = raw.sampled_s
    const live = (kind: SignalFaultClass) => { const f = on.get(kind); return f !== undefined && t >= f.from_s && t < f.until_s ? f : undefined }
    const gone = live('unavailable')
    if (gone !== undefined) return { ...gone.held!, sampled_s: t, quality: 'unavailable' }
    const frozen = live('frozen'), bias = live('bias'), drift = live('drift')
    if (frozen !== undefined) return { ...frozen.held!, sampled_s: t }
    if (bias === undefined && drift === undefined) return raw
    const x = raw.value + span * ((bias?.size ?? 0) + (drift === undefined ? 0 : drift.size * (t - drift.from_s)))
    const value = Math.min(Math.max(x, low - op01InstrumentModel.get('saturationLow_fraction') * span), high + op01InstrumentModel.get('saturationHigh_fraction') * span)
    return { ...raw, value, ...(value < low || value > high ? { quality: 'outside-hard-range' as const } : {}) }
  }
  return {
    refusal: (tag, { fault, size }) => {
      const span = spanOf(tag)
      if (span === undefined) return `${tag} is no transmitter with a calibrated range`
      if (size === undefined) return undefined
      if (fault === 'frozen' || fault === 'unavailable') return `${tag}: a ${fault} signal takes no size`
      const [min, max] = fault === 'drift' ? [number('drift', 'driftRateMin_fraction_per_s'), number('drift', 'driftRateMax_fraction_per_s')]
        : [Math.max(number('bias', 'offsetMin_fraction'), number('bias', 'offsetMinOverAccuracy_dimensionless') * span.accuracy / (span.high - span.low)), number('bias', 'offsetMax_fraction')]
      return Math.abs(size) >= min && Math.abs(size) <= max ? undefined : `${tag}: a ${fault} of ${size} is outside ±${min} to ±${max} of span${fault === 'drift' ? ' per second' : ''}`
    },
    inject: (tag, { fault, size }, t_s, last) => {
      const until_s = fault === 'frozen' ? t_s + number('frozen', 'duration_s') : Infinity
      faults = new Map(faults).set(tag, new Map(faults.get(tag)).set(fault, { from_s: t_s, until_s, size: size ?? defaultSize(fault), ...(fault === 'frozen' || fault === 'unavailable' ? { held: last } : {}) }))
    },
    remove: (tag, fault) => {
      const left = new Map(faults.get(tag))
      if (fault === undefined) left.clear(); else left.delete(fault)
      faults = new Map(faults); readings.delete(tag)
      if (left.size === 0) faults.delete(tag); else faults.set(tag, left)
    },
    on: measurement => ({
      ...measurement,
      sample: (t_s, truth) => { measurement.sample(t_s, truth); for (const [tag, on] of faults) readings.set(tag, read(measurement.read(tag), on)) },
      read: tag => readings.get(tag) ?? measurement.read(tag),
      loadState: saved => { measurement.loadState(saved); readings.clear(); for (const [tag, on] of faults) readings.set(tag, read(measurement.read(tag), on)) },
    }),
    active: () => [...faults].flatMap(([tag, on]) => [...on].map(([fault, { from_s }]) => ({ tag, fault, from_s }))),
    saveState: () => [...faults].map(([tag, on]) => [tag, [...on]] as const),
    loadState: saved => { faults = new Map(saved.map(([tag, on]) => [tag, new Map(on)])); readings.clear() },
  }
}
