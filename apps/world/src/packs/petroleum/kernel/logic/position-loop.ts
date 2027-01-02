// The choke loop of a Carl-Gustaf producer, `OP01.CG.13HIC0004-P{nn}` (op01-loops-wells#loops): a CA that sets an opening
// and measures nothing. In auto the output rises to the set point at the loop's rate and falls to it at once; in manual
// it is the operator's. In every mode the opening sent stops at the choke's stop. Not built: cascade and the opening
// schedule (only SYS-04 writes them).
import { op01CgInflowLimitS6b } from '../../blocks/op01-cg-inflow-limit-s6b.ts'
import { op01CgTreesChokesS4 } from '../../blocks/op01-cg-trees-chokes-s4.ts'
import { op01LoopsWells } from '../../blocks/op01-loops-wells.ts'
import { one } from '../../blocks/reader.ts'
import type { WriteCommand, WriteRefusalId, WriteResult } from '../network/subsystem.ts'
import { unsupported } from '../unsupported.ts'

export interface PositionLoop {
  readonly loopTag: string
  readonly valveTag: string
  readonly setPointRangeLow_si: number
  readonly setPointRangeHigh_si: number
  readonly riseRate_fraction_per_s: number
  readonly stop_fraction: number
  readonly minimumOpening_fraction: number
}
export interface PositionState { mode: 'auto' | 'manual'; setPoint: number; output: number }

/** The loop of the producer `wellId` (`OP01.CG.P01`). */
// spec: control/loops-wells.md#choke-loop
export const positionLoopOf = (wellId: string): PositionLoop => {
  const row = one(op01LoopsWells.get('loops') as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.structure === 'position', 'op01-loops-wells#loops, the choke loop')
  const at = (tag: unknown) => String(tag).replace('{nn}', wellId.slice(-2)), number = (key: string) => (typeof row[key] === 'number' ? row[key] : unsupported('a contract change', `op01-loops-wells#loops ${key}`))
  return {
    loopTag: at(row.loopTag), valveTag: at((row.manipulatedTags as ReadonlyArray<string>)[0]), setPointRangeLow_si: number('setPointRangeLow_si'), setPointRangeHigh_si: number('setPointRangeHigh_si'),
    riseRate_fraction_per_s: number('outputRateUpMax_fraction_per_s'), stop_fraction: op01CgInflowLimitS6b.get('chokeStopTravel_fraction'), minimumOpening_fraction: op01CgTreesChokesS4.get('chokeStrokeAtStart').minimumControllableOpening_fraction,
  }
}

const refuse = (reasonId: WriteRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })
// spec: control/loops-wells.md#choke-loop
export const validatePosition = (loop: PositionLoop, command: WriteCommand): WriteResult => {
  const within = (value: number, what: string): WriteResult => (value >= loop.setPointRangeLow_si && value <= loop.setPointRangeHigh_si ? { ok: true } : refuse('out-of-range', `${loop.loopTag} ${what} ${value} is outside ${loop.setPointRangeLow_si}–${loop.setPointRangeHigh_si}`))
  if (command.kind === 'set-point') return command.value > 0 && command.value < loop.minimumOpening_fraction ? refuse('out-of-range', `${loop.loopTag}: ${command.value} is below the minimum controllable opening ${loop.minimumOpening_fraction}`) : within(command.value, 'set point')
  if (command.kind !== 'mode') return refuse('mode-not-allowed', `${loop.loopTag} is a loop; it takes no ${command.kind} command`)
  if (command.mode === 'cascade') return refuse('mode-not-allowed', `${loop.loopTag}: cascade follows SYS-04, which is not built`)
  if (command.output === undefined) return { ok: true }
  return command.mode === 'manual' ? within(command.output, 'output') : refuse('mode-not-allowed', `${loop.loopTag}: an output is written only with manual`)
}
/** A validated write. The output stands where it was at a change of mode, so the choke moves on by the law alone. */
// spec: control/loops-wells.md#choke-loop
export const applyPosition = (state: PositionState, command: WriteCommand): void => {
  if (command.kind === 'set-point') state.setPoint = command.value
  if (command.kind === 'mode') { state.mode = command.mode as PositionState['mode']; if (command.output !== undefined) state.output = command.output }
}
/** One scan: the opening to send. */
// spec: control/loops-wells.md#choke-loop
export const scanPosition = (loop: PositionLoop, state: PositionState, scanPeriod_s: number): number => {
  if (state.mode === 'auto') state.output = Math.min(state.setPoint, state.output + loop.riseRate_fraction_per_s * scanPeriod_s)
  state.output = Math.min(state.output, loop.stop_fraction)
  return state.output
}
