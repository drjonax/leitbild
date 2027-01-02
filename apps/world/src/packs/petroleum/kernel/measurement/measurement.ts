// Measurement at F1-RC03 (IC): an indication is the truth variable sampled at the control-node scan and held until
// the next (zero-order hold); lag and noise are cut (REL plan-2). Fixed binding: a tag is bound to the variable its
// referencing key names (level, interface and oil-bay keys of 20VA001, 20VA002 and 20VA005; pressure stacks, S1 and
// S2); any other key raises. F2 volume ids: OP01.S.20VA002 (op01-s-mp-separator's vessel at F2) and OP01.S.20VA005.
import { op01SCoalescerStabilisation } from '../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SLpSeparator } from '../../blocks/op01-s-lp-separator.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import type { ProcessValues } from '../network/subsystem.ts'

/** Truth variable ids on the read port (`ProcessValues.read`); `<volumeId>` is the kernel volume. */
export type VariableId = `pressure.${string}` | `level.${string}` | `interfaceLevel.${string}` | `oilBayLevel.${string}` | `travel.${string}` | `status.${string}`
  | `gasMass.${string}` | `oilMass.${string}` | `oilBayMass.${string}` | `waterMass.${string}` | `temperature.${string}` | `wallTemperature.${string}` | `speed.${string}` | `flow.${string}` | `volumeFlow.${string}`

/** `sampled_s`: the scan instant the value was sampled at. `quality`: absent where the reading is good;
 * `unavailable`: the transmitter has failed and `value` is its last. */
export interface Indication { readonly tag: string; readonly variableId: VariableId; readonly value: number; readonly sampled_s: number; readonly quality?: 'outside-hard-range' | 'unavailable' | undefined }

export interface TagBinding { readonly tag: string; readonly variableId: VariableId }

/** Sampled at every control-node scan before the loops; logic reads indications only, never truth. */
export interface Measurement {
  readonly has: (tag: string) => boolean
  readonly sample: (t_s: number, truth: ProcessValues) => void
  /** The held indication of `tag`; a tag never bound, or read before the first sample, raises. */
  readonly read: (tag: string) => Indication
  /** The held samples (saved states, testing only). */
  readonly saveState: () => ReadonlyArray<Indication>
  readonly loadState: (saved: ReadonlyArray<Indication>) => void
}

const vesselKey = /^(op01-s-hp-separator|op01-s-mp-separator|op01-s-lp-separator|op01-s-coalescer-stabilisation|op01-s-hub-inlet)#(oilBayLevel|interfaceLevel|level)(AlarmLow|Normal|AlarmHigh)_m$/
const stackKey = /^op01-design-basis(?:-s2)?#pressureStacks(?:S2)?\[volumeId=([^\]]+)\]\.[A-Za-z]+_Pa$/
/** The vessels that only the separation as joined parts computes. */
const partsOnly = /^op01-s-(lp-separator|coalescer-stabilisation)#/
/** The kernel volume of each vessel block: 20VA001 at F1 (its S1 id), 20VA002 and 20VA005 at F2 (instance ids). */
const vesselVolume: Readonly<Record<string, () => string>> = {
  'op01-s-hp-separator': () => op01SHpSeparator.get('vesselTag'),
  'op01-s-mp-separator': () => `OP01.S.${op01SMpSeparator.get('vesselTag')}`,
  'op01-s-lp-separator': () => op01SLpSeparator.get('vesselTag'),
  'op01-s-coalescer-stabilisation': () => op01SCoalescerStabilisation.get('coalescerTag'),
  'op01-s-hub-inlet': () => op01SHubInlet.get('vesselTag'),
}

/** The variable a block reference names (`op01-s-hp-separator#oilBayLevelNormal_m` → `oilBayLevel.20VA001`,
 * `op01-design-basis#pressureStacks[volumeId=20VA001].<key>_Pa` → `pressure.20VA001`); any other raises `unsupported`.
 * The third separator's and the coalescer's levels bind only with `separation`, where Silvia's separation stands as joined parts.
 * W-19: alarm tags (20LT1004–1006) and loop tags (20LT1001–1003) bind by their key, so both reach the same variable. */
// spec: systems/separation/hp-separator.md#instrumentation-and-visibility
export const bindingOf = (tag: string, reference: string, separation = false): TagBinding => {
  const vessel = !separation && partsOnly.test(reference) ? null : vesselKey.exec(reference)
  if (vessel !== null) return { tag, variableId: `${vessel[2] as 'level'}.${vesselVolume[vessel[1]!]!()}` }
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
    has: tag => bound.has(tag),
    sample: (t_s, truth) => { for (const [tag, variableId] of bound) held.set(tag, { tag, variableId, value: truth.read(variableId), sampled_s: t_s }) },
    read: tag => {
      const indication = held.get(tag)
      if (indication === undefined) throw new Error(bound.has(tag) ? `${tag} is read before its first sample` : `unsupported: no measurement bound to ${tag}`)
      return indication
    },
    saveState: () => [...held.values()],
    loadState: saved => { held.clear(); for (const i of saved) held.set(i.tag, i) },
  }
}
