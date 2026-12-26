// The on/off valve element (TS; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; owner Q-PLAN53-4 (a),
// REL plan-rc53-rc13-rc14). 20XV5001, 20XV5002, 20XV5003 (op01-s-hub-inlet#shutdownValves) and each producer's wing
// and master (op01-cg-trees-chokes#valves, per-well tags expanded): no flowCoefficientMax_m2 is used (W2-47). Travel is
// a closed-form function of time from the last command (a ramp at the stroke rate, from the travel at the command),
// not a state of y. The element adds no resistance while travel > 0; at travel 0 it is closed: zero flow at any Δp, no
// flow law evaluated. Commands leave a safety node at a scan and every stroke is a whole number of scan periods (the
// guard), so travel 0 falls on a scan instant, where the integrator already restarts (BDF1, history discarded): no
// E-2 location (re-parked to the first stop off the grid). De-energise closes; energise, fail-open and the opening ramp
// are parked (REL valves-rc53: no case resets, every row is fail-closed). XGL from travel; XGH cut.
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01SEsdSegmentsS5 } from '../../blocks/op01-s-esd-segments-s5.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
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

// Grid instants (k × scan) and command + stroke are two roundings of one instant: they agree within this slack.
const gridSlack = 1e-9 // xbuild:literal numerical: relative float slack on grid instants, not a plant value
const failActions: ReadonlyArray<FailAction> = ['fail-closed', 'fail-open', 'fail-in-place']

/** The element of `tag` (an instance tag, `OP01.S.20XV5001` or `OP01.CG.13XV0002-P01`); a tag on neither block, or a
 * row without both stroke times and a fail action, is refused. */
// spec: model/valves-and-actuators.md#onoff-valves
// spec: connections/hub-inlet-and-slug-catcher.md#protection
// spec: systems/wells/trees-and-chokes.md#protection
export const onOffValveOf = (tag: string): OnOffValve => {
  const nn = /^OP01\.CG\..*-P(\d{2})$/.exec(tag)?.[1]
  const cg = op01CgTreesChokes.get('valves').filter(v => v.valveClass === 'shutdown-final-element' && `OP01.CG.${nn === undefined ? v.tag : v.tag.replace('{nn}', nn)}` === tag)
  const rows = [...op01SHubInlet.get('shutdownValves').filter(v => v.tag === tag), ...(op01SEsdSegmentsS5.get('valves') as unknown as ReadonlyArray<Readonly<Record<string, unknown>>>).filter(v => v.tag === tag), ...cg] as ReadonlyArray<Readonly<Record<string, unknown>>>
  if (rows.length !== 1) throw new Error(`unsupported: ${tag} is not one on/off valve of op01-s-hub-inlet#shutdownValves, op01-s-esd-segments-s5#valves or op01-cg-trees-chokes#valves (found ${rows.length})`)
  const row = rows[0]!
  const stroke = (key: string): number => typeof row[key] === 'number' && row[key] > 0 ? row[key] : unsupported('code-on-off-valve', `${tag}.${key} (absent or not positive)`)
  const failAction = failActions.find(f => f === row.failAction) ?? unsupported('code-on-off-valve', `${tag}.failAction ${String(row.failAction)}`)
  const xgl = row.limitSwitchClosedTravel_fraction
  return { tag, strokeTimeOpen_s: stroke('strokeTimeOpen_s'), strokeTimeClose_s: stroke('strokeTimeClose_s'), failAction, limitSwitchClosedTravel_fraction: typeof xgl === 'number' ? xgl : undefined, label: onOffLabel }
}

/** The guard: each stroke time is a whole number of `scanPeriod_s` (within floating-point slack), else `unsupported`
 * naming the first case with a stop off the grid (E-2 re-parked). */
// spec: model/operating-equations.md#events-at-choke-and-valve-closure
export const assertWholeStroke = (valve: OnOffValve, scanPeriod_s: number): void => {
  for (const stroke of [valve.strokeTimeOpen_s, valve.strokeTimeClose_s]) {
    const scans = stroke / scanPeriod_s
    if (!(scanPeriod_s > 0 && Math.round(scans) >= 1 && Math.abs(scans - Math.round(scans)) <= gridSlack * Math.round(scans))) unsupported('the first case with a stop off the scan grid (E-2 re-parked)', `${valve.tag}: stroke ${stroke} s is not a whole number of ${scanPeriod_s} s scans`)
  }
}

/** De-energise (a safety-node demand) moves a fail-closed valve to closed. Parked (REL valves-rc53): `energise` (no
 * case resets), a fail-open element (every on/off row is fail-closed) and with them the opening ramp. A fail action
 * that is not a travel end (`fail-in-place`) cannot take a close demand: refused. */
// spec: model/valves-and-actuators.md#fail-position
export const onOffCommand = (valve: OnOffValve, state: OnOffState, demand: 'de-energise' | 'energise', at_s: number): OnOffState => {
  if (demand === 'energise') unsupported('a later case (reset)', `energising ${valve.tag} (parked, REL valves-rc53)`)
  if (valve.failAction === 'fail-in-place') unsupported('code-on-off-valve', `a close demand on ${valve.tag}, which fails in place`)
  if (valve.failAction === 'fail-open') unsupported('a later case (a fail-open element)', `de-energising ${valve.tag} (parked, REL valves-rc53)`)
  return { travelAtCommand: onOffTravel(valve, state, at_s), command: 'closed', at_s }
}

/** Travel at `t_s`: held while open (opening ramp parked); after a close, the stroke rate from `travelAtCommand`, and 0
 * from the closed-form end of stroke within the grid slack, so a closure on t_k = k · scanPeriod_s reads closed there (SP-08). */
// spec: model/valves-and-actuators.md#onoff-valves
export const onOffTravel = (valve: OnOffValve, state: OnOffState, t_s: number): number => {
  if (!(t_s >= state.at_s)) unsupported('code-on-off-valve', `the travel of ${valve.tag} at ${t_s} s, before its command at ${state.at_s} s`)
  if (state.command === 'open') return state.travelAtCommand
  const end = endOfStroke(valve, state, 0)
  return t_s >= end - gridSlack * Math.max(1, end) ? 0 : state.travelAtCommand - (t_s - state.at_s) / valve.strokeTimeClose_s
}

/** Closed (travel exactly 0): the link carries zero flow and no law is evaluated. */
// spec: model/operating-equations.md#events-at-choke-and-valve-closure
export const onOffClosed = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => onOffTravel(valve, state, t_s) === 0

/** The closed limit switch (`<tag>.BCL`): travel ≤ `limitSwitchClosedTravel_fraction`; a valve without XGL refuses. */
// spec: model/valves-and-actuators.md#switches
export const onOffXgl = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => {
  const end = endOfStroke(valve, state, xglFraction(valve))
  return state.command === 'closed' ? t_s >= end - gridSlack * Math.max(1, end) : onOffTravel(valve, state, t_s) <= xglFraction(valve)
}

/** The record: the closed-form instants of travel 0 and XGL after the last close command. */
// spec: model/valves-and-actuators.md#switches
export const onOffRecord = (valve: OnOffValve, state: OnOffState): OnOffValveRecord => {
  const base: OnOffValveRecord = { tag: valve.tag, command: state.command, label: onOffLabel }
  if (state.command === 'open') return base
  const xgl = valve.limitSwitchClosedTravel_fraction
  return { ...base, commanded_s: state.at_s, closed_s: endOfStroke(valve, state, 0), xgl_s: xgl === undefined ? undefined : endOfStroke(valve, state, xgl) }
}

/** The instant a close command brings travel to `travel` (the command instant if already there). */
const endOfStroke = (valve: OnOffValve, state: OnOffState, travel: number): number => state.at_s + Math.max(0, state.travelAtCommand - travel) * valve.strokeTimeClose_s

const xglFraction = (valve: OnOffValve): number => valve.limitSwitchClosedTravel_fraction ?? unsupported('code-on-off-valve', `the XGL of ${valve.tag} (no closed limit switch on its row)`)
