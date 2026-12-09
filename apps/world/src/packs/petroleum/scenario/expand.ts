// Item expansion of the `platform` item: one RF-1 instance from op01-reference-configurations,
// with its template ports, its control-location state and the item-expansion rules (AR-03, AR-11 V0/V1).
import { geoPointFromLonLat, type OperationalObject, type PackId } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { checkField } from './assembly-rules.ts'
import type { Rf1Instance, ScenarioInputs } from './inputs.ts'
import { petroleumPackId, platformPackDataSchema, type PetroleumConfig, type PlatformItem, type PlatformPackData } from './model.ts'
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

/** V0, V1 and the receipt's presence. V2 and V3 read the receipt's contents, which no block carries yet. */
// spec: field/assembly-rules.md#ar-11-validity
export const validityRefusals = (element: Rf1Instance, inputs: ScenarioInputs): Refusal[] => {
  const receipt = inputs.propertyTableReceipt
  if (receipt.state === 'present') {
    throw new Error(`unsupported: AR-11 V2/V3 against property receipt ${receipt.receiptId} are not built in xbuild 2026-12-09-s1`)
  }
  const fluid = element.fluidId ?? 'none'
  const reason = `fluid ${fluid} is not covered by property receipt none`
  const at = (code: string) => refusal(code, 'AR-11', element.plantId, ['fluidId'], reason)
  if (element.fluidId === undefined) return [at('fluid_missing'), at('property_receipt_missing')]
  if (!inputs.fluidIds.includes(element.fluidId)) return [at('fluid_not_in_catalogue'), at('property_receipt_missing')]
  return [at('property_receipt_missing')]
}

/** Exactly one location holds command of each platform; at placement it is the template's default. */
// spec: interfaces/control-location-state.md#states
export const controlLocationOf = (plantId: string, template: Template, inputs: ScenarioInputs): PlatformPackData['controlLocation'] => {
  const holders = inputs.controlLocations.filter(location => location.defaultInCommandOf.includes(template))
  if (holders.length !== 1) {
    throw refusalError([refusal('control_location_ambiguous', undefined, plantId, ['controlLocation'],
      `template ${template} has ${holders.length} default locations in command in op01-control-location-states#locations; exactly one is required`)])
  }
  return { inCommand: holders[0]!.locationId, state: 'in-command' }
}

/** Template ports with `usedInS1` as the block holds it; Silvia adds the own-entry inlet of owner decision 1 (W-05). */
// spec: templates/parameters-and-ports.md#ports-in-s1
export const portsOf = (element: Rf1Instance, template: Template, inputs: ScenarioInputs): Port[] => {
  const ports: Port[] = inputs.templatePorts[template].map(({ portId, kind, usedInS1 }) => ({ portId, kind, usedInS1 }))
  if (template !== 'silvia') return ports
  const fieldLifePoint = inputs.s1FieldLifePoint
  const streams = inputs.streams.filter(stream => stream.streamId === ownEntry.streamId && stream.fieldLifePoint === fieldLifePoint)
  if (streams.length !== 1) {
    throw refusalError([refusal('boundary_stream_unknown', undefined, element.plantId, ['ports', ownEntry.portId],
      `op01-hot-reference#streams holds ${streams.length} elements with streamId ${ownEntry.streamId} at ${fieldLifePoint}; exactly one is required`)])
  }
  if (element.fluidId === undefined || !inputs.boundaryStreamFluidIds.includes(element.fluidId)) {
    throw refusalError([refusal('boundary_stream_fluid_mismatch', undefined, element.plantId, ['ports', ownEntry.portId],
      `fluid ${element.fluidId ?? 'none'} is not among op01-hot-reference#boundaryStreamFluidIds (${inputs.boundaryStreamFluidIds.join(', ')})`)])
  }
  return [...ports, { portId: ownEntry.portId, kind: ownEntry.kind, usedInS1: true, feed: { streamId: ownEntry.streamId, fieldLifePoint } }]
}

/** The platform's pack data: unwaived item-expansion refusals throw; waived ones and the field check are recorded. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const platformPackData = (item: PlatformItem, inputs: ScenarioInputs, config: PetroleumConfig): PlatformPackData => {
  const element = rf1Element(item, inputs)
  const template = platformPackDataSchema.shape.template.parse(element.template)
  const expansion = applyWaivers([...operatingPointRefusals(element, template, inputs), ...validityRefusals(element, inputs)], config)
  if (expansion.refused.length > 0) throw refusalError(expansion.refused)
  if (element.fluidId === undefined) throw refusalError(validityRefusals(element, inputs).filter(found => found.code === 'fluid_missing'))
  const base = {
    definition: item,
    template,
    fluidId: element.fluidId,
    // The run's name: the configuration id, one for both RF-1 instances; the page leaves the clusterId value open.
    clusterId: item.configuration,
    ...(element.operatingPoint === undefined ? {} : { operatingPoint: element.operatingPoint }),
    ports: portsOf(element, template, inputs),
    controlLocation: controlLocationOf(item.id, template, inputs),
    process: processOf[template],
  }
  // Without connection items every whole-field result of a platform depends on that platform alone
  // (assembly-rules.ts header), so the field check of this one platform is its share of the whole field's.
  // Unwaived whole-field refusals are not thrown here: validateInitialObjects collects them for the field.
  const field = checkField([base], inputs)
  return platformPackDataSchema.parse({
    ...base,
    fieldCheck: {
      waived: [...expansion.waived, ...applyWaivers(field.refusals, config).waived],
      notEvaluated: [...expansionNotEvaluated(), ...field.notEvaluated.map(({ plantId: _, ...rest }) => rest)],
    },
  })
}

/** Reached only with property_receipt_missing waived: V2 and V3 need the receipt and are not passed. */
const expansionNotEvaluated = () => [
  { rule: 'AR-11', code: 'fluid_not_covered', reason: 'V2 reads the property receipt\'s covered entries; op01-property-method#propertyTableReceipt is absent (property_receipt_missing waived)' },
  { rule: 'AR-11', code: 'property_receipt_stale', reason: 'V3 reads the property receipt\'s consumed block hashes; op01-property-method#propertyTableReceipt is absent (property_receipt_missing waived)' },
]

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
