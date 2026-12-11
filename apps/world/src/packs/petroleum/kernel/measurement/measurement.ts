// Measurement at F1-RC03 (IC): an indication is the truth variable sampled at the control-node scan and held until
// the next (zero-order hold); lag and noise are cut (REL plan-2). Fixed binding: a tag is bound to the variable its
// referencing key names (20VA001 level, interface and oil-bay keys; pressure stacks); any other key raises.
// `travel.*` ids are parked to RC-04.
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import type { ProcessValues } from '../network/subsystem.ts'

/** Truth variable ids on the read port (`ProcessValues.read`); `<volumeId>` is the kernel volume. */
export type VariableId = `pressure.${string}` | `level.${string}` | `interfaceLevel.${string}` | `oilBayLevel.${string}`

/** `sampled_s`: the scan instant the value was sampled at. */
export interface Indication { readonly tag: string; readonly variableId: VariableId; readonly value: number; readonly sampled_s: number }

export interface TagBinding { readonly tag: string; readonly variableId: VariableId }

/** Sampled at every control-node scan before the loops; logic reads indications only, never truth. */
export interface Measurement {
  readonly sample: (t_s: number, truth: ProcessValues) => void
  /** The held indication of `tag`; a tag never bound, or read before the first sample, raises. */
  readonly read: (tag: string) => Indication
}

const vesselKey = /^op01-s-hp-separator#(oilBayLevel|interfaceLevel|level)(TripLow|AlarmLow|Normal|AlarmHigh|TripHigh)_m$/
const stackKey = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.[A-Za-z]+_Pa$/

/** The variable a block reference names (`op01-s-hp-separator#oilBayLevelNormal_m` → `oilBayLevel.20VA001`,
 * `op01-design-basis#pressureStacks[volumeId=20VA001].<key>_Pa` → `pressure.20VA001`); any other raises `unsupported`.
 * W-19: alarm tags (20LT1004–1006) and loop tags (20LT1001–1003) bind by their key, so both reach the same variable. */
// spec: systems/separation/hp-separator.md#instrumentation-and-visibility
export const bindingOf = (tag: string, reference: string): TagBinding => {
  const vessel = vesselKey.exec(reference)
  if (vessel !== null) return { tag, variableId: `${vessel[1] as 'level'}.${op01SHpSeparator.get('vesselTag')}` }
  const stack = stackKey.exec(reference)
  if (stack !== null) return { tag, variableId: `pressure.${stack[1]!}` }
  throw new Error(`unsupported: no measured variable for ${tag} from the key ${reference}`)
}

/** A tag bound to two different variables is refused (the same binding twice is one binding). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createMeasurement = (bindings: ReadonlyArray<TagBinding>): Measurement => {
  const bound = new Map<string, VariableId>()
  for (const { tag, variableId } of bindings) {
    const other = bound.get(tag)
    if (other !== undefined && other !== variableId) throw new Error(`unsupported: ${tag} is bound to both ${other} and ${variableId}`)
    bound.set(tag, variableId)
  }
  const held = new Map<string, Indication>()
  return {
    sample: (t_s, truth) => { for (const [tag, variableId] of bound) held.set(tag, { tag, variableId, value: truth.read(variableId), sampled_s: t_s }) },
    read: tag => {
      const indication = held.get(tag)
      if (indication === undefined) throw new Error(bound.has(tag) ? `${tag} is read before its first sample` : `unsupported: no measurement bound to ${tag}`)
      return indication
    },
  }
}
