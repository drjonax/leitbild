// RC-14, hub PSD with the hub-to-wellhead signal failed (NUM with IC; interface by SE, xbuild 2026-12-12-s2, unit
// `interfaces-rc53`; plan-RC-14 with owner Q-PLAN14-1/2/3 (a), 14-5 (b), 14-6 (a), D2-57, D2-58, D2-61, D2-64, D2-65;
// REL plan-rc53-rc13-rc14). Two points, RC-50's held parameters and rf1, each started by init-f2 (20VA002's p held,
// D2-40). At t = 0⁺ the field is armed: OP01.S.NODE.PSD-1 and OP01.CG.NODE.PSD-1 compiled (ESD nodes as data), the
// received input at the CG node stuck at no demand (no cross.ts, D2-61), and the press of `PSD-manual-silvia-cr`. The
// run ends by D2-58's rule with the owner's n (Q-PLAN14-6 (a), D2-65 amended): after the last wing or master reaches
// travel 0, once 13PT0011 has not risen above a band over n consecutive safety-node scans (a fall or a plateau confirms
// the maximum; the band is Q-CASE14-2's, D2-68: `rc52RelativeChangeLimit` × p), or at the cap (D2-67: D2-41's rc52Cap_s
// after the step, a D2-54 stop, the peak absent 'maximum not confirmed: cap (D2-41)'). Not confirmed, the run carries
// 13PT0011's trace after the last closure (D2-68), and streams it per 60 s window to a sink (the runner's --trace-out). Keys: the peak at 13PT0011's
// binding (the line's first cell, Q-PLAN14-2 (a)) against each point's reference, the largest |Δ| (expected red,
// Q-PLAN14-1 (a), CR-51), measured only once the fall is confirmed; isolation from the CG LB.PSD latch to the last wing
// or master at travel 0 (Q-PLAN14-3 (a)) minus the reference (30.1 s), as |Δ|; the final-element, level and limit counts.
// A stop (Rc52Stop's shape, D2-54): at the departure link's zero-drop regime it names CR-50 and the peak is absent with
// the owner's wording unless confirmed; a choke HY-4 stop before closure leaves isolation, final-element and limit keys
// absent, and the level key too if before the CG latch (D2-64). No `--cells-doubled` (Q-PLAN14-5 (b)). Logged: 20XV5003
// closed → PAHH, totals, pre-trip, rise rate over PAH–PAHH against the block's, criticality, HY-4 ranges, XGL times,
// the max over all cells, last closure to the confirmed maximum, to the stop or to the cap, logged states (D2-51),
// the MP hold's switches (D2-66).
import type { FieldWarning, SavedField } from '../network/field.ts'
import { op01CMultiphasePipeline } from '../../blocks/op01-c-multiphase-pipeline.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01SignalsS2 } from '../../blocks/op01-signals-s2.ts'
import { one } from '../../blocks/reader.ts'
import { endStateErrors, expectedEndState } from '../logic/levels.ts'
import type { SafetyArming, SafetyNodeRecord } from '../logic/safety-node.ts'
import type { OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { F2AdvanceReport } from '../network/integrator-f2.ts'
import type { StartResidual } from '../network/init-f2.ts'
import type { LoggedStateEntry } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import type { CaseKeyResult } from './keys.ts'
import { connectedFieldAt, heldAtPoint, rc47PreRun_s, type Rc47PointInput } from './rc47.ts'
import { rc52Cap_s, rc52RelativeChangeLimit, type Rc52Stop } from './rc52.ts'
import { reached, referenceItems, transientRun } from './rc53.ts'

export const rc14Points = ['RC-50', 'rf1'] as const
export type Rc14Point = typeof rc14Points[number]
export const rc14KeyNames = ['rc14LinePeakPressureError_Pa', 'rc14WellIsolationTimeError_s', 'rc14FinalElementError_count', 'rc14ShutdownLevelError_count', 'rc14LimitExceedanceError_count'] as const
export type Rc14Key = CaseKeyResult & { readonly labels?: ReadonlyArray<'on-off without C (Q-PLAN53-4)' | 'final element at F0 (logic only)' | 'T90 not modelled (logged)' | 'bound reference (W2-39, CR-51)'> }

/** Q-PLAN14-6 (a), D2-65: n of the end rule. */
export const rc14FallScans = 10 // xbuild:literal owner Q-PLAN14-6: scans 13PT0011 must fall after its maximum (1 s at the 0.1 s safety-node scan); CR-44
/** The owner's wording for a peak not confirmed before a CR-50 stop (Q-PLAN14-6 (a)). */
export const rc14PeakNotConfirmed = 'maximum not confirmed: stopped at the departure link, CR-50'
/** The owner's wording for a peak not confirmed before the cap (D2-65 amended, D2-67). */
export const rc14PeakCapReason = 'maximum not confirmed: cap (D2-41)'

/** A point's run cap after the step and the ruling it comes from (Q-CASE14-1). */
export interface Rc14Cap { readonly cap_s: number; readonly source: string }
/** The owner's answer to Q-CASE14-1 (a), D2-67: D2-41's cap, `rc52Cap_s` (3 600 s simulated after the step). */
export const rc14CapRuling: Rc14Cap | undefined = { cap_s: rc52Cap_s, source: 'owner Q-CASE14-1 (a), D2-67: rc52Cap_s (D2-41)' }
/** The cap a run uses: the ruling's; no ruling, or a cap not positive, refuses (no default, no smoke cap). */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14Cap = (ruling: Rc14Cap | undefined = rc14CapRuling): Rc14Cap =>
  ruling === undefined ? unsupported('owner Q-CASE14-1', 'the RC-14 run cap (no ruling yet)') : ruling.cap_s > 0 ? ruling : unsupported('owner Q-CASE14-1', `an RC-14 cap of ${ruling.cap_s} s (${ruling.source})`)

/** The band "not rising" is judged within (D2-65 amended): relative (× the pressure at the window's start) or absolute,
 * Pa, with the ruling it comes from. */
export interface Rc14Band { readonly kind: 'relative' | 'absolute'; readonly value: number; readonly source: string }
/** The owner's answer to Q-CASE14-2 (a), D2-68: D2-07 (ii)'s relative-change limit, `rc52RelativeChangeLimit`, × p. */
export const rc14BandRuling: Rc14Band | undefined = { kind: 'relative', value: rc52RelativeChangeLimit, source: 'owner Q-CASE14-2 (a), D2-68: rc52RelativeChangeLimit (D2-07 (ii))' }
/** The band a run uses: the ruling's; no ruling, or a band not finite and positive, refuses (no default). */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14Band = (ruling: Rc14Band | undefined = rc14BandRuling): Rc14Band =>
  ruling === undefined ? unsupported('owner Q-CASE14-2', 'the RC-14 plateau band (no ruling yet)') : Number.isFinite(ruling.value) && ruling.value > 0 ? ruling : unsupported('owner Q-CASE14-2', `an RC-14 band of ${ruling.value} (${ruling.source})`)
/** The band in Pa at a pressure. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const bandAt = (band: Pick<Rc14Band, 'kind' | 'value'>, pressure_Pa: number): number => (band.kind === 'relative' ? band.value * Math.abs(pressure_Pa) : band.value)

/** D2-58's end rule with n and the band (`source`: the ruling); the gate accepts only `rc14FallScans` and the ruled band. */
export interface Rc14EndRule { readonly kind: 'max-confirmed-after-isolation'; readonly tag: 'OP01.CG.13PT0011'; readonly fallScans: number; readonly band: Rc14Band; readonly source: string }
/** What confirmed the maximum: a fall at each of the n scans, or a plateau (not risen above the band). */
export type Rc14Confirmation = 'fall' | 'plateau'

/** What the end rule reads: the last wing or master travel-0 instant (undefined until every credited one is closed),
 * and 13PT0011's binding pressure at each scan from that instant on. */
export interface Rc14EndState { readonly isolated_s?: number | undefined; readonly pressures_Pa: ReadonlyArray<number> }

/** The rule with the band (`rc14Band()` in a run; a test's input in tests) and n (default the owner's, D2-65; another
 * n only for tests); n not a positive integer refuses. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14EndRule = (band: Rc14Band, fallScans: number = rc14FallScans, source = 'owner Q-PLAN14-6 (a), D2-65 amended'): Rc14EndRule =>
  Number.isInteger(fallScans) && fallScans > 0 ? { kind: 'max-confirmed-after-isolation', tag: 'OP01.CG.13PT0011', fallScans, band: rc14Band(band), source } : unsupported('code-rc14', `the RC-14 end rule with n = ${fallScans} (${source})`)

/** The hook (D2-65 amended): once isolated, the maximum is confirmed when none of the last n scans is above the scan
 * before them (p₀) by more than the band at p₀, so 13PT0011 has not risen over the n scans: `fall` if it fell at each
 * of them, else `plateau`; undefined otherwise. A creep that adds up to more than the band over n scans does not confirm. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14EndReached = (rule: Rc14EndRule, state: Rc14EndState): Rc14Confirmation | undefined => {
  const p = state.pressures_Pa, n = rule.fallScans
  if (state.isolated_s === undefined || p.length < n + 1) return undefined
  const p0 = p[p.length - n - 1]!, limit = p0 + bandAt(rule.band, p0)
  let fell = true
  for (let k = p.length - n; k < p.length; k++) {
    if (!(p[k]! <= limit)) return undefined
    if (!(p[k]! < p[k - 1]!)) fell = false
  }
  return fell ? 'fall' : 'plateau'
}

/** D2-68: the most samples a receipt's trace holds before it is decimated (the owner's "a few thousand points"). */
export const rc14TraceMaxPoints = 4000 // xbuild:literal owner D2-68: "a few thousand points"
/** One sample of 13PT0011's binding pressure at a safety-node scan: [t_s, p_Pa]. */
export type Rc14Sample = readonly [t_s: number, p_Pa: number]
/** D2-68: 13PT0011's trace after the last closure, carried when the maximum is not confirmed. */
export interface Rc14Trace {
  readonly tag: 'OP01.CG.13PT0011'; readonly from_s: number; readonly scans: number
  readonly sampling: 'every safety-node scan' | 'min and max of each bucket of scans'; readonly scansPerBucket?: number
  readonly samples: ReadonlyArray<Rc14Sample>; readonly source: string
}
/** The trace of `samples` (each scan from the last closure `from_s`): every scan up to `maxPoints`, else each bucket of
 * ⌈scans / ⌊maxPoints / 2⌋⌉ consecutive scans keeps its minimum and its maximum scan, in time order (≤ maxPoints). */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14Trace = (from_s: number, samples: ReadonlyArray<Rc14Sample>, maxPoints: number = rc14TraceMaxPoints): Rc14Trace => {
  const base = { tag: 'OP01.CG.13PT0011' as const, from_s, scans: samples.length, source: 'owner D2-68 (Q-CASE14-2): the trace after the last closure when the maximum is not confirmed' }
  if (samples.length <= maxPoints) return { ...base, sampling: 'every safety-node scan', samples }
  const bucket = Math.ceil(samples.length / Math.floor(maxPoints / 2)), kept: Rc14Sample[] = []
  for (let i = 0; i < samples.length; i += bucket) {
    let lo = i, hi = i
    for (let k = i; k < Math.min(i + bucket, samples.length); k++) { if (samples[k]![1] < samples[lo]![1]) lo = k; if (samples[k]![1] > samples[hi]![1]) hi = k }
    for (const k of lo === hi ? [lo] : [Math.min(lo, hi), Math.max(lo, hi)]) kept.push(samples[k]!)
  }
  return { ...base, sampling: 'min and max of each bucket of scans', scansPerBucket: bucket, samples: kept }
}
/** Where a run streams its trace samples as it goes, once per 60 s window and at the end (D2-68: a killed run has no
 * receipt). */
export type Rc14TraceSink = (samples: ReadonlyArray<Rc14Sample>) => void

/** The arming at t = 0⁺: both PSD nodes (ESD nodes as data), the received-input failure from 0, the PSD press at 0. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
// spec: connections/multiphase-pipeline.md#protection
export const rc14Arming = (): SafetyArming => ({
  nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [],
  received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }],
  commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }],
})

/** A stop of a point: Rc52Stop's shape; the departure link's zero-drop refusal is recorded naming CR-50 (D2-65); the cap
 * reached with the maximum not confirmed (D2-67, a D2-54 stop). */
export type Rc14Stop = Rc52Stop | { readonly kind: 'cap'; readonly unit: string; readonly message: string; readonly t_s: number }
/** D2-67: the cap's stop at `t_s` (the time reached). */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14CapStop = (cap: Rc14Cap, t_s: number): Rc14Stop => ({ kind: 'cap', unit: `cap (D2-41): ${cap.source}`, message: `${rc14PeakCapReason}; cap of ${cap.cap_s} s after the step reached`, t_s })
/** D2-65: an unsupported at a link's zero or reverse drop (the departure link, the arrival one being closed) names CR-50. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14StopOf = (stop: Rc14Stop): Rc14Stop =>
  stop.kind === 'unsupported' && stop.unit === 'plan-RC-13 (link reverse flow)' ? { ...stop, unit: `CR-50 (Δp_reg at the departure link; solver: ${stop.unit})` } : stop

/** The peak key at a point: measured once the maximum is confirmed (by a fall or a plateau; a later stop changes
 * nothing; the peak is the maximum, the plateau value on a plateau), labelled a bound reference (Q-PLAN14-1 (a)); before
 * it, absent with the owner's wording after a CR-50 stop or at the cap, with the stop's message after another. */
// spec: model/reference-cases.md#gate-keys-per-case
export const rc14PeakKey = (point: string, peak_Pa: number, confirmed: boolean, stopped: Rc14Stop | undefined): Rc14Key => {
  if (!confirmed) return { key: 'rc14LinePeakPressureError_Pa', status: 'absent', reason: stopped?.kind === 'unsupported' && stopped.unit.startsWith('CR-50') ? rc14PeakNotConfirmed : stopped === undefined || stopped.kind === 'cap' ? rc14PeakCapReason : `maximum not confirmed: stopped at t = ${stopped.t_s} s: ${stopped.message}` }
  const item = one(referenceItems('rc14', 'rc14LinePeakPressureError_Pa'), i => i.role === 'gated' && i.fieldLifePoint === point, `#rc14 peak item at ${point}`)
  const error = Math.abs(peak_Pa - Number(item.reference_Pa))
  return { key: 'rc14LinePeakPressureError_Pa', status: 'measured', value: error, elements: [{ element: String(item.element), fieldLifePoint: point, error }], labels: ['bound reference (W2-39, CR-51)', 'T90 not modelled (logged)'] }
}

export interface Rc14PointRun {
  readonly pointId: Rc14Point
  readonly keys: ReadonlyArray<Rc14Key>
  readonly start: StartResidual
  readonly reports: ReadonlyArray<F2AdvanceReport>
  readonly simulated_s: number
  readonly phases: ReadonlyArray<{ readonly phase: 'start' | 'run'; readonly simulated_s: number; readonly cpu_s: number }>
  readonly safety: { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }
  readonly end?: { readonly rule: Rc14EndRule; readonly t_s: number; readonly confirmedBy: Rc14Confirmation } | undefined
  readonly log: Readonly<Record<string, unknown>>
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  /** The edges the run went on over (simplified settings); empty with the fine ones. */
  readonly warnings?: ReadonlyArray<FieldWarning> | undefined
  readonly tableSha256: string
  readonly stopped?: Rc14Stop | undefined
  /** D2-68: present when the maximum is not confirmed and the last wing or master closed. */
  readonly trace?: Rc14Trace | undefined
}

const stack = (volumeId: string) => one(op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Readonly<Record<string, number | string>>>, s => s.volumeId === volumeId, `op01-design-basis-s2#pressureStacksS2[volumeId=${volumeId}]`)

/** Saved states (owner, 28 Dec 2026), testing only: the field and what the case has read, at one completed scan. */
export interface Rc14Saved { readonly field: SavedField; readonly case: unknown }
/** `from`: continue there; `until_s`: stop there; `save`: takes every scan's state (live: it serialises at once) and the
 * run's end. With `from` or `until_s` no key is measured. */
export interface Rc14Testing { readonly from?: Rc14Saved | undefined; readonly until_s?: number | undefined; readonly save?: { readonly scan: (t_s: number, state: Rc14Saved) => void; readonly end: () => void } | undefined }

/** RC-14 at `point`, run until `endRule`, a stop, or the ruled `cap` (Q-CASE14-1); `sink` gets the trace as it grows. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
// spec: model/reference-cases.md#gate-keys-per-case
export const runRc14Point = (input: Omit<Rc47PointInput, 'pointId'>, point: Rc14Point, cpu_s: () => number, cap: Rc14Cap, endRule: Rc14EndRule = rc14EndRule(rc14Band()), sink?: Rc14TraceSink, testing?: Rc14Testing): Rc14PointRun => {
  const cpu0 = cpu_s(), cap_s = Math.min(cap.cap_s, testing?.until_s ?? cap.cap_s)
  const { field, options } = connectedFieldAt({ ...input, pointId: point }, { ...heldAtPoint(point, input.connections), mpPressureHeld: true })
  const startCpu = cpu_s() - cpu0, scan_s = options.integrator.scanPeriod_s
  const cg = field.parts.find(p => p.steady.wells !== undefined)!.steady, silvia = field.parts.find(p => p.steady.valveRecords !== undefined)!
  const lineItem = input.connections.find(c => c.connectionKind === 'multiphase-pipeline')!.itemId, lineId = op01CMultiphasePipeline.get('pressureVolumeId'), manifold = 'OP01.CG.production-manifold', slug = 'OP01.S.20VA005'
  const line = stack(lineId), pah = Number(line.alarmHighPressure_Pa), pahh = Number(line.tripHighPressure_Pa)
  field.arm(rc14Arming())
  const trees = () => cg.safety!().valves.filter(v => /\.13XV000[23]-P\d+$/.test(v.tag)) // xbuild:literal a tag pattern: each producer's master and wing
  const latchOf = (tag: string) => cg.safety!().nodes.concat(silvia.steady.safety!().nodes).flatMap(n => n.latches).find(l => l.tag === tag && l.latched)?.at_s
  const peaks = new Map<string, number>(), at = (k: string, p: number) => peaks.set(k, Math.max(peaks.get(k) ?? p, p))
  const crossed: { pah?: number; pahh?: number } = {}
  const after: number[] = [], samples: Rc14Sample[] = []
  let flushed = 0, flushedWindow = 0
  const flush = () => { if (sink !== undefined && samples.length > flushed) { sink(samples.slice(flushed)); flushed = samples.length } }
  let isolated: number | undefined, confirmed: number | undefined, confirmedBy: Rc14Confirmation | undefined, peak13 = { t_s: Number.NaN, p: Number.NEGATIVE_INFINITY }
  const caseState = () => ({ peaks, crossed, after, samples, isolated, peak13 })
  if (testing?.from !== undefined) {
    field.loadState(testing.from.field)
    const s = testing.from.case as ReturnType<typeof caseState>
    s.peaks.forEach((p, k) => peaks.set(k, p)); Object.assign(crossed, s.crossed); after.push(...s.after); samples.push(...s.samples)
    ;({ isolated, peak13 } = s)
    flushed = samples.length; flushedWindow = Math.floor(field.time_s() / rc47PreRun_s)
  }
  const saving = testing?.save
  const read = (t_s: number): number => {
    const cells = field.connection(lineItem).cells
    if (cells[0]!.pressure_Pa > peak13.p) peak13 = { t_s, p: cells[0]!.pressure_Pa } // the key's peak and its instant (SC-05)
    at('13PT0011', cells[0]!.pressure_Pa); at(lineId, Math.max(...cells.map(c => c.pressure_Pa)))
    at(manifold, field.get(field.parts.find(p => p.steady === cg)!.id).values.read(`pressure.${manifold}`)); at(slug, field.get(silvia.id).values.read(`pressure.${slug}`))
    return cells[0]!.pressure_Pa
  }
  const unwatch = field.watch({
    accepted: t_s => { read(t_s) },
    scan: t_s => {
      const p = read(t_s)
      if (crossed.pah === undefined && p >= pah) crossed.pah = t_s
      if (crossed.pahh === undefined && p >= pahh) crossed.pahh = t_s
      const valves = trees()
      if (isolated === undefined && valves.length > 0 && valves.every(v => v.closed_s !== undefined)) isolated = Math.max(...valves.map(v => v.closed_s!))
      if (isolated === undefined || t_s < isolated - scan_s / 2 || confirmed !== undefined) return
      after.push(p); samples.push([t_s, p])
      if (Math.floor(t_s / rc47PreRun_s) > flushedWindow) { flushedWindow = Math.floor(t_s / rc47PreRun_s); flush() }
      confirmedBy = rc14EndReached(endRule, { isolated_s: isolated, pressures_Pa: after })
      if (confirmedBy !== undefined) confirmed = t_s
    },
  })
  // After the case's own reading of the scan, so that a saved state holds it.
  const unsave = saving === undefined ? () => {} : field.watch({ scan: t_s => { if (confirmed === undefined) saving.scan(t_s, { field: field.saveState(), case: caseState() }) } })
  const cpu1 = cpu_s()
  const next = (t: number) => {
    if (confirmed !== undefined || t >= cap_s) return undefined
    if (isolated !== undefined && t >= isolated - scan_s / 2) return { to_s: Math.min(cap_s, (Math.round(t / scan_s) + 1) * scan_s), window: false }
    const window = (Math.floor(t / rc47PreRun_s) + 1) * rc47PreRun_s, to_s = Math.min(window, isolated ?? window, cap_s)
    return { to_s, window: to_s === window }
  }
  let run: ReturnType<typeof transientRun>
  try { run = transientRun(field, next) } finally { unwatch(); unsave(); saving?.end(); flush() }
  // next() ends only on a confirmation or at the cap: no confirmation and no stop is the cap (D2-67, a D2-54 stop).
  const { reports, simulated_s } = run, stopped = run.stopped !== undefined ? rc14StopOf(run.stopped) : confirmed === undefined ? rc14CapStop(cap, simulated_s) : undefined
  field.sampleLoggedStates(simulated_s)
  const runCpu = cpu_s() - cpu1
  const nodes = [...cg.safety!().nodes, ...silvia.steady.safety!().nodes], valves = [...cg.safety!().valves, ...silvia.steady.safety!().valves]
  const errors = endStateErrors(nodes.flatMap(n => n.latches), nodes.flatMap(n => n.finalElements.map(e => ({ ...e, closed_s: reached(e.closed_s, simulated_s) }))), expectedEndState('RC-14'))
  const lastClosure = reached(isolated, simulated_s), latch = latchOf('OP01.CG.LB.PSD')
  const cut = stopped === undefined || stopped.kind === 'cap' ? `cut at the cap of ${cap_s} s (${cap.source})` : `stopped at t = ${stopped.t_s} s: ${stopped.kind === 'unsupported' ? `${stopped.unit}: ` : ''}${stopped.message}`
  const count = (key: string, items: ReadonlyArray<string>, labels: Rc14Key['labels'], measured: boolean): Rc14Key => {
    const n = errors.filter(e => items.includes(e.item)).length
    return measured ? { key, status: 'measured', value: n, elements: [{ fieldLifePoint: point, error: n }], ...(labels === undefined ? {} : { labels }) } : { key, status: 'absent', reason: `${cut} before ${key.includes('Shutdown') ? 'the CG latch' : 'the last wing or master closed'}` }
  }
  const isolation = one(referenceItems('rc14', 'rc14WellIsolationTimeError_s'), i => i.role === 'gated' && i.fieldLifePoint === point, `#rc14 isolation item at ${point}`)
  const isolationError = lastClosure === undefined || latch === undefined ? Number.NaN : Math.abs(lastClosure - latch - Number(isolation.reference_s))
  const limits = [lineId, manifold, slug].filter(v => peaks.get(v)! > Number(stack(v).designPressure_Pa))
  const measured: ReadonlyArray<Rc14Key> = [
    rc14PeakKey(point, peaks.get('13PT0011')!, confirmed !== undefined, stopped),
    Number.isNaN(isolationError) ? { key: 'rc14WellIsolationTimeError_s', status: 'absent', reason: `${cut} before the last wing or master closed` }
      : { key: 'rc14WellIsolationTimeError_s', status: 'measured', value: isolationError, elements: [{ element: String(isolation.element), fieldLifePoint: point, error: isolationError }], labels: ['on-off without C (Q-PLAN53-4)', 'T90 not modelled (logged)'] },
    count('rc14FinalElementError_count', ['finalElement', 'mustNotAct'], ['on-off without C (Q-PLAN53-4)', 'final element at F0 (logic only)'], lastClosure !== undefined),
    count('rc14ShutdownLevelError_count', ['lbMustLatch', 'lbMustNotLatch', 'sbMustLatch', 'firstOut'], undefined, latch !== undefined && (stopped === undefined || latch <= stopped.t_s)),
    lastClosure === undefined ? count('rc14LimitExceedanceError_count', [], undefined, false) : { key: 'rc14LimitExceedanceError_count', status: 'measured', value: limits.length, elements: [{ fieldLifePoint: point, error: limits.length }] },
  ]
  // A continued or shortened run tests a repair and never counts as passed: every key absent, its value kept in the log.
  const testOnly = testing?.from !== undefined ? `continued from the state saved at ${testing.from.field.time_s} s` : testing?.until_s !== undefined ? `run to ${cap_s} s only` : undefined
  const keys: ReadonlyArray<Rc14Key> = testOnly === undefined ? measured : measured.map(k => ({ key: k.key, status: 'absent' as const, reason: `test only, ${testOnly}: a pass needs a full run from the start` }))
  const block = one(op01CMultiphasePipeline.get('processSafetyTimes') as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.initiator === 'line-PAHH' && r.pointId === point, `op01-c-multiphase-pipeline#processSafetyTimes[initiator=line-PAHH,pointId=${point}]`)
  const xv3 = valves.find(v => v.tag === 'OP01.S.20XV5003')?.closed_s
  const t90 = one(op01SignalsS2.get('signals') as ReadonlyArray<{ tagId: string; responseTime_s?: number }>, s => s.tagId === 'OP01.CG.13PT0011', 'op01-signals-s2 row OP01.CG.13PT0011').responseTime_s
  return {
    pointId: point, keys, start: field.start.residual, reports, simulated_s, safety: { nodes, valves }, loggedStates: field.loggedStates(), warnings: field.warnings(), tableSha256: options.propertyTable.sha256,
    ...(confirmed === undefined || confirmedBy === undefined ? {} : { end: { rule: endRule, t_s: confirmed, confirmedBy } }), ...(stopped === undefined ? {} : { stopped }),
    ...(confirmed === undefined && isolated !== undefined ? { trace: rc14Trace(isolated, samples) } : {}),
    phases: [{ phase: 'start', simulated_s: options.start.preIntegration_s, cpu_s: startCpu }, { phase: 'run', simulated_s, cpu_s: runCpu }],
    log: {
      ...(testOnly === undefined ? {} : { testOnly: { reason: testOnly, measured } }),
      endRule, cap, confirmed_s: confirmed, confirmedBy, mpHold: silvia.steady.valveRecords?.().mpHold,
      ...(lastClosure === undefined ? {} : confirmed !== undefined ? { lastClosureToConfirmedMax_s: peak13.t_s - lastClosure } : stopped?.kind === 'cap' ? { lastClosureToCap_s: simulated_s - lastClosure } : { lastClosureToStop_s: simulated_s - lastClosure }),
      peaks: Object.fromEntries(peaks), limitsExceeded: limits, endStateErrors: errors, latch_s: latch, lastClosure_s: lastClosure,
      xv5003ClosedToPahh_s: xv3 === undefined || crossed.pahh === undefined ? undefined : crossed.pahh - xv3, xv5003ClosedToLastClosure_s: xv3 === undefined || lastClosure === undefined ? undefined : lastClosure - xv3,
      preTrip_s: crossed.pahh === undefined || latch === undefined ? undefined : latch - crossed.pahh, t90_s: t90, label: 'T90 not modelled (logged)',
      riseRate_Pa_per_s: crossed.pah === undefined || crossed.pahh === undefined ? undefined : (pahh - pah) / (crossed.pahh - crossed.pah), blockRiseRate_Pa_per_s: (pahh - pah) / Number(block.alarmToTrip_s),
      xgl_s: valves.map(v => ({ tag: v.tag, xgl_s: v.xgl_s })), criticality: cg.criticality?.(), lawRecords: field.parts.flatMap(p => p.steady.lawRecords()),
    },
  }
}

/** The keys over the points run: the peak and isolation keys the largest |Δ| over points, the counts summed (one
 * case-wide element); a key absent at a point is absent, with each point's reason. */
// spec: model/reference-cases.md#s2-reference-outputs
// spec: model/reference-cases.md#gate-keys-per-case
export const rc14KeysOver = (runs: ReadonlyArray<Pick<Rc14PointRun, 'pointId' | 'keys'>>): ReadonlyArray<Rc14Key> => rc14KeyNames.map(key => {
  const perPoint = runs.map(r => ({ pointId: r.pointId, k: r.keys.find(k => k.key === key) }))
  const absent = perPoint.filter(p => p.k?.status !== 'measured')
  if (absent.length > 0 || runs.length === 0) return { key, status: 'absent', reason: absent.map(p => `${p.pointId}: ${p.k?.status === 'absent' ? p.k.reason : 'not measured'}`).join('; ') || 'no point run' }
  const measured = perPoint.map(p => p.k as Extract<Rc14Key, { status: 'measured' }>), labels = [...new Set(measured.flatMap(k => k.labels ?? []))]
  const summed = key.endsWith('_count'), total = measured.reduce((s, k) => s + k.value, 0)
  return { key, status: 'measured', value: summed ? total : Math.max(...measured.map(k => k.value)), elements: summed ? [{ error: total }] : measured.flatMap(k => k.elements), ...(labels.length > 0 ? { labels } : {}) }
})
