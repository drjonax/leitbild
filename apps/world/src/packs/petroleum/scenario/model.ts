// Scenario interface of the petroleum pack (SE, xbuild 2026-12-09-s1, unit `interfaces`).
// The `platform` item and the pack configuration; bodies live in expand.ts and assembly-rules.ts.
import { z } from 'zod'
import { geoJsonPosition2DSchema } from '../../../core/model/geo.ts'
import { idSchema } from '../../../core/model/ids.ts'

export const petroleumPackId = 'petroleum'

/** One placed OP-01 platform instance. Its template, fluid and operating point come from
 * op01-reference-configurations#rf1Instances[plantId=<id>]; the item adds only what the block leaves to the scenario. */
export const platformItemSchema = z.object({
  pack: z.literal(petroleumPackId),
  type: z.literal('platform'),
  id: idSchema,
  label: z.string().min(1),
  /** Point placement, [longitude, latitude]. Not a block key (reference-configurations: label and location not in S1). */
  location: geoJsonPosition2DSchema,
  /** The reference configuration this instance is read from. */
  configuration: z.literal('RF-1'),
}).strict()
export type PlatformItem = z.infer<typeof platformItemSchema>

/** A named owner waiver of one refusal code for this scenario (owner Q2, xbuild 2026-12-09-s1). */
export const refusalWaiverSchema = z.object({
  code: z.string().min(1),
  rule: z.string().regex(/^AR-\d\d$/),
  /** Instance scope (D-19): the waiver applies only to this platform's refusals; absent, to every platform's. */
  plantId: idSchema.optional(),
  decision: z.string().min(1),
}).strict()

/** D-19 extends AR-11 waivers narrowly (SE-32): an AR-11 waiver names the one platform it waives for. */
const scopedWaiverSchema = refusalWaiverSchema.superRefine((waiver, context) => {
  if (waiver.rule === 'AR-11' && waiver.plantId === undefined) {
    context.addIssue({ code: 'custom', message: `waiver_unscoped: an AR-11 waiver of ${waiver.code} must name the platform it waives for (plantId, D-19)`, params: { code: 'waiver_unscoped' } })
  }
})

/** World requires every Pack configuration to parse from `{}` (assembly, authoring defaults). S1 is the only stage the
 * codec admits, so it is the default. A scenario names the alarms its platforms carry by their op01-alarms ids; the kernel
 * reads each alarm's limit, priority and volume from the blocks and refuses an unknown id. */
export const petroleumConfigSchema = z.object({
  stage: z.literal('S1').default('S1'),
  ownerWaivers: z.array(scopedWaiverSchema).default([]),
  alarmIds: z.array(z.string().min(1)).default([]),
  /** Model fidelity of the kernel (plan-RC-03): F0 holds pressures; F1 adds 20VA001's inventory, its level loops and alarms. */
  fidelity: z.enum(['F0', 'F1']).default('F0'),
}).strict()
export type PetroleumConfig = z.infer<typeof petroleumConfigSchema>

export const portStateSchema = z.object({
  portId: z.string().min(1),
  kind: z.string().min(1),
  usedInS1: z.boolean(),
  /** Set only for the Silvia own-entry port of owner decision 1 (W-05): fed by the S1 boundary stream at its
   * hot-reference rate (the stream's mass flow at the point), the only rate source S1 builds. */
  feed: z.object({ streamId: z.string().min(1), fieldLifePoint: z.string().min(1), rate: z.literal('hot-reference') }).strict().optional(),
}).strict()

export const fieldCheckSchema = z.object({
  /** Refusals a rule raised that an owner waiver names: evaluated, not silent. `plantId` is the platform the refusal
   * was raised for; `scope` says whether the waiver named it (`instance`) or every platform (`field`) (LB-21). */
  waived: z.array(z.object({
    code: z.string(), rule: z.string(), plantId: z.string(), scope: z.enum(['instance', 'field']), message: z.string(), decision: z.string(),
  }).strict()),
}).strict()

export const platformPackDataSchema = z.object({
  definition: platformItemSchema,
  template: z.enum(['silvia', 'carl-gustaf']),
  fluidId: z.string().min(1),
  /** D-11 (LB-14): `producing` is the only start the codec admits until the post-trip start is built (unit 5). */
  operatingPoint: z.object({ fieldLifePoint: z.string(), initialState: z.literal('producing') }).strict().optional(),
  ports: z.array(portStateSchema),
  controlLocation: z.object({ inCommand: z.string().min(1), state: z.literal('in-command') }).strict(),
  /** Only Silvia carries process in S1 (owner decision 1); Carl-Gustaf has none until S2. */
  process: z.enum(['s1-train', 'none']),
  fieldCheck: fieldCheckSchema,
}).strict()
export type PlatformPackData = z.infer<typeof platformPackDataSchema>
