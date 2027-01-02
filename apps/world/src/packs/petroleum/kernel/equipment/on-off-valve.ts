// The on/off valve element (TS; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; owner Q-PLAN53-4 (a),
// REL plan-rc53-rc13-rc14): the hub-inlet shutdown valves (op01-s-hub-inlet#shutdownValves, op01-s-esd-segments-s5),
// Silvia's shutdown and blowdown valves (op01-s-esd-segments, -s6b), the flare drum's drain valve and the compressors' isolation valves (op01-s-compression), the
// departing ESD valve and each producer's wing and master (op01-cg-trees-chokes#valves, per-well tags expanded). Travel
// is a closed-form function of time from the last command (a ramp at the stroke rate towards the commanded end, from the
// travel at the command), not a state of y. The process reads it at the last scan and holds it to the next: at travel 0
// the element is closed, zero flow at any Δp, no flow law evaluated; above 0 its C f(h) enters its link's series
// (`onOffCoefficient`). Commands leave at a scan and a full stroke is a whole number of scan periods (the guard), so a
// full stroke ends on a scan, where the integrator already restarts (BDF1, history discarded); a reversed one is read at
// the scan after its end. De-energise drives to the fail end, energise away from it. XGL and XGH from travel.
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SEsdSegments } from '../../blocks/op01-s-esd-segments.ts'
import { op01SEsdSegmentsS5 } from '../../blocks/op01-s-esd-segments-s5.ts'
import { op01SEsdSegmentsS6b } from '../../blocks/op01-s-esd-segments-s6b.ts'
import { op01SFlareS5 } from '../../blocks/op01-s-flare-s5.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { unsupported } from '../unsupported.ts'
import { inherentCharacteristic } from './choke.ts'

export const onOffLabel = 'on-off without C (Q-PLAN53-4)' // the receipts' label; the travel, and so the keys, still take no C

export type FailAction = 'fail-closed' | 'fail-open' | 'fail-in-place'

/** An on/off valve from its block row (`strokeTimeOpen_s`, `strokeTimeClose_s`, `failAction`,
 * `limitSwitchClosedTravel_fraction` where the feedback configuration has XGL). */
export interface OnOffValve {
  readonly tag: string
  readonly strokeTimeOpen_s: number
  readonly strokeTimeClose_s: number
  readonly failAction: FailAction
  /** Shut in normal running: a blowdown valve, a drain valve. */
  readonly normallyShut?: true | undefined
  readonly characteristic: string
  /** Absent on 20XV5007's row: that valve adds no resistance while open. */
  readonly flowCoefficientMax_m2?: number | undefined
  readonly limitSwitchClosedTravel_fraction?: number | undefined
  readonly limitSwitchOpenTravel_fraction?: number | undefined
  readonly label: typeof onOffLabel
}

/** Where the last command sends the valve; `held`: a valve that fails in place and has lost its signal. */
export type OnOffCommand = 'open' | 'closed' | 'held'
/** The element's discrete state: the travel at the last command, the command and its instant (a release scan).
 * `within_fraction`: the lowest and highest travel a valve that stops short can reach; absent, it reaches both ends. */
export interface OnOffState { readonly travelAtCommand: number; readonly command: OnOffCommand; readonly at_s: number; readonly within_fraction?: readonly [number, number] | undefined }

/** A valve's record for the receipt and the case measures (closed-form instants, not scan-quantised). */
export interface OnOffValveRecord { readonly tag: string; readonly command: OnOffCommand; readonly commanded_s?: number | undefined; readonly opened_s?: number | undefined; readonly xgh_s?: number | undefined; readonly closed_s?: number | undefined; readonly xgl_s?: number | undefined; readonly label: typeof onOffLabel }

// Grid instants (k × scan) and command + stroke are two roundings of one instant: they agree within this slack.
const gridSlack = 1e-9 // xbuild:literal numerical: relative float slack on grid instants, not a plant value
const failActions: ReadonlyArray<FailAction> = ['fail-closed', 'fail-open', 'fail-in-place']

type ValveRow = Readonly<Record<string, unknown>>
/** The second shutdown valves in the oil lines from 20VA001 and 20VA002. The block's 20XV1007 and 20XV5012 are decided and not
 * built on the plant, and 27XV2007 stands on a system that isn't modelled. */
const secondOilValves = new Set(['OP01.S.20XV1006', 'OP01.S.20XV2006'])
/** Silvia's rows with a stroke, the hub inlet's first; the check valves of op01-s-compression have none. The flare drum's
 * drain valve stands shut but while a batch is drained, as a blowdown valve but for a blowdown. */
const silviaRows = (): ReadonlyArray<ValveRow> => ([op01SHubInlet.get('shutdownValves'), op01SEsdSegmentsS5.get('valves'), op01SEsdSegments.get('valves'), op01SCompression.get('valves'), op01SEsdSegmentsS6b.get('valves').filter(v => secondOilValves.has(v.tag)), [{ ...op01SFlareS5.get('drainValve'), service: 'drain' }]] as unknown as ReadonlyArray<ReadonlyArray<ValveRow>>).flat().filter(v => v.failAction !== undefined)
// spec: safety/esd-and-blowdown.md#valves
export const silviaOnOffTags = (): ReadonlyArray<string> => silviaRows().map(v => String(v.tag))

/** The element of `tag` (an instance tag, `OP01.S.20XV5001` or `OP01.CG.13XV0002-P01`, or as its block has it, `20XV1005`); a tag on no block, or a
 * row without both stroke times and a fail action, is refused. */
// spec: model/valves-and-actuators.md#onoff-valves
// spec: connections/hub-inlet-and-slug-catcher.md#protection
// spec: systems/wells/trees-and-chokes.md#protection
// spec: safety/esd-and-blowdown.md#valve-data
export const onOffValveOf = (tag: string): OnOffValve => {
  const nn = /^OP01\.CG\..*-P(\d{2})$/.exec(tag)?.[1]
  const cg = op01CgTreesChokes.get('valves').filter(v => v.valveClass === 'shutdown-final-element' && `OP01.CG.${nn === undefined ? v.tag : v.tag.replace('{nn}', nn)}` === tag)
  const rows = [...silviaRows().filter(v => v.tag === tag), ...cg] as ReadonlyArray<ValveRow>
  if (rows.length !== 1) throw new Error(`unsupported: ${tag} is not one on/off valve of op01-s-hub-inlet#shutdownValves, op01-s-esd-segments(-s5, -s6b)#valves, op01-s-compression#valves, op01-s-flare-s5#drainValve or op01-cg-trees-chokes#valves (found ${rows.length})`)
  const row = rows[0]!
  const stroke = (key: string): number => typeof row[key] === 'number' && row[key] > 0 ? row[key] : unsupported('code-on-off-valve', `${tag}.${key} (absent or not positive)`)
  const failAction = failActions.find(f => f === row.failAction) ?? unsupported('code-on-off-valve', `${tag}.failAction ${String(row.failAction)}`)
  const xgl = row.limitSwitchClosedTravel_fraction, xgh = row.limitSwitchOpenTravel_fraction, C = row.flowCoefficientMax_m2
  return { tag, strokeTimeOpen_s: stroke('strokeTimeOpen_s'), strokeTimeClose_s: stroke('strokeTimeClose_s'), failAction, ...(row.service === 'blowdown' || row.service === 'drain' ? { normallyShut: true as const } : {}), characteristic: String(row.characteristic), limitSwitchOpenTravel_fraction: typeof xgh === 'number' ? xgh : undefined, flowCoefficientMax_m2: typeof C === 'number' ? C : undefined, limitSwitchClosedTravel_fraction: typeof xgl === 'number' ? xgl : undefined, label: onOffLabel }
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

/** De-energise (a safety-node demand, or the signal lost) sends the valve to its fail end, or holds it where it is when it
 * fails in place; energise sends it to the other end. A valve under way turns at once, from the travel it has. */
// spec: model/valves-and-actuators.md#fail-position
// spec: model/valves-and-actuators.md#onoff-valves
export const onOffCommand = (valve: OnOffValve, state: OnOffState, demand: 'de-energise' | 'energise', at_s: number): OnOffState => {
  if (demand === 'energise' && valve.failAction === 'fail-in-place') unsupported('code-on-off-valve', `energising ${valve.tag}, which fails in place: neither end is its energised one`)
  const command = valve.failAction === 'fail-in-place' ? 'held' : (valve.failAction === 'fail-open') === (demand === 'de-energise') ? 'open' : 'closed'
  return { travelAtCommand: onOffTravel(valve, state, at_s), command, at_s, ...(state.within_fraction === undefined ? {} : { within_fraction: state.within_fraction }) }
}

/** Travel at `t_s`: from `travelAtCommand` at the stroke rate of the commanded direction, and exactly at the end from the
 * closed-form end of stroke within the grid slack, so a closure on t_k = k · scanPeriod_s reads closed there (SP-08). */
// spec: model/valves-and-actuators.md#onoff-valves
export const onOffTravel = (valve: OnOffValve, state: OnOffState, t_s: number): number => {
  if (!(t_s >= state.at_s)) unsupported('code-on-off-valve', `the travel of ${valve.tag} at ${t_s} s, before its command at ${state.at_s} s`)
  if (state.command === 'held') return state.travelAtCommand
  const to = endOf(state)
  if (reached(instantOf(valve, state, to), t_s)) return to
  return state.command === 'open' ? state.travelAtCommand + (t_s - state.at_s) / valve.strokeTimeOpen_s : state.travelAtCommand - (t_s - state.at_s) / valve.strokeTimeClose_s
}

/** The travel the last command ends at: the end it names, or as near as a valve that stops short comes. */
const endOf = ({ command, travelAtCommand, within_fraction: [low, high] = [0, 1] }: OnOffState): number => (command === 'held' ? travelAtCommand : command === 'open' ? high : low)
/** On its way at `t_s`: not yet where its last command ends. */
// spec: model/valves-and-actuators.md#onoff-valves
export const onOffMoving = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => onOffTravel(valve, state, t_s) !== endOf(state)
/** Stops short: from `at_s` on the valve doesn't pass `travel_fraction`, from the side it is on. Its last order stands. */
// spec: model/valves-and-actuators.md#failure-modes
export const onOffStopsShort = (valve: OnOffValve, state: OnOffState, travel_fraction: number, at_s: number): OnOffState => {
  const { within_fraction: _, ...now } = state, travel = onOffTravel(valve, now, at_s)
  return { ...now, travelAtCommand: travel, at_s, within_fraction: travel >= travel_fraction ? [travel_fraction, 1] : [0, travel_fraction] }
}

/** C f(h) of the element in its link's 1/C² sum, m2; Infinity (no resistance) for a row without a coefficient. */
// spec: model/valves-and-actuators.md#series-links
export const onOffCoefficient = (valve: OnOffValve, travel_fraction: number): number =>
  valve.flowCoefficientMax_m2 === undefined ? Infinity : valve.flowCoefficientMax_m2 * inherentCharacteristic(valve.characteristic, travel_fraction)

/** C_link / C of a valve of coefficient `C_m2` with `inSeries_m2` in its line (1/C² sum). */
// spec: model/valves-and-actuators.md#series-links
export const seriesShare = (C_m2: number, inSeries_m2: number): number => (1 + (C_m2 / inSeries_m2) ** 2) ** (-1 / 2)

/** Closed (travel exactly 0): the link carries zero flow and no law is evaluated. */
// spec: model/operating-equations.md#events-at-choke-and-valve-closure
export const onOffClosed = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => onOffTravel(valve, state, t_s) === 0

/** The closed limit switch (`<tag>.BCL`): travel ≤ `limitSwitchClosedTravel_fraction`; a valve without XGL refuses. */
// spec: model/valves-and-actuators.md#switches
export const onOffXgl = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => {
  const travel = xglFraction(valve)
  return state.command === 'closed' && endOf(state) <= travel ? reached(instantOf(valve, state, travel), t_s) : onOffTravel(valve, state, t_s) <= travel
}

/** The open limit switch (`<tag>.BCH`): travel ≥ `limitSwitchOpenTravel_fraction`; a valve without XGH refuses. */
// spec: model/valves-and-actuators.md#switches
export const onOffXgh = (valve: OnOffValve, state: OnOffState, t_s: number): boolean => {
  const travel = valve.limitSwitchOpenTravel_fraction ?? unsupported('code-on-off-valve', `the XGH of ${valve.tag} (no open limit switch on its row)`)
  return state.command === 'open' && endOf(state) >= travel ? reached(instantOf(valve, state, travel), t_s) : onOffTravel(valve, state, t_s) >= travel
}

/** The record: the closed-form instants after the last command of travel 0 and XGL, or of travel 1 and XGH; absent for a
 * place the valve doesn't come to. A valve that stands as it started has no command. */
// spec: model/valves-and-actuators.md#switches
export const onOffRecord = (valve: OnOffValve, state: OnOffState): OnOffValveRecord => {
  const base: OnOffValveRecord = { tag: valve.tag, command: state.command, label: onOffLabel }
  if (state.command === 'held') return { ...base, commanded_s: state.at_s }
  const { limitSwitchClosedTravel_fraction: xgl, limitSwitchOpenTravel_fraction: xgh } = valve
  const at = (travel: number | undefined) => (travel === undefined || (state.command === 'open' ? travel > endOf(state) : travel < endOf(state)) ? undefined : instantOf(valve, state, travel))
  if (state.command === 'open') return state.travelAtCommand === 1 ? base : { ...base, commanded_s: state.at_s, opened_s: at(1), xgh_s: at(xgh) }
  if (valve.normallyShut && state.travelAtCommand === 0) return base
  return { ...base, commanded_s: state.at_s, closed_s: at(0), xgl_s: at(xgl) }
}

/** The instant the last command brings travel to `travel` (the command instant if it is there or past it already). */
const instantOf = (valve: OnOffValve, state: OnOffState, travel: number): number =>
  state.at_s + (state.command === 'open' ? Math.max(0, travel - state.travelAtCommand) * valve.strokeTimeOpen_s : Math.max(0, state.travelAtCommand - travel) * valve.strokeTimeClose_s)
const reached = (instant_s: number, t_s: number): boolean => t_s >= instant_s - gridSlack * Math.max(1, instant_s)

const xglFraction = (valve: OnOffValve): number => valve.limitSwitchClosedTravel_fraction ?? unsupported('code-on-off-valve', `the XGL of ${valve.tag} (no closed limit switch on its row)`)
