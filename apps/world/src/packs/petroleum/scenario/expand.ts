// Item expansion of the `platform` item: one RF-1 instance from op01-reference-configurations,
// with its template ports, its control-location state and the item-expansion rules (AR-03, AR-11 V0 to V3).
import { createHash } from 'node:crypto'
import { geoPointFromLonLat, type OperationalObject, type PackId } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { one } from '../blocks/reader.ts'
import { checkField, type FieldPlatform } from './assembly-rules.ts'
import { connectionPackDataSchema, connectionWarnings, fieldConnectionOf, type ConnectionItem } from './connections.ts'
import { instancePortsOf } from './field-rules/topology.ts'
import type { Rf1Instance, ScenarioInputs } from './inputs.ts'
import { petroleumPackId, platformPackDataSchema, type PetroleumConfig, type PlatformItem, type PlatformPackData } from './model.ts'
import { valueDifferences } from './used-values.ts'
import { applyWaivers, refusalError, type Refusal } from './refusals.ts'

type Template = PlatformPackData['template']
type Port = PlatformPackData['ports'][number]

/** Owner decision 1: only Silvia carries process in S1; Carl-Gustaf is placed with none until S2. */
const processOf: Readonly<Record<Template, PlatformPackData['process']>> = { silvia: 's1-train', 'carl-gustaf': 'none' }
/** The run's names for Silvia's own-entry inlet (owner decision 1; the page says "Ports in S1: none", wiki issue W-05). */
const ownEntry = { portId: 'own-entry', kind: 'boundary-stream-inlet', streamId: 'wells-inlet' } as const

const refusal = (code: string, rule: string | undefined, itemId: string, field: ReadonlyArray<string>, reason: string): Refusal =>
  ({ code, rule, itemId, field, reason })

/** RF-1's element for the item; `instance_unknown` is the run's code (engineering judgement), not a register code. */
// spec: field/reference-configurations.md#rf-1
export const rf1Element = (item: PlatformItem, inputs: ScenarioInputs): Rf1Instance => {
  const found = inputs.rf1Instances.filter(element => element.plantId === item.id)
  if (found.length !== 1) {
    throw refusalError([refusal('instance_unknown', undefined, item.id, ['id'],
      `platform ${item.id} names ${found.length} elements of op01-reference-configurations#rf1Instances; exactly one is required`)])
  }
  return found[0]!
}

// spec: field/assembly-rules.md#ar-03-instance-parameters-and-operating-point
export const operatingPointRefusals = (element: Rf1Instance, template: Template, inputs: ScenarioInputs): Refusal[] => {
  const { fieldLifePoints, initialStates } = inputs.operatingPoints
  const point = element.operatingPoint
  const unknown = (field: string, value: string, list: ReadonlyArray<string>) =>
    refusal('operating_point_unknown', 'AR-03', element.plantId, ['operatingPoint', field], `${element.plantId} operating point ${value} is not one of ${list.join(', ')}`)
  if (point === undefined) return template === 'silvia' ? [unknown('fieldLifePoint', 'absent', fieldLifePoints)] : []
  return [
    ...(fieldLifePoints.includes(point.fieldLifePoint) ? [] : [unknown('fieldLifePoint', point.fieldLifePoint, fieldLifePoints)]),
    ...(initialStates.includes(point.initialState) ? [] : [unknown('initialState', point.initialState, initialStates)]),
  ]
}

/** The page's canonical JSON (Leitbild's harness form, apps/world/scripts/ld01-x1.ts `canonical`): keys sorted, no whitespace. */
// spec: field/assembly-rules.md#ar-11-validity
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** V3: each carried fluid block hashes to the receipt's `consumedBlocks` entry for it; a block with no entry, or several, is stale. */
// spec: field/assembly-rules.md#ar-11-validity
export const staleBlocks = (consumed: ReadonlyArray<{ readonly fence: string; readonly sha256: string }>, inputs: ScenarioInputs): string[] =>
  inputs.fluidBlocks.filter(({ fence, block }) => {
    const recorded = consumed.filter(entry => entry.fence === fence)
    return recorded.length !== 1 || recorded[0]!.sha256 !== createHash('sha256').update(canonicalJson(block)).digest('hex')
  }).map(({ fence }) => fence)

/** V3: what makes the receipt stale for the carried blocks. A receipt with `usedValues` is compared value by value
 * (used-values.ts), whatever the block hashes say; one without the list by the hashes. */
// spec: field/assembly-rules.md#ar-11-validity
export const staleReasons = (receipt: Extract<ScenarioInputs['propertyTableReceipt'], { state: 'present' }>, inputs: ScenarioInputs): string[] =>
  receipt.usedValues === undefined ? staleBlocks(receipt.consumedBlocks, inputs).map(fence => `${fence} has another hash`)
    : inputs.fluidBlocks.flatMap(({ fence, block }) => valueDifferences(fence, block, receipt.usedValues!, receipt.notUsed ?? []))

/**
 * V0 to V3 and the receipt's presence. V4 (inflow composition, whole field) and V5 (connection ranges) are not
 * evaluated in this run (owner scope: S2 and connection items); fieldCheck has no record of unevaluated rules.
 */
// spec: field/assembly-rules.md#ar-11-validity
export const validityRefusals = (element: Rf1Instance, inputs: ScenarioInputs): Refusal[] => {
  const receipt = inputs.propertyTableReceipt
  const fluid = element.fluidId ?? 'none'
  const reason = `fluid ${fluid} is not covered by property receipt ${receipt.state === 'present' ? receipt.receiptId : 'none'}`
  const at = (code: string) => refusal(code, 'AR-11', element.plantId, ['fluidId'], reason)
  const entry = inputs.fluids.find(candidate => candidate.id === element.fluidId)
  if (receipt.state === 'absent') {
    if (element.fluidId === undefined) return [at('fluid_missing'), at('property_receipt_missing')]
    if (entry === undefined) return [at('fluid_not_in_catalogue'), at('property_receipt_missing')]
    return [at('property_receipt_missing')]
  }
  const changes = staleReasons(receipt, inputs)
  const stale = changes.length === 0 ? [] : [receipt.usedValues === undefined ? at('property_receipt_stale')
    : refusal('property_receipt_stale', 'AR-11', element.plantId, ['fluidId'], `${reason}: ${changes.join('; ')}`)]
  if (element.fluidId === undefined) return [at('fluid_missing'), ...stale]
  if (entry === undefined) return [at('fluid_not_in_catalogue'), ...stale]
  const ids = [entry.id, entry.waterId, entry.condensedWaterId].filter((id): id is string => id !== undefined)
  const covered = ids.every(id => receipt.coveredEntries.includes(id))
  return [...(covered ? [] : [at('fluid_not_covered')]), ...stale]
}

/** Exactly one location holds command of each platform; at placement it is the template's default. */
// spec: interfaces/control-location-state.md#states
export const controlLocationOf = (template: Template, inputs: ScenarioInputs): PlatformPackData['controlLocation'] => {
  const holder = one(inputs.controlLocations, location => location.defaultInCommandOf.includes(template), `default location in command of ${template} in op01-control-location-states#locations`)
  return { inCommand: holder.locationId, state: 'in-command' }
}

/** Template ports with `usedInS1` as the block holds it; Silvia adds the own-entry inlet of owner decision 1 (W-05). */
// spec: templates/parameters-and-ports.md#ports
export const portsOf = (template: Template, inputs: ScenarioInputs): Port[] => {
  const ports: Port[] = inputs.templatePorts[template].map(({ portId, kind, usedInS1 }) => ({ portId, kind, usedInS1 }))
  if (template !== 'silvia') return ports
  return [...ports, { portId: ownEntry.portId, kind: ownEntry.kind, usedInS1: true, feed: { streamId: ownEntry.streamId, fieldLifePoint: inputs.s1FieldLifePoint, rate: 'hot-reference' } }]
}

/** S2: op01-rf1-s2's point, parameters and tag prefix over the S1 element, and the item's own parameters over both. */
// spec: field/reference-configurations.md#rf-1
export const s2Element = (item: PlatformItem, element: Rf1Instance, template: Template, inputs: ScenarioInputs): Rf1Instance & { readonly parameters: Readonly<Record<string, number>>; readonly tagPrefix?: PlatformPackData['tagPrefix'] } => {
  const s2 = inputs.s2.rf1.instances.find(instance => instance.plantId === element.plantId)
  const point = s2?.operatingPoint ?? element.operatingPoint
  return {
    ...element, ...(point === undefined ? {} : { operatingPoint: point }),
    parameters: { ...element.parameters, ...s2?.parameters, ...item.parameters },
    tagPrefix: s2?.tagPrefix === undefined ? inputs.s2.templatePrefix(template) : { value: s2.tagPrefix, source: `op01-rf1-s2 instance ${element.plantId} tagPrefix` },
  }
}

/** AR-03 in S2: each counted parameter an integer inside its range, bounds included; FL-S1's carrier has an own producer. */
// spec: field/assembly-rules.md#ar-03-instance-parameters-and-operating-point
// spec: field/assembly-rules.md#s2-limits-per-rule
export const countedRangeRefusals = (element: ReturnType<typeof s2Element>, template: Template, inputs: ScenarioInputs): Refusal[] => {
  const at = (name: string, reason: string) => refusal('parameter_out_of_range', 'AR-03', element.plantId, ['parameters', name], `${element.plantId} ${reason}`)
  const own = element.parameters.ownProducers_count
  return [
    ...inputs.s2.countRanges.filter(({ template: t, name, range: [lo, hi] }) => {
      const value = element.parameters[name]
      return t === template && value !== undefined && !(Number.isInteger(value) && lo <= value && value <= hi)
    }).map(({ name, range }) => at(name, `${name} ${element.parameters[name]} is outside [${range.join(', ')}]`)),
    ...(template === 'silvia' && element.fluidId === inputs.s2.boundaryStreamFluidId && own !== undefined && own < 1 ? [at('ownProducers_count', `carries ${element.fluidId} with no own producer`)] : []),
  ]
}

/** The platform's pack data: unwaived item-expansion refusals throw; waived ones and (S1) the field check are recorded. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const platformPackData = (item: PlatformItem, inputs: ScenarioInputs, config: PetroleumConfig): PlatformPackData => {
  const s1Element = rf1Element(item, inputs)
  const template = platformPackDataSchema.shape.template.parse(s1Element.template)
  const s2 = config.stage === 'S2' ? s2Element(item, s1Element, template, inputs) : undefined
  const element = s2 ?? s1Element
  const receiptOf = s2 === undefined ? inputs : { ...inputs, propertyTableReceipt: inputs.s2.receipt }
  const expansion = applyWaivers([
    ...operatingPointRefusals(element, template, inputs), ...(s2 === undefined ? [] : countedRangeRefusals(s2, template, inputs)), ...validityRefusals(element, receiptOf),
  ], config)
  if (expansion.refused.length > 0) throw refusalError(expansion.refused)
  if (element.fluidId === undefined) throw refusalError(validityRefusals(element, receiptOf).filter(found => found.code === 'fluid_missing'))
  const point = element.operatingPoint
  if (s2 === undefined && point !== undefined && point.initialState !== 'producing') {
    // D-11 (LB-14): a run code, not waivable; the post-trip start is built in unit 5.
    throw refusalError([refusal('initial_state_unsupported', undefined, item.id, ['operatingPoint', 'initialState'],
      `initial state ${point.initialState} is not built in xbuild 2026-12-09-s1; only producing is admitted`)])
  }
  const base = {
    definition: item,
    template,
    fluidId: element.fluidId,
    ...(point === undefined ? {} : { operatingPoint: { fieldLifePoint: point.fieldLifePoint, initialState: point.initialState } }),
    ports: s2 === undefined ? portsOf(template, inputs) : instancePortsOf(portsOf(template, inputs), s2.parameters),
    controlLocation: controlLocationOf(template, inputs),
    process: processOf[template],
    ...(s2 === undefined ? {} : { parameters: s2.parameters, ...(s2.overpressureProtection === undefined ? {} : { overpressureProtection: s2.overpressureProtection }), ...(s2.tagPrefix === undefined ? {} : { tagPrefix: s2.tagPrefix }) }),
  }
  // S1: without connection items every whole-field result of a platform depends on that platform alone (assembly-rules.ts
  // header), so its field check is its share of the whole field's. S2: the whole field is checked in validatePlatforms.
  const field = s2 === undefined ? applyWaivers(checkField([base]).refusals, config).waived : []
  return platformPackDataSchema.parse({ ...base, fieldCheck: { waived: [...expansion.waived, ...field] } })
}

/** A connection item (S2) as an object: each `<fence>#<key>` reference kept with the value read through it (an unread
 * one fails the schema), and the item's warnings on its two placed platforms (expanded first: index.ts referencedObjects). */
// spec: field/connection-items.md#item-form
export const createConnectionObject = (item: ConnectionItem, context: PackScenarioExpansionContext, inputs: ScenarioInputs, config: PetroleumConfig, platforms: ReadonlyArray<FieldPlatform>): OperationalObject => {
  if (config.stage === 'S1') throw refusalError([refusal('connection_not_in_stage', undefined, item.id, ['type'], `stage S1 has no connection items; ${item.id} needs stage S2`)])
  const parameters = Object.fromEntries(Object.entries(item.parameters).map(([name, value]) => [name, typeof value === 'string' ? { ref: value, value: inputs.s2.resolve(value) } : value]))
  const connection = connectionPackDataSchema.shape.connection.parse({ itemId: item.id, connectionKind: item.connectionKind, from: item.from, to: item.to, parameters })
  return {
    id: item.id as OperationalObject['id'], kind: 'facility', packId: petroleumPackId as PackId, label: `${item.connectionKind} ${item.id}`, lifecycle: 'active', revision: 0,
    spatial: { frame: { kind: 'wgs84' } }, operational: { status: 'active', priority: 'normal', mode: 'simulated' }, alerts: [],
    provenance: { source: 'simulator', externalId: item.id }, timestamps: { createdAt: context.at, updatedAt: context.at },
    packData: connectionPackDataSchema.parse({ connection, fieldCheck: { warnings: connectionWarnings(fieldConnectionOf({ connection }), platforms, inputs.s2) } }),
  }
}

// spec: field/reference-configurations.md#rf-1
export const createPlatformObject = (item: PlatformItem, context: PackScenarioExpansionContext, inputs: ScenarioInputs, config: PetroleumConfig): OperationalObject => ({
  id: item.id as OperationalObject['id'],
  kind: 'facility',
  packId: petroleumPackId as PackId,
  label: item.label,
  lifecycle: 'active',
  revision: 0,
  spatial: { position: { point: geoPointFromLonLat(...item.location), observedAt: context.at }, frame: { kind: 'wgs84' } },
  operational: { status: 'active', priority: 'normal', mode: 'simulated' },
  alerts: [],
  provenance: { source: 'simulator', externalId: item.id },
  timestamps: { createdAt: context.at, updatedAt: context.at },
  packData: platformPackData(item, inputs, config),
})
