// TRIAL (the integrator's `trialLongStep`, off by default): what a platform's logic, operator and valves stand at after a
// scan, so that a long step ends at the scan where any of it changes and none starts while a valve is on its way. The
// control valves of the loops in auto are left out: they move a little at every scan, and follow inside a long step.
import type { SavedFaultSide } from './subsystem-f2-faults.ts'
import type { SavedOperator } from './subsystem-f2-operator.ts'
import type { F2Platform } from './subsystem-f2.ts'

/** How near its target a valve set by hand counts as having arrived. */
const arrived_fraction = 1e-3 // xbuild:literal trial setting

export interface Standing { readonly state: string; readonly moving: boolean }
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const standingOf = (part: Pick<F2Platform, 'truth' | 'steady'>): Standing => {
  if (part.steady.discrete !== undefined) return part.steady.discrete()
  const { alarms, loops, valves = [], shutdowns, drives } = part.truth()
  const saved = (part.steady.saveState?.() ?? {}) as { readonly operator?: SavedOperator; readonly faults?: SavedFaultSide; readonly inletChoke?: { readonly sent?: number | undefined; readonly chokeFaulted: boolean } }
  const byHand = loops.filter(l => l.variableId.startsWith('travel.')) // Carl-Gustaf's chokes, each on its ramp
  const targets = new Map<string, number | undefined>(byHand.map(l => [l.volumeId, l.output_fraction]))
  const { sent, chokeFaulted } = saved.inletChoke ?? { chokeFaulted: false }
  return {
    state: JSON.stringify([
      alarms.map(a => [a.alarmId, a.active, a.phase]), shutdowns, drives, valves.map(v => v.command), part.steady.safety?.().nodes,
      loops.map(l => [l.mode, l.setPoint, l.externalSetPoint]), byHand.map(l => l.output_fraction), sent, chokeFaulted,
      saved.operator?.queued, saved.faults?.queued, saved.faults?.valves,
    ]),
    moving: valves.some(v => {
      if (v.command !== undefined) return (v.command === 'open' && v.travel_fraction < 1) || (v.command === 'closed' && v.travel_fraction > 0)
      const to = targets.get(v.tag) ?? (v.tag.endsWith('20HV5001') && !chokeFaulted ? sent : undefined)
      return to !== undefined && Math.abs(to - v.travel_fraction) > arrived_fraction
    }),
  }
}
