// Item expansion of the `platform` item: one RF-1 instance from op01-reference-configurations,
// with its template ports, its control-location state and the item-expansion rules (AR-03, AR-11 V0 to V3).
import { createHash } from 'node:crypto'
import { geoPointFromLonLat, type OperationalObject, type PackId } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { one } from '../blocks/reader.ts'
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
  const stale = staleBlocks(receipt.consumedBlocks, inputs).length > 0 ? [at('property_receipt_stale')] : []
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
// spec: templates/parameters-and-ports.md#ports-in-s1
export const portsOf = (template: Template, inputs: ScenarioInputs): Port[] => {
  const ports: Port[] = inputs.templatePorts[template].map(({ portId, kind, usedInS1 }) => ({ portId, kind, usedInS1 }))
  if (template !== 'silvia') return ports
  return [...ports, { portId: ownEntry.portId, kind: ownEntry.kind, usedInS1: true, feed: { streamId: ownEntry.streamId, fieldLifePoint: inputs.s1FieldLifePoint, rate: 'hot-reference' } }]
}

/** The platform's pack data: unwaived item-expansion refusals throw; waived ones and the field check are recorded. */
// spec: field/assembly-rules.md#how-a-placed-field-is-checked-in-leitbild
export const platformPackData = (item: PlatformItem, inputs: ScenarioInputs, config: PetroleumConfig): PlatformPackData => {
  const element = rf1Element(item, inputs)
  const template = platformPackDataSchema.shape.template.parse(element.template)
  const expansion = applyWaivers([...operatingPointRefusals(element, template, inputs), ...validityRefusals(element, inputs)], config)
  if (expansion.refused.length > 0) throw refusalError(expansion.refused)
  if (element.fluidId === undefined) throw refusalError(validityRefusals(element, inputs).filter(found => found.code === 'fluid_missing'))
  const point = element.operatingPoint
  if (point !== undefined && point.initialState !== 'producing') {
    // D-11 (LB-14): a run code, not waivable; the post-trip start is built in unit 5.
    throw refusalError([refusal('initial_state_unsupported', undefined, item.id, ['operatingPoint', 'initialState'],
      `initial state ${point.initialState} is not built in xbuild 2026-12-09-s1; only producing is admitted`)])
  }
  const base = {
    definition: item,
    template,
    fluidId: element.fluidId,
    ...(point === undefined ? {} : { operatingPoint: { fieldLifePoint: point.fieldLifePoint, initialState: 'producing' as const } }),
    ports: portsOf(template, inputs),
    controlLocation: controlLocationOf(template, inputs),
    process: processOf[template],
  }
  // Without connection items every whole-field result of a platform depends on that platform alone
  // (assembly-rules.ts header), so the field check of this one platform is its share of the whole field's.
  // Unwaived whole-field refusals are not thrown here: validateInitialObjects collects them for the field.
  const field = checkField([base])
  return platformPackDataSchema.parse({
    ...base,
    fieldCheck: { waived: [...expansion.waived, ...applyWaivers(field.refusals, config).waived] },
  })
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
