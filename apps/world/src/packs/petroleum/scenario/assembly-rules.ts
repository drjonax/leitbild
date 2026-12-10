// Whole-field check of placed OP-01 platforms (field/assembly-rules.md). Pure: it returns every
// refusal; callers apply owner waivers and decide to throw or record.
//
// No connection item type exists in S1 (connection items come after S1: field/connection-items.md and
// field/reference-configurations.md, "Connection items of RF-1"), so no port of a placed platform is
// connected. The rules whose breach needs a connection therefore hold for every S1 field: AR-01
// daisy_chain, slot_shared and split_hub; all of AR-02 (shore power is World core's); AR-06
// meg_supply_missing and AR-07 overpressure_unprotected (they apply to a connected prod-out); AR-11 V5.
// When connection items arrive, they become an input here, and expansion's per-platform fold must move.
import type { PlatformPackData } from './model.ts'
import type { Refusal } from './refusals.ts'

export type FieldPlatform = Omit<PlatformPackData, 'fieldCheck'>

export interface FieldCheck {
  readonly refusals: ReadonlyArray<Refusal>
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

/** Every refusal of every platform, collected before any caller throws; deterministic in platform order. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const checkField = (platforms: ReadonlyArray<FieldPlatform>): FieldCheck => ({
  refusals: [...topologyRefusals(platforms), ...communicationsRefusals(platforms)],
})
