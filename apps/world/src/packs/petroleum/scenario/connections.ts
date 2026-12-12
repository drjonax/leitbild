// Connection items and the S2 whole-field check shapes (SE, xbuild 2026-12-12-s2, unit `interfaces`; bodies in
// assembly-s2). Interim pack items that reference two platforms (owner Q9 (a)); a port carries at most one item.
// Refusals keep the S1 form (refusals.ts): `code: 'custom'`, `params.code`, message `<code>: <reason>`, path
// `['packs', 'petroleum', 'items', <plantId or itemId>, <field>…]`. The warning row is not a refusal and is not
// counted; the no-limit rows refuse nothing and are never marked passed.
import { z } from 'zod'
import { idSchema } from '../../../core/model/ids.ts'
import { unsupported } from '../kernel/unsupported.ts'
import { fieldCheckSchema, petroleumPackId, type PetroleumConfig } from './model.ts'
import type { FieldPlatform } from './assembly-rules.ts'
import type { Refusal } from './refusals.ts'

export const connectionKinds = ['multiphase-pipeline', 'water-injection-line', 'chemical-umbilical', 'power-and-fibre-cable'] as const
export type ConnectionKind = (typeof connectionKinds)[number]

/** One end: a plantId and the instance port with its index (`prod-in[1]`); the power-and-fibre cable names two
 * ports per end, AC then fibre (`#powerAndFibreForm` one-item). */
const endpointSchema = z.object({
  plantId: idSchema,
  portId: z.union([z.string().min(1), z.tuple([z.string().min(1), z.string().min(1)])]),
}).strict()

/** An authored parameter: a number in its unit-suffixed field, a `<fence>#<key>` reference (RF-1's items), or the
 * structured `risers`. Derived fields (distance, line design pressure, end depths) are never authored. */
const parameterSchema = z.union([z.number().finite(), z.string().regex(/^op01-[a-z0-9-]+#[A-Za-z0-9_.[\]=:-]+$/), z.array(z.record(z.string(), z.unknown()))])

export const connectionItemSchema = z.object({
  pack: z.literal(petroleumPackId),
  type: z.literal('connection'),
  /** The item's `itemId`, unique in the scenario. */
  id: idSchema,
  connectionKind: z.enum(connectionKinds),
  from: endpointSchema,
  to: endpointSchema,
  parameters: z.record(z.string(), parameterSchema),
}).strict()
export type ConnectionItem = z.infer<typeof connectionItemSchema>

/** The register's codes (field/assembly-rules.md, S2 refusal register). */
export type S2RefusalCode =
  | 'topology_outlet_unconnected' | 'topology_daisy_chain' | 'topology_slot_shared' | 'topology_split_hub'
  | 'port_unknown' | 'port_kind_mismatch' | 'port_direction' | 'port_no_connection_item' | 'connection_kind_undefined'
  | 'operating_point_unknown' | 'parameter_out_of_range' | 'inlet_slots_exceeded' | 'capacity_exceeded'
  | 'meg_supply_missing' | 'meg_capacity_exceeded' | 'overpressure_unprotected' | 'overpressure_rating_insufficient'
  | 'gas_release_exceeded' | 'power_export_exceeded' | 'no_control_path'
  | 'fluid_missing' | 'fluid_not_in_catalogue' | 'property_receipt_missing' | 'fluid_not_covered' | 'property_receipt_stale'
  | 'inflow_outside_composition_domain' | 'connection_parameter_unverified' | 'connection_stream_unverified'
  | 'tag_prefix_collision' | 'connection_shorter_than_distance'

/** A refusal of the S2 register; `itemId` is the platform's plantId or the connection's itemId. */
export interface S2Refusal extends Refusal { readonly code: S2RefusalCode; readonly rule: `AR-${string}` }

/** The register's warning row: admitted with the warning (owner S2-40, S2-42); removed in S3. */
export interface FieldWarning {
  readonly code: 'connection_restart_unverified'
  readonly rule: 'AR-11'
  readonly itemId: string
  readonly field: ReadonlyArray<string>
  /** The message after the `<code>: ` prefix. */
  readonly reason: string
}

/** A register row with no numeric limit in S2: evaluated as "not evaluated", refuses nothing, never marked passed. */
export interface NotEvaluatedRow {
  readonly code: 'meg_capacity_exceeded' | 'overpressure_rating_insufficient' | 'gas_release_exceeded' | 'power_export_exceeded'
  readonly rule: 'AR-06' | 'AR-07' | 'AR-08' | 'AR-09'
  readonly scope?: string | undefined
  readonly reason: string
}

export interface ConnectedFieldCheck {
  readonly refusals: ReadonlyArray<S2Refusal>
  readonly warnings: ReadonlyArray<FieldWarning>
  readonly notEvaluated: ReadonlyArray<NotEvaluatedRow>
}

/** The platforms' `fieldCheck` in S2: waived refusals as in S1, plus the warnings and the not-evaluated rows. */
export const fieldCheckS2Schema = fieldCheckSchema.extend({
  warnings: z.array(z.object({ code: z.literal('connection_restart_unverified'), rule: z.literal('AR-11'), itemId: z.string(), message: z.string() }).strict()),
  notEvaluated: z.array(z.object({ code: z.string(), rule: z.string(), scope: z.string().optional(), reason: z.string() }).strict()),
}).strict()

/** Every rule of the S2 register on the whole field (platforms and connection items); pure, collects every issue. */
// spec: field/assembly-rules.md#s2-refusal-register
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
// spec: field/connection-items.md#item-form
export const checkConnectedField = (platforms: ReadonlyArray<FieldPlatform>, connections: ReadonlyArray<ConnectionItem>, config: PetroleumConfig): ConnectedFieldCheck =>
  unsupported('assembly-s2', `checkConnectedField(${platforms.length} platforms, ${connections.length} connections, stage ${config.stage})`)
