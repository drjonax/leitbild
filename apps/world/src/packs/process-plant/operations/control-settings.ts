import type { ProcessVariableValue } from '../graph/index.ts'
import { formatConfigurationQuantity, formatQuantity } from '../quantity-text.ts'
import { assertProcessPlantVariableValueValid } from '../runtime/variable-validation.ts'
import type { OfferedControl } from './controls.ts'

// What a setting of an offered control reads as, and how long its equipment
// may take to follow: the rules World's derivation (controls.ts), its
// observation and the display's panels share. A leaf: it reads only the
// offered control it is handed, the quantity words and the value validator,
// so a page that draws a control loads no plant model, I&C or runtime with it
// (tests/process-plant-ui-boundary.test.ts).

/** A finite target in the native physical domain; not a claim that the measured
 * process has already reached that target. */
export const setpointSetting = (control: OfferedControl, value: ProcessVariableValue): { readonly ok: true; readonly word: string } | { readonly ok: false; readonly reason: string } => {
  const target = control.setpoint
  if (target === undefined) throw new Error(`${control.path} is no controller target`)
  try {
    assertProcessPlantVariableValueValid({ path: control.path, descriptor: { quantity: target.quantity, unit: target.unit,
      ...(target.limits === undefined ? {} : { limits: { hardRange: target.limits } }),
    } }, value)
  } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) } }
  if (typeof value !== 'number') return { ok: false, reason: `${control.target} takes a numeric target` }
  return { ok: true, word: `SET ${formatConfigurationQuantity(value, target.unit)}` }
}

/**
 * The word a demand control's setting reads with from where the equipment
 * stands (`position`, in the command's unit): "OPEN to 40 %" at or above
 * it, "THROTTLE to 40 %" below it, OPEN and SHUT at the ends; or why the
 * value is no setting of it: outside its span, or between its steps.
 */
export const demandSetting = (control: OfferedControl, value: ProcessVariableValue, position: number): { readonly ok: true; readonly word: string } | { readonly ok: false; readonly reason: string } => {
  const demand = control.demand
  if (demand === undefined) throw new Error(`${control.path} is no demand control`)
  const shown = (setting: number): string => formatQuantity(setting, demand.unit, demand.step)
  const span = `${control.target} is set from ${shown(demand.min)} to ${shown(demand.max)} in steps of ${shown(demand.step)}`
  if (typeof value !== 'number' || value < demand.min || value > demand.max) return { ok: false, reason: span }
  const steps = (value - demand.min) / demand.step
  if (Math.abs(steps - Math.round(steps)) > 1e-6) return { ok: false, reason: span }
  const end = control.options.find(option => option.value === value)
  if (end !== undefined) return { ok: true, word: end.word }
  return { ok: true, word: `${value < position ? demand.words.throttle : demand.words.open} to ${shown(value)}` }
}

/**
 * How long after a command its equipment may still be travelling before it
 * reads as not followed: its travel time and a quarter of it more, at least
 * 2 s more (plan-final I-2). The display's not-followed rule uses the same.
 */
export const followAllowanceMs = (travelMs: number): number => travelMs + Math.max(travelMs / 4, 2_000)
