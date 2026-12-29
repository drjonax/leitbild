// The one family of validity events (NUM, SE-26 at repin-3): a state the model may not evaluate. The step stops, the
// Run pauses and the event is published with its reason (phase-properties, No fallback; AR-11 V6). Construction
// refusals stay `Error('unsupported: …')`; only the conditions below are validity events.

export type ValidityReasonId =
  | 'outside-table'
  | 'validity-event-cell'
  | 'aqueous-freezing'
  | 'corner-without-k'
  | 'split-not-converged'
  | 'network-not-converged'
  | 'tap-overdrawn'
  | 'table-value-refused'
  // A stencil corner carrying the phase with a null caloric value (owner 11 Dec 2026; CR-26 is the fill).
  | 'null-caloric-value'
  // F1 vessel (plan-RC-03): E-5, E-6, E-7 at zero gas space.
  | 'weir-flooded'
  | 'water-over-weir'
  | 'layer-lost'
  | 'gas-space-lost'
  // F2 (S2 interfaces, xbuild 2026-12-12-s2): a failed table node (CR 26/32) makes its cells events for every phase;
  // a UV or PH solve that does not converge; E-13 line cell liquid-full; the implicit step's Newton fails after a
  // Jacobian refresh; the damped-Newton start (init-f2) or the D2-07 steady solve does not converge.
  | 'failed-node'
  | 'uv-not-converged'
  | 'line-cell-liquid-full'
  | 'integrator-not-converged'
  | 'start-not-converged'
  // D2-13: a derived gas γ outside c_v > 0, c_p > c_v, γ ≤ the generator's bound (never clamped).
  | 'gamma-out-of-bound'
  // D2-27: a present- or boundary-class split phase that no weighted table corner carries for its properties.
  | 'presence-mismatch'
  // RC-14 row 11: an accepted share of a substance below minus the trace limit (traces.ts): not a rounding error.
  | 'negative-amount'

export class ValidityEvent extends Error {
  readonly reasonId: ValidityReasonId
  /** The kernel volume whose evaluation raised, where one did. */
  readonly volumeId?: string
  /** The condition without the `validity: <reasonId>` prefix. */
  readonly detail: string
  constructor(reasonId: ValidityReasonId, detail: string, volumeId?: string) {
    super(`validity: ${reasonId}${volumeId === undefined ? '' : ` at ${volumeId}`}: ${detail}`)
    this.name = 'ValidityEvent'
    this.reasonId = reasonId
    this.detail = detail
    if (volumeId !== undefined) this.volumeId = volumeId
  }

  /** The same event raised at `volumeId`; subclasses keep their class. */
  located(volumeId: string): ValidityEvent {
    return new ValidityEvent(this.reasonId, this.detail, volumeId)
  }
}

/** The edges a run may go on over with a warning (owner, SL-226): freezing water, a line cell or vessel full of liquid, a layer
 * run empty, no gas space, and in a weir vessel the liquid over the weir that comes before a full vessel. */
export const warnedReasons = ['aqueous-freezing', 'line-cell-liquid-full', 'layer-lost', 'gas-space-lost', 'weir-flooded', 'water-over-weir'] as const satisfies ReadonlyArray<ValidityReasonId>
export interface ValidityWarning {
  readonly reasonId: ValidityReasonId
  readonly volumeId?: string | undefined
  /** The valve whose throat it is; absent for what a volume holds. */
  readonly place?: string | undefined
  /** What in the volume: a phase, a compartment, a cell. */
  readonly subject: string
  readonly detail: string
}
const none: ReadonlyArray<ValidityWarning> = []
let met: ValidityWarning[] | undefined, volumeNow: string | undefined // `met`: undefined where an edge stops
/** What the run doesn't show at an edge it goes on over (operating-equations, Edges where the run goes on with a warning). */
// spec: model/phase-properties.md#online-phase-split
export const notShown: Readonly<Record<typeof warnedReasons[number], string>> = {
  'aqueous-freezing': "Ice could block the choke, valve or reading. This isn't a sign that the start is safe.",
  'weir-flooded': 'How the levels on the two sides of the weir differ.',
  'water-over-weir': 'How well oil and water separate.',
  'layer-lost': 'Gas would blow through here. The pressure downstream is NOT shown.',
  'gas-space-lost': 'Liquid would go into the gas outlet, to a compressor or the flare.',
  'line-cell-liquid-full': 'Pressure shocks.',
}
/** Whether two warnings are of the same edge. */
// spec: model/phase-properties.md#online-phase-split
export const sameEdge = (a: Omit<ValidityWarning, 'detail'>, b: Omit<ValidityWarning, 'detail'>): boolean => a.reasonId === b.reasonId && a.volumeId === b.volumeId && a.place === b.place && a.subject === b.subject
const meet = (warning: ValidityWarning): void => { if (!met!.some(w => sameEdge(w, warning))) met!.push(warning) }
/** Whether the evaluation under way goes on over an edge. */
// spec: model/phase-properties.md#online-phase-split
export const goesOn = (): boolean => met !== undefined
/** Runs `run` with warnings in place of stops at `warnedReasons`, and gives the edges it met, each once. */
// spec: model/phase-properties.md#online-phase-split
export const withWarnings = <T>(run: () => T): { readonly value: T; readonly warnings: ReadonlyArray<ValidityWarning> } => {
  const before = met, own: ValidityWarning[] = met = []
  try { return { value: run(), warnings: own.length === 0 ? none : own } } finally { met = before }
}
/** Keeps back the edges `run` meets: a search passes states that aren't its answer, and a kept result was met before. Where
 * edges stop, `run` stops at them as always. */
// spec: model/phase-properties.md#online-phase-split
export const holdWarnings = <T>(run: () => T): ReturnType<typeof withWarnings<T>> => (met === undefined ? { value: run(), warnings: none } : withWarnings(run))
/** The edges kept back, met now: the first stops where edges stop. */
// spec: model/phase-properties.md#online-phase-split
export const replayWarnings = (warnings: ReadonlyArray<ValidityWarning>): void => {
  for (const w of warnings) { if (met === undefined) throw new ValidityEvent(w.reasonId, w.detail, w.volumeId); meet(w) }
}
/** Runs `run` for a valve: the edges in its throat name it, apart from those of the volume it draws from. */
// spec: model/phase-properties.md#online-phase-split
export const atValve = <T>(valveTag: string, run: () => T): T => {
  const { value, warnings } = holdWarnings(run)
  if (warnings.length > 0) replayWarnings(warnings.map(w => ({ place: valveTag, ...w })))
  return value
}
/** At an edge: raises the validity event, or warns where the run goes on. The caller then returns its value at the edge.
 * `value`: what was found outside its range; not a number, it is a defect and stops the run whatever the setting. */
// spec: model/phase-properties.md#online-phase-split
export const warnOrStop = (reasonId: typeof warnedReasons[number], subject: string, detail: string, value = 0): void => {
  if (met === undefined || Number.isNaN(value)) throw new ValidityEvent(reasonId, detail)
  meet({ reasonId, volumeId: volumeNow, subject, detail })
}

// spec: model/phase-properties.md#online-phase-split
/** Runs `evaluate` for a volume: a validity event it raises without a volume is raised again at `volumeId`. */
export const inVolume = <T>(volumeId: string, evaluate: () => T): T => {
  const outer = volumeNow
  volumeNow = volumeId
  try {
    return evaluate()
  } catch (error) {
    if (error instanceof ValidityEvent && error.volumeId === undefined) throw error.located(volumeId)
    throw error
  } finally { volumeNow = outer }
}

