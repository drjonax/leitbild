// The two conflicts of an on/off valve with both limit switches (the SCD template SBV), seen from its orders and its
// switches at each scan. Travel: the ordered end not made within the page's factor times the stroke. Feedback: the ordered
// end, once made, lost with no new order (a valve that has lost its signal or its air). Either comes in when it has stood for
// the page's delay, and stays until the operator resets it. Both switches made at once can't happen here: no fault of a
// switch is built.
import { op01Scd } from '../../blocks/op01-scd.ts'
import type { OnOffValve } from '../equipment/on-off-valve.ts'
import { delayOver } from './alarms.ts'

export type ValveConflict = 'travel' | 'feedback'
/** `made`: the end of this order has been confirmed. `since`: from when each conflict has stood; `raised`: come in, and not reset. */
export interface ValveSupervision {
  readonly to: 'open' | 'closed'; readonly at_s: number; readonly made: boolean; readonly lost: boolean
  readonly since: Readonly<Partial<Record<ValveConflict, number>>>; readonly raised: ReadonlyArray<ValveConflict>
}
/** At rest at the end it is ordered to. */
// spec: control/scd-library.md#sbv--onoff-valve-pas-f417
export const supervisionAtRest = (to: 'open' | 'closed', at_s = 0): ValveSupervision => ({ to, at_s, made: true, lost: false, since: {}, raised: [] })
/** An order; one to the same end again changes nothing. */
// spec: control/scd-library.md#sbv--onoff-valve-pas-f417
export const supervisedOrder = (s: ValveSupervision, to: 'open' | 'closed', at_s: number): ValveSupervision => (s.to === to ? s : { ...s, to, at_s, made: false })
/** The operator's reset: what is still wrong comes in again after its delay. */
// spec: control/scd-library.md#sbv--onoff-valve-pas-f417
export const supervisionReset = (s: ValveSupervision): ValveSupervision => ({ ...s, made: s.made && !s.lost, lost: false, since: {}, raised: [] })
/** One scan at `t_s`; `at`: the end whose switch is made. */
// spec: control/scd-library.md#sbv--onoff-valve-pas-f417
export const supervise = (s: ValveSupervision, valve: OnOffValve, at: 'open' | 'closed' | 'between' | undefined, t_s: number): ValveSupervision => {
  const there = at === s.to, lost = s.lost || (s.made && !there), made = s.made || there
  const late = !made && t_s - s.at_s > op01Scd.get('travelTimeFactor_fraction') * (s.to === 'open' ? valve.strokeTimeOpen_s : valve.strokeTimeClose_s)
  if (!lost && !late && s.since.travel === undefined && s.since.feedback === undefined) return made === s.made ? s : { ...s, made }
  const since = { ...(late ? { travel: s.since.travel ?? t_s } : {}), ...(lost ? { feedback: s.since.feedback ?? t_s } : {}) }
  const raised = (['travel', 'feedback'] as const).filter(kind => s.raised.includes(kind) || (since[kind] !== undefined && delayOver(since[kind], t_s, op01Scd.get('conflictAlarmTimeDelay_s'))))
  return { ...s, made, lost, since, raised }
}
