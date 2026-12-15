// AR-01 topology, AR-02 port matching, AR-10 communications, AR-12 identity and AR-13 geometry on the whole S2 field
// (platforms and connection items). Pure: each returns every refusal it finds, in platform and item order.
import { geoPointFromLonLat } from '../../../../core/model/geo.ts'
import { routeDistanceMeters } from '../../../../core/model/route.ts'
import type { Refusal } from '../refusals.ts'
import type { FieldRuleInputs, KindSpec } from './inputs.ts'
import type { FieldPlatform } from '../assembly-rules.ts'

export type Parameter = number | ReadonlyArray<Readonly<Record<string, unknown>>>
export interface Endpoint { readonly plantId: string; readonly portId: string | readonly [string, string] }
/** A connection item with its block references resolved (expansion), as the whole-field check reads it. */
export interface FieldConnection { readonly itemId: string; readonly connectionKind: string; readonly from: Endpoint; readonly to: Endpoint; readonly parameters: Readonly<Record<string, Parameter>> }
export interface Field { readonly platforms: ReadonlyArray<FieldPlatform>; readonly connections: ReadonlyArray<FieldConnection> }

// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const refusal = (code: string, rule: string, itemId: string, field: ReadonlyArray<string>, reason: string): Refusal => ({ code, rule, itemId, field, reason })
// spec: field/connection-items.md#item-form
export const asList = (portId: Endpoint['portId']): ReadonlyArray<string> => typeof portId === 'string' ? [portId] : portId
const plantOf = (field: Field, plantId: string) => field.platforms.find(platform => platform.definition.id === plantId)
// spec: field/assembly-rules.md#ar-01-topology
export const wellheads = (field: Field) => field.platforms.filter(platform => platform.template === 'carl-gustaf')
// spec: field/assembly-rules.md#ar-01-topology
export const hubs = (field: Field) => field.platforms.filter(platform => platform.template === 'silvia')
// spec: field/assembly-rules.md#ar-03-instance-parameters-and-operating-point
export const parameterOf = (platform: FieldPlatform | undefined, name: string): number | undefined => platform?.parameters?.[name]

/** Instance ports from template ports (NUM-01, the one expansion; item expansion writes them into packData at S2):
 * `[n]` ports from 1 to the hub's tie-back slots; `wi-in` only with injectors (AR-02). */
// spec: templates/parameters-and-ports.md#ports-in-s2
export const instancePortsOf = <P extends { readonly portId: string }>(ports: ReadonlyArray<P>, parameters: Readonly<Record<string, number>>): P[] => ports.flatMap(port => {
  if (port.portId === 'wi-in' && (parameters.injectors_count ?? 0) < 1) return []
  if (!port.portId.endsWith('[n]')) return [port]
  return Array.from({ length: parameters.tieBackSlots_count ?? 0 }, (_, i) => ({ ...port, portId: `${port.portId.slice(0, -2)}${i + 1}]` }))
})
const instancePorts = (platform: FieldPlatform): ReadonlyMap<string, string> => new Map(platform.ports.map(({ portId, kind }) => [portId, kind]))

/** The production connections of each wellhead, and the hub each wellhead's first production connection feeds. */
// spec: field/assembly-rules.md#ar-01-topology
export const production = (field: Field) => {
  const byWell = new Map<string, FieldConnection[]>()
  for (const c of field.connections) if (c.connectionKind === 'multiphase-pipeline' || asList(c.from.portId).includes('prod-out')) byWell.set(c.from.plantId, [...byWell.get(c.from.plantId) ?? [], c])
  const hubOf = new Map([...byWell].map(([well, items]) => [well, items[0]!.to.plantId]))
  return { byWell, hubOf }
}

const kindOf = (inputs: FieldRuleInputs, kind: string): KindSpec | undefined => inputs.kinds.find(spec => spec.connectionKind === kind)

/** AR-02 per endpoint (the cable's two ports pair by position, AC then fibre); returns the items that matched. */
// spec: field/assembly-rules.md#ar-02-port-matching
// spec: field/connection-items.md#allowed-kind-pairs
export const portRefusals = (field: Field, inputs: FieldRuleInputs): { refusals: Refusal[]; matched: FieldConnection[] } => {
  const refusals: Refusal[] = []
  const matched: FieldConnection[] = []
  for (const c of field.connections) {
    const kind = kindOf(inputs, c.connectionKind)
    if (kind === undefined) {
      refusals.push(refusal('connection_kind_undefined', 'AR-02', c.itemId, ['connectionKind'], `connection ${c.itemId} is of kind ${c.connectionKind}, which has no item type yet`))
      continue
    }
    const before = refusals.length
    for (const side of ['from', 'to'] as const) {
      const end = c[side]
      const platform = plantOf(field, end.plantId)
      const ports = platform === undefined ? new Map<string, string>() : instancePorts(platform)
      const want = [kind.endpoints[side].portKind].flat()
      const other = [kind.endpoints[side === 'from' ? 'to' : 'from'].portKind].flat()
      const add = (code: string, reason: string) => refusals.push(refusal(code, 'AR-02', c.itemId, [side, 'portId'], reason))
      asList(end.portId).forEach((portId, n) => {
        const portKind = ports.get(portId)
        if (portKind === undefined) add('port_unknown', `connection ${c.itemId} references unknown port ${end.plantId}:${portId}`)
        else if (portKind === 'backup-radio') add('port_no_connection_item', `port ${end.plantId}:${portId} of kind backup-radio takes no connection item`)
        else if (portKind !== want[n] || platform!.template !== kind.endpoints[side].template) {
          if (portKind === other[n]) add('port_direction', `connection ${c.itemId} runs from ${portKind}; the ${side === 'from' ? 'From' : 'To'} port is ${want[n]}`)
          else add('port_kind_mismatch', `connection ${c.itemId} joins ${portKind} at ${side}; ${c.connectionKind} joins ${want.join(' and ')} there`)
        }
      })
      if (asList(end.portId).length !== want.length) add('port_kind_mismatch', `connection ${c.itemId} names ${asList(end.portId).length} ports at ${side}; ${c.connectionKind} joins ${want.length}`)
    }
    if (refusals.length === before) matched.push(c)
  }
  return { refusals, matched }
}

/** AR-01: one hub inlet per wellhead outlet, star only, one item per slot, the other items to the same hub. */
// spec: field/assembly-rules.md#ar-01-topology
export const topologyRefusalsS2 = (field: Field): Refusal[] => {
  const { byWell, hubOf } = production(field)
  const out: Refusal[] = []
  for (const well of wellheads(field)) {
    const id = well.definition.id
    if (!byWell.has(id)) out.push(refusal('topology_outlet_unconnected', 'AR-01', id, ['ports', 'prod-out'], `wellhead ${id} production outlet prod-out is not connected to a hub inlet`))
    for (const c of byWell.get(id) ?? []) if (plantOf(field, c.to.plantId)?.template === 'carl-gustaf') {
      out.push(refusal('topology_daisy_chain', 'AR-01', id, ['ports', 'prod-out'], `wellhead ${id} production outlet connects to wellhead ${c.to.plantId}; fields are star-shaped`))
    }
  }
  const slots = new Map<string, string[]>()
  for (const c of field.connections) for (const end of [c.from, c.to]) for (const portId of asList(end.portId)) {
    if (plantOf(field, end.plantId)?.template === 'silvia' && portId.startsWith('prod-in[')) slots.set(`${end.plantId} ${portId}`, [...slots.get(`${end.plantId} ${portId}`) ?? [], c.itemId])
  }
  for (const [slot, items] of slots) if (items.length > 1) {
    const [hub, portId] = slot.split(' ') as [string, string]
    out.push(refusal('topology_slot_shared', 'AR-01', hub, ['ports', portId], `hub ${hub} inlet ${portId} has more than one connection`))
  }
  for (const c of field.connections) {
    if (c.connectionKind === 'multiphase-pipeline') continue
    for (const end of [c.from, c.to]) {
      const hub = hubOf.get(end.plantId)
      const other = end === c.from ? c.to.plantId : c.from.plantId
      if (hub !== undefined && other !== hub) out.push(refusal('topology_split_hub', 'AR-01', end.plantId, ['ports'], `wellhead ${end.plantId} connection ${c.itemId} joins hub ${other}, not the hub its production outlet feeds`))
    }
  }
  return out
}

/** AR-10: a wellhead's `fibre-in` joined to the hub its production outlet feeds; the radio is not credited. */
// spec: field/assembly-rules.md#ar-10-communications
export const controlPathRefusals = (field: Field, matched: ReadonlyArray<FieldConnection>): Refusal[] => {
  const { hubOf } = production(field)
  return wellheads(field).map(well => well.definition.id).filter(id => !matched.some(c => asList(c.to.portId).includes('fibre-in') && c.to.plantId === id && c.from.plantId === hubOf.get(id)))
    .map(id => refusal('no_control_path', 'AR-10', id, ['ports', 'fibre-in'], `platform ${id} has no communications path to a control location`))
}

/** AR-12: no two instances share a tag prefix (the duplicate plantId is World core's). */
// spec: field/assembly-rules.md#ar-12-identity
export const identityRefusals = (field: Field): Refusal[] => field.platforms.flatMap((platform, index) => {
  const first = field.platforms.find(other => other.tagPrefix?.value === platform.tagPrefix?.value)!
  return field.platforms.indexOf(first) < index
    ? [refusal('tag_prefix_collision', 'AR-12', platform.definition.id, ['tagPrefix'], `instances ${first.definition.id} and ${platform.definition.id} share tag prefix ${platform.tagPrefix?.value} (${platform.tagPrefix?.source})`)]
    : []
})

/** Straight-line distance between the two platforms' map locations (World core's spatial interface), and the route:
 * the item's own length, else the distance times its routing factor or the default. Undefined when a platform is unknown. */
// spec: field/connection-items.md#routing-factor
export const routeOf = (field: Field, c: FieldConnection, inputs: FieldRuleInputs): { distance_m: number; routeLength_m: number } | undefined => {
  const [a, b] = [plantOf(field, c.from.plantId), plantOf(field, c.to.plantId)]
  if (a === undefined || b === undefined) return undefined
  const distance_m = routeDistanceMeters(geoPointFromLonLat(...a.definition.location), geoPointFromLonLat(...b.definition.location))
  const own = c.parameters.routeLength_m
  const factor = c.parameters.routingFactor_fraction
  return { distance_m, routeLength_m: typeof own === 'number' ? own : distance_m * (typeof factor === 'number' ? factor : inputs.routingFactorDefault_fraction) }
}

/** AR-13: a connection's length is never shorter than the distance between its two platforms. */
// spec: field/assembly-rules.md#ar-13-geometry
export const geometryRefusals = (field: Field, inputs: FieldRuleInputs): Refusal[] => field.connections.flatMap(c => {
  const route = routeOf(field, c, inputs)
  return route !== undefined && route.routeLength_m < route.distance_m
    ? [refusal('connection_shorter_than_distance', 'AR-13', c.itemId, ['parameters', 'routeLength_m'],
        `connection ${c.itemId} length ${route.routeLength_m} m is shorter than the ${route.distance_m} m between ${c.from.plantId} and ${c.to.plantId}`)]
    : []
})
