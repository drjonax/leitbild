// Scenario interface of the petroleum pack (SE, xbuild 2026-12-09-s1, unit `interfaces`).
// The `platform` item and the pack configuration; bodies live in expand.ts and assembly-rules.ts.
import { z } from 'zod'
import { geoJsonPosition2DSchema } from '../../../core/model/geo.ts'
import { idSchema } from '../../../core/model/ids.ts'
import type { Fidelity } from '../kernel/inventory/f2-types.ts'
import type { PlatformProcess } from '../kernel/network/subsystem.ts'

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
  /** S2: counted parameters set on the instance over RF-1's (a range-end case's held parameters); AR-03 bounds them. */
  parameters: z.record(z.string(), z.number()).optional(),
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

/** World requires every Pack configuration to parse from `{}` (assembly, authoring defaults). S1 is the default stage;
 * a stage whose whole-field check is not built is refused at validation (scenario/index.ts). A scenario names the alarms its platforms carry by their op01-alarms ids; the kernel
 * reads each alarm's limit, priority and volume from the blocks and refuses an unknown id. */
export const petroleumConfigSchema = z.object({
  stage: z.enum(['S1', 'S2']).default('S1'),
  ownerWaivers: z.array(scopedWaiverSchema).default([]),
  alarmIds: z.array(z.string().min(1)).default([]),
  /** Model fidelity of the kernel (plan-RC-03): F0 holds pressures; F1 adds 20VA001's inventory, its level loops and alarms;
   * F2 (N and U per inventory, live pressure) is admitted by the codec and refused at field construction until case-RC-47. */
  fidelity: z.enum(['F0', 'F1', 'F2'] as const satisfies ReadonlyArray<Fidelity>).default('F0'),
  /** The connected field with its shutdown logic running (trips, buttons, resets); 20VA002's pressure is then held at its
   * set point as in RC-14. Absent, the field runs without it, as RC-47 does. */
  shutdownLogic: z.boolean().optional(),
  /** Silvia's separation as joined parts (kernel/network/silvia), 20VA002 in this version; needs `shutdownLogic`. Absent, only
   * 20VA002 is live and the train beyond stands at the hot reference, as the reference cases run. */
  separation: z.enum(['simple', 'detailed']).optional(),
  /** The simple blowdown (kernel/network/silvia/blowdown.ts): an open blowdown valve empties its section to the flare. Needs the
   * simple separation. Absent, the valve opens and the pressure behind it stays up. */
  blowdown: z.enum(['simple']).optional(),
}).strict().refine(c => c.separation === undefined || c.shutdownLogic === true, 'separation needs shutdownLogic').refine(c => c.blowdown === undefined || c.separation === 'simple', "blowdown needs separation 'simple'")
export type PetroleumConfig = z.infer<typeof petroleumConfigSchema>

/** The process kinds, exactly the kernel's `PlatformProcess` (the F2 kinds are the connected field's platforms; the
 * item expansion gives an instance `s1-train` or `none`, expand.ts). */
export const platformProcesses = ['s1-train', 'none', 'cg-wells-f2', 'silvia-hub-f2'] as const satisfies ReadonlyArray<PlatformProcess>
/** Compile-time: every kernel kind is listed (a kind added to `PlatformProcess` alone fails the type check). */
export const platformProcessesComplete: Exclude<PlatformProcess, typeof platformProcesses[number]> extends never ? true : never = true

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
  /** D-11 (LB-14): in S1 `producing` is the only start the codec admits; in S2 AR-03's list (the Run refuses any other start). */
  operatingPoint: z.object({ fieldLifePoint: z.string(), initialState: z.string().min(1) }).strict().optional(),
  /** S2: counted parameters, overpressure selector, tag prefix with its source (AR-03, AR-07, AR-12; a derived one says so, SE-02). */
  parameters: z.record(z.string(), z.number()).optional(),
  overpressureProtection: z.string().optional(),
  tagPrefix: z.object({ value: z.string(), source: z.string() }).strict().optional(),
  /** S1 the template's ports; S2 the instance's (NUM-01): `[n]` expanded to the hub's slots, `wi-in` only with injectors. */
  ports: z.array(portStateSchema),
  controlLocation: z.object({ inCommand: z.string().min(1), state: z.literal('in-command') }).strict(),
  /** What the instance carries (expand.ts, per template and stage); S1: Silvia the S1 train, Carl-Gustaf none (owner decision 1). */
  process: z.enum(platformProcesses),
  fieldCheck: fieldCheckSchema,
}).strict()
export type PlatformPackData = z.infer<typeof platformPackDataSchema>
