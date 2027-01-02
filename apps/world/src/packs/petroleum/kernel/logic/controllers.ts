// CA level and interface loops at F1-RC03 (IC): the discrete positional PI with back-calculation at the control-node
// scan, `action`, split range, modes auto and manual with bumpless switching both ways, a bumpless start from the hot
// reference's `controllerOutput_fraction`. Loops: 20LIC1001, 20LIC1002 (F1-RC03); RC-47 adds the rows 20PIC5001,
// 20LIC5001, 20LIC5002 (op01-loops-hub-inlet) and 20LIC2001, 20LIC2002 (op01-loops-separation). Not built: 20PIC2001
// (no F2 actuator), 20TIC5001 (cut, REL: no heater
// outlet temperature is computed). Cascade follows the external set point XR, which a sequence writes; the internal set
// point stays and auto returns to it. Tracking (force or floor) acts in every mode; no loop of the F2 platforms has it.
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { bindingOf, type Indication, type VariableId } from '../measurement/measurement.ts'
import type { WriteCommand, WriteRefusalId, WriteResult } from '../network/subsystem.ts'

export type LoopMode = 'auto' | 'manual' | 'cascade'
const loopModes: ReadonlyArray<unknown> = ['auto', 'manual', 'cascade'] satisfies ReadonlyArray<LoopMode>

/** Logic state of a CA loop (not part of y); owner: controllers. */
export interface ControllerState {
  loopTag: string
  mode: LoopMode
  /** The internal set point; in cascade the loop follows `externalSetPoint` (XR) instead. */
  setPoint: number
  externalSetPoint?: number | undefined
  /** Output fraction 0..1 before the split range. */
  output: number
  integral: number
}

export interface SplitRangeLeg {
  /** A valve, or the loop that a leg to a machine cascades to. */
  readonly valveTag: string
  readonly outputStart_fraction: number
  readonly outputEnd_fraction: number
}

/** A CA loop as the law reads it, from an op01-loops-separation#loops element. A `single` loop has one leg over the
 * whole output. */
export interface LevelLoop {
  readonly loopTag: string
  readonly controlledVariableTag: string
  readonly variableId: VariableId
  readonly action: 'direct' | 'reverse'
  readonly proportionalGain_si: number
  readonly integralTime_s: number
  readonly legs: ReadonlyArray<SplitRangeLeg>
  readonly modes: ReadonlyArray<LoopMode>
  readonly setPointRangeLow_si: number
  readonly setPointRangeHigh_si: number
  readonly tracking?: LoopTracking | undefined
}
/** `trackingTriggers` with the loop's law: while a term holds, the output is at `output_fraction` (force) or not below it. */
export interface LoopTracking { readonly law: 'force' | 'floor'; readonly output_fraction: number; readonly triggers: ReadonlyArray<TrackingTerm>; readonly invalidHolds: boolean }
export type TrackingTerm = string | { readonly not: TrackingTerm } | { readonly all: ReadonlyArray<TrackingTerm> }

// The output is a fraction of travel demand: its limits are the ends of the range, not engineering values.
const outputLow = 0
const outputHigh = 1
const clamp = (v: number): number => Math.min(Math.max(v, outputLow), outputHigh)
const refuse = (reasonId: WriteRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })
/** e_k signed by `action`: a direct-acting loop opens its valve as the measured value rises above the set point. */
const error = (loop: LevelLoop, setPoint: number, indication: Indication): number => {
  if (indication.variableId !== loop.variableId) throw new Error(`unsupported: ${loop.loopTag} reads ${loop.variableId}, not ${indication.variableId}`)
  return loop.action === 'direct' ? indication.value - setPoint : setPoint - indication.value
}

/** The loop element resolved; refused: a template other than CA, a nonzero derivative time, and a leg to another loop
 * unless `cascadeLegs` (the separation as joined parts, which give that leg's output on as a demand). */
// spec: control/loops-separation.md#level-and-interface-loops
// spec: control/loops-separation.md#selected-values
export const levelLoop = (element: Readonly<Record<string, unknown>>, variableId: VariableId, cascadeLegs = false): LevelLoop => {
  const loopTag = String(element.loopTag)
  const need = <T>(key: string, ok: (v: unknown) => boolean): T => {
    if (!ok(element[key])) throw new Error(`unsupported: op01-loops-separation#loops[loopTag=${loopTag}].${key} is absent or not usable at F1`)
    return element[key] as T
  }
  const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  if (element.template !== 'CA') throw new Error(`unsupported: ${loopTag} is not a CA loop`)
  if (need<number>('derivativeTime_s', isNumber) !== 0) throw new Error(`unsupported: ${loopTag} has derivative action`)
  const tracking = element.trackingTriggers === undefined ? undefined : { law: need<LoopTracking['law']>('trackingLaw', v => v === 'force' || v === 'floor'), output_fraction: need<number>('trackingOutput_fraction', isNumber), triggers: need<ReadonlyArray<TrackingTerm>>('trackingTriggers', Array.isArray), invalidHolds: need<string>('invalidTermReading', v => v === 'holds' || v === 'does-not-hold') === 'holds' }
  const manipulated = need<ReadonlyArray<string>>('manipulatedTags', Array.isArray)
  const structure = need<string>('structure', v => v === 'single' || v === 'split-range')
  const legs: ReadonlyArray<SplitRangeLeg> = structure === 'single'
    ? manipulated.length === 1 ? [{ valveTag: manipulated[0]!, outputStart_fraction: outputLow, outputEnd_fraction: outputHigh }] : need('manipulatedTags', () => false)
    : need<ReadonlyArray<Record<string, unknown>>>('splitRange', Array.isArray).map(leg => {
      const valveTag = leg.valveTag ?? (cascadeLegs ? leg.cascadeToLoopTag : undefined)
      if (typeof valveTag !== 'string' || !isNumber(leg.outputStart_fraction) || !isNumber(leg.outputEnd_fraction)) return need('splitRange', () => false)
      return { valveTag, outputStart_fraction: leg.outputStart_fraction as number, outputEnd_fraction: leg.outputEnd_fraction as number }
    })
  return {
    loopTag, variableId, legs,
    controlledVariableTag: need('controlledVariableTag', v => typeof v === 'string'),
    action: need('action', v => v === 'direct' || v === 'reverse'),
    proportionalGain_si: need('proportionalGain_si', isNumber),
    integralTime_s: need('integralTime_s', v => isNumber(v) && (v as number) > 0),
    modes: need('modes', v => Array.isArray(v) && v.length > 0 && v.every(m => loopModes.includes(m))),
    setPointRangeLow_si: need('setPointRangeLow_si', isNumber),
    setPointRangeHigh_si: need('setPointRangeHigh_si', isNumber),
    ...(tracking === undefined ? {} : { tracking }),
  }
}

/** Auto at the set point with the integral chosen so the first output equals the hot reference's output (bumpless). */
// spec: systems/separation/hp-separator.md#control
export const startController = (loop: LevelLoop, setPoint: number, output_fraction: number, indication: Indication): ControllerState => {
  if (!loop.modes.includes('auto')) throw new Error(`unsupported: ${loop.loopTag} has no auto mode`)
  if (!(output_fraction >= outputLow && output_fraction <= outputHigh)) throw new Error(`unsupported: ${loop.loopTag} start output ${output_fraction} is outside 0..1`)
  return { loopTag: loop.loopTag, mode: 'auto', setPoint, output: output_fraction, integral: output_fraction - loop.proportionalGain_si * error(loop, setPoint, indication) }
}

/** Whether a tracking term of the loop holds. `status`: a referenced status, undefined where it can't be read; that
 * innermost term then counts as the element's `invalidTermReading` says. */
// spec: control/loops-separation.md#trip-law-a-floor
export const trackingHolds = (tracking: LoopTracking, status: (reference: string) => boolean | undefined): boolean => {
  const holds = (term: TrackingTerm): boolean => {
    if (typeof term === 'string') return status(term) ?? tracking.invalidHolds
    if ('all' in term) return term.all.every(holds)
    const inner = typeof term.not === 'string' ? status(term.not) : holds(term.not)
    return inner === undefined ? tracking.invalidHolds : !inner
  }
  return tracking.triggers.some(holds)
}
/** The set point the loop acts on. */
const activeSetPoint = (state: ControllerState): number => (state.mode === 'cascade' ? state.externalSetPoint! : state.setPoint)

/** One scan of the CA law on the indication. Manual holds the output. `tracks` (`trackingHolds`) acts in every mode: the
 * output is the tracking output (force) or not below it (floor), and the integral follows, so the release has no step. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const scanController = (loop: LevelLoop, state: ControllerState, indication: Indication, scanPeriod_s: number, tracks = false): void => {
  const track = tracks ? loop.tracking : undefined, kc = loop.proportionalGain_si
  if (state.mode === 'manual' || track?.law === 'force') {
    if (track === undefined) return
    state.output = track.law === 'force' ? track.output_fraction : Math.max(state.output, track.output_fraction)
    if (state.mode !== 'manual') state.integral = state.output - kc * error(loop, activeSetPoint(state), indication)
    return
  }
  const e = error(loop, activeSetPoint(state), indication)
  state.integral += kc * scanPeriod_s / loop.integralTime_s * e
  const v = kc * e + state.integral
  state.output = Math.max(clamp(v), track?.output_fraction ?? outputLow)
  if (state.output !== v) state.integral = state.output - kc * e
}

/** Each leg's valve demand (fraction) from the output. */
// spec: control/loops-separation.md#split-ranges-of-the-water-valves
export const valveDemands = (loop: LevelLoop, output: number): ReadonlyArray<{ readonly valveTag: string; readonly demand_fraction: number }> =>
  loop.legs.map(leg => ({ valveTag: leg.valveTag, demand_fraction: clamp((output - leg.outputStart_fraction) / (leg.outputEnd_fraction - leg.outputStart_fraction)) }))

/** Validates a write at `write` time (refusals `mode-not-allowed`, `out-of-range`); the subsystem queues it and calls
 * `applyWrite` at the next scan. A set point is taken in every mode, inside the loop's range. XR has no stated range: it
 * is a sequence's, and may lie outside the operator's (a draw-down). `externalSetPoint`: the XR written so far, if any. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const validateWrite = (loop: LevelLoop, command: WriteCommand, externalSetPoint?: number): WriteResult => {
  if (command.kind === 'set-point') return command.value >= loop.setPointRangeLow_si && command.value <= loop.setPointRangeHigh_si ? { ok: true } : refuse('out-of-range', `${loop.loopTag} set point ${command.value} is outside its range ${loop.setPointRangeLow_si}–${loop.setPointRangeHigh_si}`)
  if (command.kind === 'external-set-point') return !loop.modes.includes('cascade') ? refuse('mode-not-allowed', `${loop.loopTag} has no cascade`) : Number.isFinite(command.value) ? { ok: true } : refuse('out-of-range', `${loop.loopTag} external set point ${command.value}`)
  if (command.kind !== 'mode') return refuse('mode-not-allowed', `${loop.loopTag} is a loop; it takes no ${command.kind} command`)
  if (!loop.modes.includes(command.mode)) return refuse('mode-not-allowed', `${loop.loopTag} has no mode ${command.mode}`)
  // Only a sequence writes XR (CR-112): until one has, cascade has nothing to follow.
  if (command.mode === 'cascade' && externalSetPoint === undefined) return refuse('mode-not-allowed', `${loop.loopTag}: cascade has no external set point yet; a sequence writes it`)
  if (command.output === undefined) return { ok: true }
  if (command.mode !== 'manual') return refuse('mode-not-allowed', `${loop.loopTag}: an output is written only with manual`)
  if (!(command.output >= outputLow && command.output <= outputHigh)) return refuse('out-of-range', `${loop.loopTag} output ${command.output} is outside 0..1`)
  return { ok: true }
}

/** Applies a validated write. A mode change is bumpless: manual takes `output` (or holds), auto re-seeds the integral. A
 * new set point acts through the law at this scan. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const applyWrite = (loop: LevelLoop, state: ControllerState, command: WriteCommand, indication: Indication): void => {
  const result = validateWrite(loop, command, state.externalSetPoint)
  if (!result.ok || (command.kind !== 'mode' && command.kind !== 'set-point' && command.kind !== 'external-set-point')) throw new Error(`unsupported: ${loop.loopTag} write applied unvalidated: ${result.ok ? command.kind : result.message}`)
  if (command.kind === 'set-point') { state.setPoint = command.value; return }
  if (command.kind === 'external-set-point') { state.externalSetPoint = command.value; return }
  state.mode = command.mode
  if (command.output !== undefined) state.output = command.output
  state.integral = state.output - loop.proportionalGain_si * error(loop, activeSetPoint(state), indication)
}

/** The CA loops RC-47 runs (plan-RC-47 Loops live), in scan order. */
export const rc47LoopTags = ['OP01.S.20PIC5001', 'OP01.S.20LIC5001', 'OP01.S.20LIC5002', '20LIC2001', '20LIC2002'] as const

/** A loop row by tag from op01-loops-hub-inlet or op01-loops-separation, bound to the variable its `setPointRef` names. */
// spec: control/loops-hub-inlet.md#loops-of-the-hub-inlet
// spec: control/loops-separation.md#level-and-interface-loops
export const loopRow = (loopTag: string): LevelLoop => {
  const rows = [...op01LoopsHubInlet.get('loops'), ...op01LoopsSeparation.get('loops')] as ReadonlyArray<Readonly<Record<string, unknown>>>
  const found = rows.filter(r => r.loopTag === loopTag)
  if (found.length !== 1) throw new Error(`unsupported: ${found.length} loop rows for ${loopTag}`)
  const row = found[0]!
  if (typeof row.setPointRef !== 'string') throw new Error(`unsupported: ${loopTag} has no setPointRef to bind its measured variable`)
  return levelLoop(row, bindingOf(String(row.controlledVariableTag), row.setPointRef).variableId)
}
