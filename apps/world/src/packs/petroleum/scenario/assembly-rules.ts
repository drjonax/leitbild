// Whole-field check of placed OP-01 platforms (field/assembly-rules.md). Pure: it returns every
// refusal and every rule it could not evaluate; callers apply owner waivers and decide to throw or record.
//
// No connection item type exists in S1 (connection items come after S1: field/connection-items.md and
// field/reference-configurations.md, "Connection items of RF-1"), so no port of a placed platform is
// connected. The rules whose breach needs a connection therefore hold for every S1 field: AR-01
// daisy_chain, slot_shared and split_hub; all of AR-02 (shore power is World core's); AR-06
// meg_supply_missing and AR-07 overpressure_unprotected (they apply to a connected prod-out); AR-11 V5.
// When connection items arrive, they become an input here, and expansion's per-platform fold must move.
import type { ScenarioInputs } from './inputs.ts'
import type { PlatformPackData } from './model.ts'
import type { Refusal } from './refusals.ts'

export type FieldPlatform = Omit<PlatformPackData, 'fieldCheck'>
export type NotEvaluated = PlatformPackData['fieldCheck']['notEvaluated'][number] & { readonly plantId: string }

export interface FieldCheck {
  readonly refusals: ReadonlyArray<Refusal>
  readonly notEvaluated: ReadonlyArray<NotEvaluated>
}

const portOf = (platform: FieldPlatform, portId: string) => {
  const port = platform.ports.find(candidate => candidate.portId === portId)
  if (port === undefined) throw new Error(`platform ${platform.definition.id} (${platform.template}) has no port ${portId}; the template port block must name it`)
  return port
}

/** S1 refuses only `topology_outlet_unconnected`: the other three codes need a connection (see header). */
// spec: field/assembly-rules.md#ar-01-topology
export const topologyRefusals = (platforms: ReadonlyArray<FieldPlatform>): Refusal[] =>
  platforms.filter(platform => platform.template === 'carl-gustaf').map(platform => {
    const plantId = platform.definition.id
    const port = portOf(platform, 'prod-out')
    return {
      code: 'topology_outlet_unconnected', rule: 'AR-01', itemId: plantId, field: ['ports', port.portId],
      reason: `wellhead ${plantId} production outlet ${port.portId} is not connected to a hub inlet`,
    }
  })

/**
 * Silvia reaches a control location through its own control room or its shore link, both inside the
 * template, so it always meets the rule (the shore-link port's `usedInS1: false` does not enter the
 * predicate). Carl-Gustaf meets it only through `fibre-in` connected to its hub; the radio is not credited.
 */
// spec: field/assembly-rules.md#ar-10-communications
export const communicationsRefusals = (platforms: ReadonlyArray<FieldPlatform>): Refusal[] =>
  platforms.filter(platform => platform.template === 'carl-gustaf').map(platform => {
    const plantId = platform.definition.id
    portOf(platform, 'fibre-in')
    return {
      code: 'no_control_path', rule: 'AR-10', itemId: plantId, field: ['ports', 'fibre-in'],
      reason: `platform ${plantId} has no communications path to a control location`,
    }
  })

type Applies = PlatformPackData['template'] | 'any'
const noLimit = 'No numeric limit, not passed'
const unevaluated: ReadonlyArray<{ applies: Applies; rule: string; code: string; reason: string }> = [
  { applies: 'silvia', rule: 'AR-03', code: 'parameter_out_of_range', reason: `${noLimit}: counted repetition waits for the open decision Topology-changing parameters` },
  { applies: 'silvia', rule: 'AR-04', code: 'inlet_slots_exceeded', reason: `${noLimit}: tieBackSlots_count is counted repetition with no admitted value` },
  { applies: 'silvia', rule: 'AR-05', code: 'capacity_exceeded', reason: `${noLimit}: op01-template-parameters#silviaCapacityClasses is absent` },
  { applies: 'silvia', rule: 'AR-06', code: 'meg_capacity_exceeded', reason: `${noLimit}: the MEG-recovery fields of the capacity classes are a later contract addition` },
  { applies: 'carl-gustaf', rule: 'AR-07', code: 'overpressure_rating_insufficient', reason: `${noLimit}: closed-in pressure and line ratings are later additions` },
  { applies: 'any', rule: 'AR-08', code: 'gas_release_exceeded', reason: `${noLimit}: gas-release capacity per platform is unselected` },
  { applies: 'silvia', rule: 'AR-09', code: 'power_export_exceeded', reason: `${noLimit}: no power key exists in S1` },
  { applies: 'any', rule: 'AR-12', code: 'tag_prefix_collision', reason: 'Prefix form open: the tag prefix waits for the open Identity question' },
  { applies: 'any', rule: 'AR-13', code: 'connection_shorter_than_distance', reason: 'No connection item type in S1; the routing factor and distance method are unselected' },
]

/** Rules with no evaluable predicate in S1, recorded per platform: not evaluated and not passed. */
// spec: field/assembly-rules.md#rules
export const notEvaluatedRules = (platforms: ReadonlyArray<FieldPlatform>, inputs: ScenarioInputs): NotEvaluated[] =>
  platforms.flatMap(platform => {
    const plantId = platform.definition.id
    const rows = unevaluated
      .filter(row => row.applies === 'any' || row.applies === platform.template)
      .map(({ rule, code, reason }) => ({ plantId, rule, code, reason }))
    return platform.template === 'silvia' ? [...rows, inflowDomain(plantId, inputs)] : rows
  })

/** AR-11 V4 needs the receipt's compositionDomain; with no receipt it cannot be evaluated (and the field is refused under property_receipt_missing unless waived). */
// spec: field/assembly-rules.md#ar-11-validity
export const inflowDomain = (plantId: string, inputs: ScenarioInputs): NotEvaluated => {
  if (inputs.propertyTableReceipt.state === 'present') {
    throw new Error(`unsupported: AR-11 V4 against property receipt ${inputs.propertyTableReceipt.receiptId} is not built in xbuild 2026-12-09-s1`)
  }
  return { plantId, rule: 'AR-11', code: 'inflow_outside_composition_domain', reason: 'V4 reads the property receipt\'s compositionDomain; op01-property-method#propertyTableReceipt is absent' }
}

/** Every refusal of every platform, collected before any caller throws; deterministic in platform order. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const checkField = (platforms: ReadonlyArray<FieldPlatform>, inputs: ScenarioInputs): FieldCheck => ({
  refusals: [...topologyRefusals(platforms), ...communicationsRefusals(platforms)],
  notEvaluated: notEvaluatedRules(platforms, inputs),
})
