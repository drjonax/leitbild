// Connection items and the S2 whole-field check (SE shapes, xbuild 2026-12-12-s2 `interfaces`; bodies assembly-s2).
// Interim pack items that reference two platforms (owner Q9 (a)); a port carries at most one item. Refusals keep the
// S1 form (refusals.ts). The warning row is not a refusal and is not counted; the no-limit rows refuse nothing and are
// never marked passed. The rules live in field-rules/, one file per rule group.
import { z } from 'zod'
import { idSchema } from '../../../core/model/ids.ts'
import { capacityRefusals, inletSlotRefusals, megSupplyRefusals, overpressureRefusals } from './field-rules/capacity.ts'
import type { FieldRuleInputs } from './field-rules/inputs.ts'
import { s2Register } from './field-rules/register.ts'
import { controlPathRefusals, geometryRefusals, identityRefusals, portRefusals, topologyRefusalsS2, type Field } from './field-rules/topology.ts'
import { compositionRefusals, connectionRefusals } from './field-rules/validity.ts'
import type { FluidEntry } from './inputs.ts'
import { petroleumPackId } from './model.ts'
import type { Refusal } from './refusals.ts'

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
  label: z.string().min(1).optional(),
  connectionKind: z.string().min(1),
  from: endpointSchema,
  to: endpointSchema,
  parameters: z.record(z.string(), parameterSchema).default({}),
}).strict()
export type ConnectionItem = z.infer<typeof connectionItemSchema>

/** The connection object's packData: the item with its block references resolved at expansion. */
export const connectionPackDataSchema = z.object({
  connection: z.object({
    itemId: z.string(), connectionKind: z.string(), from: endpointSchema, to: endpointSchema,
    parameters: z.record(z.string(), z.union([z.number().finite(), z.array(z.record(z.string(), z.unknown()))])),
  }).strict(),
}).strict()

/** The register's codes (field/assembly-rules.md, S2 refusal register). */
export type S2RefusalCode = (typeof s2Register)[number]['code']

/** The register's warning row: admitted with the warning (owner S2-40, S2-42); removed in S3. */
export interface FieldWarning {
  readonly code: 'connection_restart_unverified'
  readonly rule: 'AR-11'
  readonly itemId: string
  readonly field: ReadonlyArray<string>
  /** The message after the `<code>: ` prefix. */
  readonly reason: string
}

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
