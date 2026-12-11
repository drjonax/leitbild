// Reference-output tolerances per gate key, read from the op01-rc-reference-outputs block through blocks/.
import { z } from 'zod'
import type { BlockMeta } from '../blocks/reader.ts'

const tolerance = z.object({ value_si: z.number().finite().nonnegative(), unit: z.string(), kind: z.enum(['relative', 'absolute']) })
const item = z.object({ element: z.string().optional(), fieldLifePoint: z.string().optional(), tolerance: tolerance.optional() })
const group = z.object({
  measuredKey: z.string().regex(/^op01-s1-gates#\w+$/),
  role: z.enum(['gated', 'context', 'logged']),
  tolerance: tolerance.optional(),
  items: z.array(item),
})
const caseReferences = z.object({ receipt: z.string(), references: z.array(group) })

/** One gated reference item: where it sits and the tolerance it is compared with (undefined: none in the block). */
export interface ReferenceItem {
  readonly element?: string
  readonly fieldLifePoint?: string
  readonly tolerance?: number
}

/** The gated items of a gate key, or undefined when the case has no gated group for it. */
export type ReferenceLookup = (key: string) => ReadonlyArray<ReferenceItem> | undefined

type ReferenceKey = 'rc01' | 'rc02' | 'rc03' | 'rc04' | 'rc05' | 'rc06' | 'receipts' | 'sources' | 'proposed'

/** The part of the generated op01-rc-reference-outputs reader the gate runner uses. */
export interface ReferenceBlock {
  readonly meta: Pick<BlockMeta<ReferenceKey>, 'keys'>
  readonly require: (key: ReferenceKey, need: string) => unknown
}

// spec: model/reference-cases.md#reference-outputs-6
/** Only `gated` groups count; an item's own tolerance wins over its group's. Context and logged groups never gate. */
export const referenceLookup = (block: ReferenceBlock, caseId: string): ReferenceLookup => {
  const stem = caseId.replace('-', '').toLowerCase()
  if (!(stem in block.meta.keys)) return () => undefined
  const parsed = caseReferences.parse(block.require(stem as ReferenceKey, `the reference outputs of ${caseId}`))
  return key => {
    const groups = parsed.references.filter(g => g.role === 'gated' && g.measuredKey === `op01-s1-gates#${key}`)
    if (groups.length === 0) return undefined
    return groups.flatMap(g => g.items.map(i => {
      const tol = i.tolerance ?? g.tolerance
      return { ...(i.element === undefined ? {} : { element: i.element }), ...(i.fieldLifePoint === undefined ? {} : { fieldLifePoint: i.fieldLifePoint }), ...(tol === undefined ? {} : { tolerance: tol.value_si }) }
    }))
  }
}

// spec: model/reference-cases.md#reference-outputs-6
/** Case keys of the block still listed as proposed (reported; a stage exit fails on them). */
export const proposedReferences = (block: ReferenceBlock): string[] =>
  z.array(z.string()).parse(block.require('proposed', 'the proposed list of the reference outputs'))
