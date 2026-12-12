// Reference-output tolerances per gate key, read from a slice's reference-outputs block through blocks/
// (S1: op01-rc-reference-outputs against op01-s1-gates; S2: op01-rc-reference-outputs-s2 against op01-s2-gates).
import { z } from 'zod'
import type { BlockMeta } from '../blocks/reader.ts'

const tolerance = z.object({ value_si: z.number().finite().nonnegative(), unit: z.string(), kind: z.enum(['relative', 'absolute']) })
const item = z.object({ element: z.string().optional(), fieldLifePoint: z.string().optional(), tolerance: tolerance.optional() })
/** A case's reference groups; every measured key names the slice's gate fence (`<gateFence>#<key>`). */
const caseReferences = (gateFence: string) => z.object({
  receipt: z.string(),
  references: z.array(z.object({
    measuredKey: z.string().regex(new RegExp(`^${gateFence}#\\w+$`)),
    role: z.enum(['gated', 'context', 'logged']),
    tolerance: tolerance.optional(),
    items: z.array(item),
  })),
})

/** One gated reference item: where it sits and the tolerance it is compared with (undefined: none in the block). */
export interface ReferenceItem {
  readonly element?: string
  readonly fieldLifePoint?: string
  readonly tolerance?: number
}

/** The gated items of a gate key, or undefined when the case has no gated group for it. */
export type ReferenceLookup = (key: string) => ReadonlyArray<ReferenceItem> | undefined

/** The part of a generated reference-outputs reader the gate runner uses (`K`: the block's keys: rcNN, `proposed`, ...). */
export interface ReferenceBlock<K extends string = string> {
  readonly meta: Pick<BlockMeta<K>, 'keys'>
  readonly require: (key: K, need: string) => unknown
}

// spec: model/reference-cases.md#reference-outputs-6
/** Only `gated` groups count; an item's own tolerance wins over its group's. Context and logged groups never gate.
 * `gateFence` is the slice's gate fence (`op01-s1-gates`, `op01-s2-gates`); a group naming another fence is refused. */
export const referenceLookup = <K extends string>(block: ReferenceBlock<K>, caseId: string, gateFence: string): ReferenceLookup => {
  const stem = caseId.replace('-', '').toLowerCase()
  if (!(stem in block.meta.keys)) return () => undefined
  const parsed = caseReferences(gateFence).parse(block.require(stem as K, `the reference outputs of ${caseId}`))
  return key => {
    const groups = parsed.references.filter(g => g.role === 'gated' && g.measuredKey === `${gateFence}#${key}`)
    if (groups.length === 0) return undefined
    return groups.flatMap(g => g.items.map(i => {
      const tol = i.tolerance ?? g.tolerance
      return { ...(i.element === undefined ? {} : { element: i.element }), ...(i.fieldLifePoint === undefined ? {} : { fieldLifePoint: i.fieldLifePoint }), ...(tol === undefined ? {} : { tolerance: tol.value_si }) }
    }))
  }
}

// spec: model/reference-cases.md#reference-outputs-6
/** Case keys of the block still listed as proposed (reported; a stage exit fails on them). */
export const proposedReferences = <K extends string>(block: ReferenceBlock<K | 'proposed'>): string[] =>
  z.array(z.string()).parse(block.require('proposed', 'the proposed list of the reference outputs'))
