// The runtime presence logs (NUM; moved out of uv.ts in code-rc52): the D2-27/D2-30 mismatch log and the D2-39 log of
// solved states the gate re-flashes. A solve logs only inside a collection; its owner keeps what it accepts (NUM-02).
import type { PropertyFace } from './face.ts'
import { freezingRule, presenceOf } from './freezing.ts'
import type { TablePhase } from './table-reader.ts'

/** D2-27/D2-30: a state (volume, p, T exactly) where the split's D-8 class and the table disagree on a phase, its
 * phases listed. The gate counts accepted states (`propertyPhasePresenceMismatch_count`): an evaluation logs only inside
 * `collectPresenceMismatches`, and its owner keeps what it accepts (the field: accepted steps and converged solves, NUM-02). */
export interface PresenceMismatch { readonly volumeId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly phases: ReadonlyArray<{ readonly phase: TablePhase; readonly split: 'present' | 'absent'; readonly table: 'present' | 'absent'; readonly beta: number }> }
type Log = Map<string, { volumeId: string; pressure_Pa: number; temperature_K: number; phases: Array<PresenceMismatch['phases'][number]> }>
const merge = (into: Log, m: PresenceMismatch) => {
  const key = `${m.volumeId}|${m.pressure_Pa}|${m.temperature_K}`
  const at = into.get(key) ?? (into.set(key, { volumeId: m.volumeId, pressure_Pa: m.pressure_Pa, temperature_K: m.temperature_K, phases: [] }), into.get(key)!)
  for (const p of m.phases) if (!at.phases.some(x => x.phase === p.phase)) at.phases.push(p)
}
let collecting: Log | undefined
/** D2-39: a solved state as the gate re-flashes it: volume and face family, (p, T), the exact N/ΣN the split received
 * (ions included), and β per phase of the K-set from the one split; `removed`: D-8 absent at that β, kept in the balances
 * (V, U, S), not reported and drawn by no outlet (D2-70; under D2-27 it was taken out and re-split). */
export interface LoggedState { readonly volumeId: string; readonly familyId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly moleFraction_mol_per_mol: ReadonlyArray<number>; readonly split: ReadonlyArray<{ readonly phase: TablePhase; readonly beta: number; readonly removed?: true }>
  /** Phases the split gives an amount above zero whose moles, volume and energy did not enter the volume's balance
   * (`phaseDropped`); absent where there is none. A defect of the code, never a state of the run. */
  readonly dropped?: ReadonlyArray<TablePhase> | undefined }
let logging: LoggedState[] | undefined
/** A solved state into the enclosing collection (if any). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const logState = (state: LoggedState): void => { logging?.push(state) }
/** D2-39: a probe's solves (a difference quotient's, not a state of the run) are kept out of both logs. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const unlogged = <T>(evaluate: () => T): T => {
  const outer = { collecting, logging }
  collecting = undefined; logging = undefined
  try { return evaluate() } finally { ({ collecting, logging } = outer) }
}
// spec: model/phase-properties.md#phase-properties-at-runtime
export const logMismatch = (face: PropertyFace, phase: TablePhase, split: 'present' | 'absent', beta: number, p: number, T: number) => {
  if (collecting !== undefined) merge(collecting, { volumeId: face.volumeId, pressure_Pa: p, temperature_K: T, phases: [{ phase, split, table: split === 'present' ? 'absent' : 'present', beta }] })
}
/** `evaluate` with the mismatches of every state it evaluates collected, one entry per distinct state. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const collectPresenceMismatches = <T>(evaluate: () => T): { readonly value: T; readonly mismatches: ReadonlyArray<PresenceMismatch>; readonly states: ReadonlyArray<LoggedState> } => {
  const outer = { collecting, logging }, log: Log = new Map(), states: LoggedState[] = []
  collecting = log; logging = states
  try { return { value: evaluate(), mismatches: [...log.values()], states } } finally { ({ collecting, logging } = outer) }
}
/** perf-props (D2-36): `evaluate` with the mismatches it logs returned, and logged to any enclosing collection exactly
 * as if run there (same entries, same order, also when it throws), so that a caller reusing its value for bit-identical
 * inputs can replay them (`replayPresenceMismatches`) and the log is unchanged. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const recordPresenceMismatches = <T>(evaluate: () => T): { readonly value: T; readonly mismatches: ReadonlyArray<PresenceMismatch>; readonly states: ReadonlyArray<LoggedState> } => {
  const outer = { collecting, logging }, log: Log = new Map(), states: LoggedState[] = []
  collecting = log; logging = states
  try { return { value: evaluate(), mismatches: [...log.values()].map(m => ({ ...m, phases: [...m.phases] })), states } } finally {
    ({ collecting, logging } = outer)
    if (collecting !== undefined) for (const m of log.values()) merge(collecting, m)
    logging?.push(...states)
  }
}
/** The mismatches a reused evaluation logged, logged again into the enclosing collection (if any). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const replayPresenceMismatches = (mismatches: ReadonlyArray<PresenceMismatch>, states: ReadonlyArray<LoggedState> = []): void => {
  if (collecting !== undefined) for (const m of mismatches) merge(collecting, m)
  logging?.push(...states)
}
/** An owner's count of the phases lost from the balance over its accepted states: the split's phases against the terms
 * that entered the balance (LoggedState.dropped), one exception per volume and phase. Above 0 the run is invalid. */
// spec: model/computational-design-review.md#run-validity
export const createDroppedCount = () => {
  const lost = new Set<string>()
  return { add: (states: ReadonlyArray<LoggedState>): void => { for (const s of states) for (const phase of s.dropped ?? []) lost.add(`${s.volumeId} ${phase}`) }, list: (): ReadonlyArray<string> => [...lost] }
}
/** An owner's log of accepted states (D2-30: per distinct state; a repeat adds nothing). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const createPresenceLog = () => {
  const log: Log = new Map()
  return { add: (states: ReadonlyArray<PresenceMismatch>): void => { for (const m of states) merge(log, m) }, states: (): ReadonlyArray<PresenceMismatch> => [...log.values()] }
}

/** `sampledAt_s`: the first window boundary that sampled the state (Q-LOGSCOPE interim (a)). */
/** D2-48: the near-boundary band, a factor about each D-8 threshold (op01-property-method#presenceAbsentBeta_mol_per_mol,
 * #presencePresentBeta_mol_per_mol). */
export const nearBoundaryFactor = 10 // xbuild:literal owner D2-48: near-boundary band, factor 10 about each D-8 threshold
/** D2-48: a β within `nearBoundaryFactor` of a D-8 threshold (absent ≤ β ≤ 10·absent, or present/10 ≤ β ≤ 10·present). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const nearPresenceBoundary = (beta: number): boolean => {
  const { absentBeta_mol_per_mol: a, presentBeta_mol_per_mol: p } = freezingRule
  return (beta >= a && beta <= nearBoundaryFactor * a) || (beta >= p / nearBoundaryFactor && beta <= nearBoundaryFactor * p)
}
/** Why a state is in the log (Q-LOGSCOPE (a), D2-51 Q-NEARCOST (a)); the receipt counts states per reason. */
export type LoggedReason = 'class-change' | 'window-sample' | 'steady-end' | 'near-boundary (D2-48)' | 'near-boundary sample (Q-NEARCOST)'
export interface LoggedStateEntry extends LoggedState { readonly evaluations: number; readonly sampledAt_s?: number; readonly logged: ReadonlyArray<LoggedReason> }
/** D2-51: a near-boundary state's nearness, min over phases and both D-8 thresholds of |ln(β/threshold)| (a tie-break). */
const distanceOf = (s: LoggedState) => Math.min(...s.split.flatMap(x => [freezingRule.absentBeta_mol_per_mol, freezingRule.presentBeta_mol_per_mol].map(t => Math.abs(Math.log(x.beta / t)))))
/** D2-39: an owner's log of the states of its accepted evaluations (NUM-02): each state whose D-8 classes differ from
 * the last logged state of its volume (volume, family, k), k its order among that face's solves in the evaluation (the
 * line's cells share one face: k tells them apart), and every state of the latest evaluation (the steady end of a run);
 * an exact repeat (volume, family, p, T, composition) merges into its entry (`evaluations`). `sample(t_s)` keeps every
 * state of the latest evaluation (D2-48: each face at a 60 s window boundary) and closes the window: the case's samples
 * delimit the windows, so the log reads no window length of its own. A state with a β near a D-8 threshold
 * (`nearPresenceBoundary`, D2-48) from a timed evaluation (`add(states, t_s)`, an accepted step) is kept per volume per
 * window only as the window's first such state and the closest one so far (D2-51, Q-NEARCOST (a)): a closer state
 * replaces the previous closest, which leaves the log unless it is held for another reason. A steady solve's states
 * (`add(states)`, no time; RC-47 rf1: 154) keep every near-boundary state (D2-48). `logged` names each entry's reasons.
 * A non-finite value is a defect and raises (SR-00: an empty stream logs nothing). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const createStateLog = () => {
  type Entry = LoggedState & { evaluations: number; sampledAt_s?: number; reasons: Set<LoggedReason>; holds: number }
  const entries = new Map<string, Entry>(), classes = new Map<string, string>()
  const windows = new Map<string, { first?: string; closest?: string; distance: number }>()
  let latest = new Map<string, Entry>()
  const keyOf = (s: LoggedState) => `${s.volumeId}|${s.familyId}|${s.pressure_Pa}|${s.temperature_K}|${s.moleFraction_mol_per_mol.join(',')}`
  const classOf = (s: LoggedState) => s.split.map(x => `${x.phase}:${presenceOf(x.beta)}`).join(',')
  const entryOf = (k: string, s: LoggedState) => entries.get(k) ?? entries.set(k, { ...s, evaluations: latest.get(k)?.evaluations ?? 0, reasons: new Set(), holds: 0 }).get(k)!
  const release = (k: string) => { const e = entries.get(k)!; if (--e.holds === 0 && e.reasons.size === 0) entries.delete(k) }
  /** D2-51: the state into its volume's window as the first or a closer one; undefined when the window holds it out. */
  const nearSample = (owner: string, k: string, s: LoggedState): Entry | undefined => {
    const w = windows.get(owner) ?? windows.set(owner, { distance: Number.POSITIVE_INFINITY }).get(owner)!, d = distanceOf(s)
    if (w.first !== undefined && !(d < w.distance)) return undefined
    const e = entryOf(k, s)
    if (w.first === undefined) { w.first = k; e.holds++ }
    if (w.closest !== undefined) release(w.closest)
    w.closest = k; w.distance = d; e.holds++
    return e
  }
  return {
    add: (states: ReadonlyArray<LoggedState>, t_s?: number): void => {
      const next = new Map<string, Entry>(), order = new Map<string, number>()
      for (const s of states) {
        if (![s.pressure_Pa, s.temperature_K, ...s.moleFraction_mol_per_mol, ...s.split.map(x => x.beta)].every(Number.isFinite)) throw new Error(`defect: a logged state of ${s.volumeId}/${s.familyId} holds a non-finite value (SR-00)`)
        const face = `${s.volumeId}|${s.familyId}`, ordinal = order.get(face) ?? 0
        order.set(face, ordinal + 1)
        const k = keyOf(s), owner = `${face}|${ordinal}`, c = classOf(s)
        if (next.has(k)) continue // one evaluation counts once per state
        const existing = entries.get(k), near = s.split.some(x => nearPresenceBoundary(x.beta)), steadyNear = near && t_s === undefined
        const change = existing === undefined && classes.get(owner) !== c
        const held = change || steadyNear ? entryOf(k, s) : existing, kept = (near && !steadyNear ? nearSample(owner, k, s) : undefined) ?? held
        if (change) kept!.reasons.add('class-change')
        else if (steadyNear) kept!.reasons.add('near-boundary (D2-48)')
        if (kept !== undefined) { if (existing === undefined) classes.set(owner, c); kept.evaluations++ }
        next.set(k, kept ?? { ...s, evaluations: (latest.get(k)?.evaluations ?? 0) + 1, reasons: new Set(), holds: 0 })
      }
      latest = next
    },
    sample: (t_s: number): void => {
      for (const [k, s] of latest) { const e = entries.get(k) ?? entries.set(k, s).get(k)!; e.sampledAt_s ??= t_s; e.reasons.add('window-sample') }
      windows.clear()
    },
    states: (): ReadonlyArray<LoggedStateEntry> => [...entries.values(), ...[...latest].flatMap(([k, s]) => (entries.has(k) ? [] : [s]))].map(({ reasons, holds, ...s }) => {
      const logged: LoggedReason[] = [...reasons, ...(holds > 0 ? ['near-boundary sample (Q-NEARCOST)' as const] : []), ...(latest.has(keyOf(s)) ? ['steady-end' as const] : [])]
      return { ...s, logged }
    }),
  }
}
