// The on/off valve element (TS; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; owner Q-PLAN53-4 (a),
// REL plan-rc53-rc13-rc14). 20XV5001, 20XV5002, 20XV5003 (op01-s-hub-inlet#shutdownValves) and each producer's wing
// and master (op01-cg-trees-chokes#valves, per-well tags expanded): no flowCoefficientMax_m2 is used (W2-47). Travel is
// a closed-form function of time from the last command (a ramp at the stroke rate, from the travel at the command),
// not a state of y. The element adds no resistance while travel > 0; at travel 0 it is closed: zero flow at any Δp, no
// flow law evaluated. Commands leave a safety node at a scan and every stroke is a whole number of scan periods (the
// guard), so travel 0 falls on a scan instant, where the integrator already restarts (BDF1, history discarded): no
// E-2 location (re-parked to the first stop off the grid). De-energise moves to the fail action. XGL from travel; XGH cut.
import { unsupported } from '../unsupported.ts'

export const onOffLabel = 'on-off without C (Q-PLAN53-4)'

export type FailAction = 'fail-closed' | 'fail-open' | 'fail-in-place'

/** An on/off valve from its block row (`strokeTimeOpen_s`, `strokeTimeClose_s`, `failAction`,
 * `limitSwitchClosedTravel_fraction` where the feedback configuration has XGL). */
export interface OnOffValve {
  readonly tag: string
  readonly strokeTimeOpen_s: number
  readonly strokeTimeClose_s: number
  readonly failAction: FailAction
  readonly limitSwitchClosedTravel_fraction?: number | undefined
  readonly label: typeof onOffLabel
}

/** The element's discrete state: the travel at the last command, the command and its instant (a release scan). */
export interface OnOffState { readonly travelAtCommand: number; readonly command: 'open' | 'closed'; readonly at_s: number }

/** A valve's record for the receipt and the case measures (closed-form instants, not scan-quantised). */
export interface OnOffValveRecord { readonly tag: string; readonly command: 'open' | 'closed'; readonly commanded_s?: number | undefined; readonly closed_s?: number | undefined; readonly xgl_s?: number | undefined; readonly label: typeof onOffLabel }

/** The element of `tag` (an instance tag, `OP01.S.20XV5001` or `OP01.CG.13XV0002-P01`); a tag on neither block, or a
 * row without both stroke times and a fail action, is refused. */
// spec: model/valves-and-actuators.md#onoff-valves
// spec: connections/hub-inlet-and-slug-catcher.md#protection
// spec: systems/wells/trees-and-chokes.md#protection
export const onOffValveOf = (tag: string): OnOffValve => unsupported('code-on-off-valve', `the on/off element of ${tag}`)

/** The guard: each stroke time is a whole number of `scanPeriod_s` (within floating-point slack), else `unsupported`
 * naming the first case with a stop off the grid (E-2 re-parked). */
// spec: model/operating-equations.md#events-at-choke-and-valve-closure
export const assertWholeStroke = (valve: OnOffValve, scanPeriod_s: number): void => unsupported('code-on-off-valve', `the stroke guard of ${valve.tag} at ${scanPeriod_s} s`)

/** De-energise (a safety-node demand) moves to the fail action; energise to open. A fail action that is not a
 * travel end (`fail-in-place`) cannot take a close demand: refused. */
// spec: model/valves-and-actuators.md#fail-position
export const onOffCommand = (valve: OnOffValve, state: OnOffState, demand: 'de-energise' | 'energise', at_s: number): OnOffState => unsupported('code-on-off-valve', `the ${demand} command of ${valve.tag} at ${at_s} s (${state.command})`)

/** Travel at `t_s`, in [0, 1], by the stroke rate from `travelAtCommand`. */
// spec: model/valves-and-actuators.md#onoff-valves
export const onOffTravel = (valve: OnOffValve, state: OnOffState, t_s: number): number => unsupported('code-on-off-valve', `the travel of ${valve.tag} at ${t_s} s (${state.command})`)

/** Closed (travel exactly 0): the link carries zero flow and no law is evaluated. */
// spec: model/operating-equations.md#events-at-choke-and-valve-closure
export const onOffClosed = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => unsupported('code-on-off-valve', `the closed test of ${valve.tag} at ${t_s} s (${state.command})`)

/** The closed limit switch (`<tag>.BCL`): travel ≤ `limitSwitchClosedTravel_fraction`; a valve without XGL refuses. */
// spec: model/valves-and-actuators.md#switches
export const onOffXgl = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => unsupported('code-on-off-valve', `the XGL of ${valve.tag} at ${t_s} s (${state.command})`)

/** The record: the closed-form instants of travel 0 and XGL after the last close command. */
// spec: model/valves-and-actuators.md#switches
export const onOffRecord = (valve: OnOffValve, state: OnOffState): OnOffValveRecord => unsupported('code-on-off-valve', `the record of ${valve.tag} (${state.command})`)
