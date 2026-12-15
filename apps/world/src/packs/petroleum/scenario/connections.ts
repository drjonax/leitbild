// Connection items and the S2 whole-field check (SE shapes, xbuild 2026-12-12-s2 `interfaces`; bodies assembly-s2).
// Interim pack items that reference two platforms (owner Q9 (a)); a port carries at most one item. Refusals keep the
// S1 form (refusals.ts). The warning row is not a refusal and is not counted; the no-limit rows refuse nothing and are
// never marked passed. The rules live in field-rules/, one file per rule group.
import { z } from 'zod'
import { idSchema } from '../../../core/model/ids.ts'
import { capacityRefusals, inletSlotRefusals, megSupplyRefusals, overpressureRefusals } from './field-rules/capacity.ts'
import type { ConnectionInstance } from '../kernel/case/field.ts'
import type { FieldPlatform } from './assembly-rules.ts'
import type { FieldRuleInputs } from './field-rules/inputs.ts'
import { s2Register } from './field-rules/register.ts'
import { controlPathRefusals, geometryRefusals, identityRefusals, portRefusals, topologyRefusalsS2, type Field, type FieldConnection } from './field-rules/topology.ts'
import { compositionRefusals, connectionRefusals } from './field-rules/validity.ts'
import type { FluidEntry } from './inputs.ts'
import { petroleumPackId, platformPackDataSchema, type PlatformPackData } from './model.ts'
import type { Refusal } from './refusals.ts'

/** The whole-field check's types, from the boundary (SE-04): a consumer never imports field-rules/. */
export type { Field, FieldConnection, FieldPlatform, FieldRuleInputs }
/** The kernel's connection kinds; a kind the block defines narrows to it after AR-02 (SE-03). */
export type ConnectionKind = ConnectionInstance['connectionKind']
// spec: field/connection-items.md#item-form
export const isConnectionKind = (kinds: FieldRuleInputs['kinds'], kind: string): kind is ConnectionKind => kinds.some(spec => spec.connectionKind === kind)

/** An authored parameter: a number in its unit-suffixed field, a `<fence>#<key>` reference (RF-1's items), or the
 * structured `risers`. Derived fields (distance, line design pressure, end depths) are never authored. */
const parameterSchema = z.union([z.number().finite(), z.string().regex(/^op01-[a-z0-9-]+#[A-Za-z0-9_.[\]=:-]+$/), z.array(z.record(z.string(), z.unknown()))])

/** One end: a plantId and the instance port with its index (`prod-in[1]`); the power-and-fibre cable names two
 * ports per end, AC then fibre (`#powerAndFibreForm` one-item). */
const endpointSchema = z.object({
  plantId: idSchema,
  portId: z.union([z.string().min(1), z.tuple([z.string().min(1), z.string().min(1)])]),
}).strict()

/** The kind is any string: a kind with no item type is AR-02's `connection_kind_undefined` (whole field), not a schema issue. */
export const connectionItemSchema = z.object({
  pack: z.literal(petroleumPackId),
  type: z.literal('connection'),
  /** The item's `itemId`, unique in the scenario. */
  id: idSchema,
  /** World core requires a label on every scenario item (core/scenarios/definition.ts) and its authoring probe sets one. */
  label: z.string().min(1).optional(),
  connectionKind: z.string().min(1),
  from: endpointSchema,
  to: endpointSchema,
  parameters: z.record(z.string(), parameterSchema).default({}),
}).strict()
export type ConnectionItem = z.infer<typeof connectionItemSchema>

const valueSchema = z.union([z.number().finite(), z.array(z.record(z.string(), z.unknown()))])
/** The register's warning row: admitted with the warning (S2-40, S2-42), removed in S3; `reason` follows `<code>: `. */
const fieldWarningSchema = z.object({ code: z.literal('connection_restart_unverified'), rule: z.literal('AR-11'), itemId: z.string(), field: z.array(z.string()), reason: z.string() }).strict()
export type FieldWarning = z.infer<typeof fieldWarningSchema>

/** The connection object's packData: the item, each block reference kept with the value read through it (NUM-02), and
 * the item's compile log (SE-01): its warnings, which the runtime journals at a fresh Run as it journals waivers. */
export const connectionPackDataSchema = z.object({
  connection: z.object({
    itemId: z.string(), connectionKind: z.string(), from: endpointSchema, to: endpointSchema,
    parameters: z.record(z.string(), z.union([valueSchema, z.object({ ref: z.string(), value: valueSchema }).strict()])),
  }).strict(),
  fieldCheck: z.object({ warnings: z.array(fieldWarningSchema) }).strict(),
}).strict()
export type ConnectionPackData = z.infer<typeof connectionPackDataSchema>

/** The one discriminator of a petroleum object's packData (LB-01): the scenario check and the runtime both read it. */
// spec: field/connection-items.md#item-form
export const petroleumObjectData = (packData: unknown): { readonly kind: 'platform'; readonly data: PlatformPackData } | { readonly kind: 'connection'; readonly data: ConnectionPackData } =>
  typeof packData === 'object' && packData !== null && 'connection' in packData
    ? { kind: 'connection', data: connectionPackDataSchema.parse(packData) } : { kind: 'platform', data: platformPackDataSchema.parse(packData) }

/** The item as the field rules read it: each parameter's value (a reference read through its `ref`). */
// spec: field/connection-items.md#item-form
export const fieldConnectionOf = ({ connection }: Pick<ConnectionPackData, 'connection'>): FieldConnection => ({
  ...connection, parameters: Object.fromEntries(Object.entries(connection.parameters).map(([name, p]) => [name, typeof p === 'object' && 'ref' in p ? p.value : p])),
})

/** The register's codes (field/assembly-rules.md, S2 refusal register); a register refusal names its rule (SE-03). */
export type S2RefusalCode = (typeof s2Register)[number]['code']
export type S2Refusal = Refusal & { readonly code: S2RefusalCode; readonly rule: `AR-${string}` }

/** A row or leg not evaluated on this field: a register row with no numeric limit, or a stated leg whose value no block
 * holds at this point. It refuses nothing and is never marked passed. */
export interface NotEvaluatedRow {
  readonly code: S2RefusalCode
  readonly rule: string
  readonly scope?: string | undefined
  readonly reason: string
}

export interface ConnectedFieldCheck {
  readonly refusals: ReadonlyArray<Refusal>
  readonly warnings: ReadonlyArray<FieldWarning>
  readonly notEvaluated: ReadonlyArray<NotEvaluatedRow>
}

/** Every rule of the S2 register on the whole field (platforms and connection items); pure, collects every issue. */
// spec: field/assembly-rules.md#s2-refusal-register
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
// spec: field/connection-items.md#item-form
export const checkConnectedField = (field: Field, inputs: FieldRuleInputs, fluids: ReadonlyArray<FluidEntry>): ConnectedFieldCheck => {
  const { refusals: ports, matched } = portRefusals(field, inputs)
  const capacity = capacityRefusals(field, inputs)
  const composition = compositionRefusals(field, inputs, fluids)
  const connections = connectionRefusals(field, matched, inputs)
  return {
    refusals: [
      ...topologyRefusalsS2(field), ...ports, ...inletSlotRefusals(field), ...capacity.refusals, ...megSupplyRefusals(field, matched),
      ...overpressureRefusals(field, inputs), ...controlPathRefusals(field, matched), ...composition.refusals, ...connections.refusals,
      ...identityRefusals(field), ...geometryRefusals(field, inputs),
    ],
    warnings: connections.warnings,
    notEvaluated: [
      ...s2Register.filter(row => row.limitStated === false).map(({ code, rule, scope, neededBy }) => ({ code, rule, scope, reason: `no numeric limit in S2; needed by ${neededBy}` })),
      ...capacity.notEvaluated, ...composition.notEvaluated,
    ],
  }
}

/** One item's warnings on the item and its two platforms (the joint-region row reads nothing else): the item's compile log. */
// spec: field/assembly-rules.md#ar-11-validity
export const connectionWarnings = (connection: FieldConnection, platforms: ReadonlyArray<FieldPlatform>, inputs: FieldRuleInputs): FieldWarning[] => {
  const field = { platforms: platforms.filter(p => [connection.from.plantId, connection.to.plantId].includes(p.definition.id)), connections: [connection] }
  return connectionRefusals(field, portRefusals(field, inputs).matched, inputs).warnings
}
