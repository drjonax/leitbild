// The pack's own S2 refusal tests (field/assembly-rules.md, S2 refusal register and S2 refusal test run). Each test is
// named by its id in receipt:assembly-rules-refusals-s2 results.json, so the gate runner counts per register row
// (field-rules/register.ts) whether the inside and the outside tests passed. As in the reference predicate, each outside
// test breaks one rule on an otherwise accepted field, numeric limits are tested at the limit and just past it, and the
// synthetic stand-ins (SYN) below hold no design value: they isolate one rule where no block holds the value yet.
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { geoPointFromLonLat } from '../../../../core/model/geo.ts'
import type { OperationalObject } from '../../../../core/model/index.ts'
import { routeDistanceMeters } from '../../../../core/model/route.ts'
import type { PackScenarioExpansionContext } from '../../../../core/packs/protocol.ts'
import { op01CMultiphasePipeline } from '../../blocks/op01-c-multiphase-pipeline.ts'
import { op01TemplateParametersS2 } from '../../blocks/op01-template-parameters-s2.ts'
import rf1Case from '../../kernel/case/rf1-case.json'
import rf1S2Case from '../../kernel/case/rf1-s2-case.json'
import { checkConnectedField, connectionItemSchema, connectionPackDataSchema, fieldConnectionOf } from '../connections.ts'
import { createConnectionObject, platformPackData } from '../expand.ts'
import { petroleumScenarioSupport, validatePlatforms } from '../index.ts'
import { readScenarioInputs, type ScenarioInputs } from '../inputs.ts'
import { petroleumConfigSchema, platformItemSchema, type PlatformItem } from '../model.ts'
import { refusalIssue } from '../refusals.ts'
import type { FieldRuleInputs, Range, VerifiedRanges } from './inputs.ts'
import { s2Register } from './register.ts'

const at = '2026-12-12T00:00:00.000Z'
const pin = readScenarioInputs()
const s2 = petroleumConfigSchema.parse({ stage: 'S2' })
const context = (config: unknown = { stage: 'S2' }) => ({ at, packConfigs: { petroleum: config } }) as unknown as PackScenarioExpansionContext
const [silviaId, cgId] = ['plant:rf1-silvia', 'plant:rf1-carl-gustaf']
const rangeOf = (name: string) => pin.s2.countRanges.find(entry => entry.name === name)!.range
const [lo, hi] = rangeOf('producers_count')
const { perWell, capacity, closedIn_Pa } = pin.s2
const linePoint = (pointId: string) => (op01CMultiphasePipeline.get('linePackResults') as ReadonlyArray<{ pointId: string; producers_count?: number; routeLength_m: number }>).find(entry => entry.pointId === pointId)!
const registerRange = op01TemplateParametersS2.get('pipelineRouteLengthRange_m') as unknown as Range
const liveRanges = pin.s2.verifiedRanges!
const [routeLo, routeHi] = liveRanges.routeLength_m as Range

// ---- SYN stand-ins (as the predicate's syn_ctx): a receipt covering the S2 entries with three families and a salt span,
// degenerate verified ranges at the synthetic item's own values, a stream range over the producer range, half-capacity liquids.
const salt: Range = [0, 1]
const synReceipt: FieldRuleInputs['receipt'] = {
  state: 'present', receiptId: 'receipt:SYN-property-table-s2', coveredEntries: ['FL-S1', 'FL-CG-A', 'W-S1', 'W-CG-A', 'W-COND'],
  consumedBlocks: pin.s2.receipt.state === 'present' ? pin.s2.receipt.consumedBlocks : [],
  compositionDomain: [
    { familyId: 'silvia-own', fluids: ['FL-S1'], waters: ['W-S1', 'W-COND'], aqueousNaClMolality_mol_per_kg: salt },
    { familyId: 'cg-line', fluids: ['FL-CG-A'], waters: ['W-CG-A', 'W-COND'], aqueousNaClMolality_mol_per_kg: salt },
    { familyId: 'hub-mixture', fluids: ['FL-S1', 'FL-CG-A'], waters: ['W-S1', 'W-CG-A', 'W-COND'], aqueousNaClMolality_mol_per_kg: salt },
  ],
}
const synLine = { routingFactor_fraction: 1, routeLength_m: 10000, innerDiameter_m: 0.3, overallHeatTransferCoefficient_W_per_m2_K: 3,
  risers: [{ end: 'carl-gustaf', riserType: 'R-A' }, { end: 'silvia', riserType: 'R-B' }] }
const synRanges: VerifiedRanges = { routeLength_m: [10000, 10000], innerDiameter_m: [0.3, 0.3], designPressure_Pa: [closedIn_Pa, closedIn_Pa],
  overallHeatTransferCoefficient_W_per_m2_K: [3, 3], riserTypes: { 'carl-gustaf': ['R-A'], silvia: ['R-B'] } }
const synStream = { fluidIds: ['FL-CG-A'], gasRate_Sm3_per_s: [lo * perWell.gas, hi * perWell.gas] as Range, condensedWaterRate_Sm3_per_s: [lo * perWell.condensedWater, hi * perWell.condensedWater] as Range }
const half = { 'hp-liquid': capacity.liquidCapacity_m3_per_s / 2, 'mp-liquid': capacity.mpLiquidCapacity_m3_per_s / 2 }
/** receipt:separation-join-s2 silviaPointAdmission as results.json `hubPointAdmission` records it; in no block (wiki issue). */
const joinReceiptAdmission = { source: 'receipt:separation-join-s2 silviaPointAdmission (test double)', points: { late: { admitted: true, producersRange_count: [lo, hi] as Range }, early: { admitted: true, producersRange_count: [lo, 6] as Range }, plateau: { admitted: false } } } // xbuild:literal results.json hubPointAdmission.early
const allPoints = { source: 'SYN: every point admitted (isolates AR-05)', points: { early: { admitted: true }, plateau: { admitted: true }, late: { admitted: true } } }
const families = (hub: string, fed: ReadonlyArray<string>) => ({ 'silvia-own': [hub], ...(fed.length > 0 ? { 'cg-line': [...fed], 'hub-mixture': [hub, ...fed] } : {}) })
const syn = (over: Partial<FieldRuleInputs> = {}, base: ScenarioInputs = pin): ScenarioInputs => ({
  ...base,
  s2: { ...base.s2, receipt: synReceipt, verifiedRanges: synRanges, verifiedStreamRange: synStream, stageLiquid: () => half, v4: { familyInflows: families, coordinate: 0.5 }, ...over },
})
/** SYN: Silvia's own rates at zero, so the summed inflow stays inside the class at every producer count (AR-05 isolated). */
const isolateAr05 = { silviaRates: () => ({ oil: 0, gas: 0 }) }

// ---- fields: items (platforms and connections) and the inputs they compile against
type Raw = { id: string; connectionKind: string; from: { plantId: string; portId: string | string[] }; to: { plantId: string; portId: string | string[] }; parameters: Record<string, unknown> }
interface TestField { readonly inputs: ScenarioInputs; readonly items: PlatformItem[]; readonly connections: Raw[] }
const item = (id: string, location: [number, number], parameters?: Record<string, number>): PlatformItem =>
  platformItemSchema.parse({ pack: 'petroleum', type: 'platform', id, label: id, location, configuration: 'RF-1', ...(parameters ? { parameters } : {}) })
const rf1Connections = (synthetic: boolean): Raw[] => pin.s2.rf1.connections.map(c => ({
  id: c.itemId, connectionKind: c.connectionKind, from: structuredClone(c.from) as Raw['from'], to: structuredClone(c.to) as Raw['to'],
  parameters: synthetic ? (c.connectionKind === 'multiphase-pipeline' ? structuredClone(synLine) : {}) : { ...c.parameters },
}))
const rf1 = (inputs: ScenarioInputs, producers?: number, synthetic = true): TestField => ({
  inputs, items: [item(silviaId, [1.9, 58.4]), item(cgId, [1.95, 58.45], producers === undefined ? undefined : { producers_count: producers })], connections: rf1Connections(synthetic),
})
const B = rf1(syn())
const mod = (field: TestField, change: (f: { items: PlatformItem[]; connections: Raw[] }) => ScenarioInputs | void): TestField => {
  const copy = { items: structuredClone(field.items), connections: structuredClone(field.connections) }
  const inputs = change(copy) ?? field.inputs
  return { ...copy, inputs }
}
const conn = (f: { connections: Raw[] }, kind: string) => f.connections.find(c => c.connectionKind === kind)!
const drop = (f: { connections: Raw[] }, kind: string) => { f.connections = f.connections.filter(c => c.connectionKind !== kind) }
const param = (f: { items: PlatformItem[] }, id: string, values: Record<string, number>) => {
  const index = f.items.findIndex(entry => entry.id === id)
  f.items[index] = { ...f.items[index]!, parameters: { ...f.items[index]!.parameters, ...values } }
}
/** Changes the S1 element (fluid, selector) or the S2 instance (operating point, prefix) of a plant in the inputs. */
const element = (inputs: ScenarioInputs, plantId: string, patch: Record<string, unknown>): ScenarioInputs =>
  ({ ...inputs, rf1Instances: inputs.rf1Instances.map(entry => entry.plantId === plantId ? { ...entry, ...patch } as typeof entry : entry) })
const instance = (inputs: ScenarioInputs, plantId: string, patch: Record<string, unknown>): ScenarioInputs =>
  ({ ...inputs, s2: { ...inputs.s2, rf1: { ...inputs.s2.rf1, instances: inputs.s2.rf1.instances.map(entry => entry.plantId === plantId ? { ...entry, ...patch } : entry) } } })
const point = (inputs: ScenarioInputs, plantId: string, patch: Record<string, string>): ScenarioInputs =>
  instance(inputs, plantId, { operatingPoint: { ...inputs.s2.rf1.instances.find(entry => entry.plantId === plantId)!.operatingPoint, ...patch } })
/** A copy of an RF-1 instance under a new plantId (the element and its S2 instance), placed beside the original. */
const copyOf = (f: { items: PlatformItem[] }, inputs: ScenarioInputs, from: string, plantId: string, tagPrefix: string): ScenarioInputs => {
  f.items.push({ ...f.items.find(entry => entry.id === from)!, id: plantId, label: plantId })
  const s1 = inputs.rf1Instances.find(entry => entry.plantId === from)!
  const s2i = inputs.s2.rf1.instances.find(entry => entry.plantId === from)!
  return { ...inputs, rf1Instances: [...inputs.rf1Instances, { ...s1, plantId }], s2: { ...inputs.s2, rf1: { ...inputs.s2.rf1, instances: [...inputs.s2.rf1.instances, { ...s2i, plantId, tagPrefix }] } } }
}
/** Silvia at the origin and Carl-Gustaf due east at `distance_m` by World core's distance; returns the computed distance. */
const placeApart = (f: { items: PlatformItem[] }, distance_m: number): number => {
  const east: [number, number] = [distance_m / routeDistanceMeters(geoPointFromLonLat(0, 0), geoPointFromLonLat(1, 0)), 0]
  f.items = f.items.map(entry => platformItemSchema.parse({ ...entry, location: entry.id === silviaId ? [0, 0] : east }))
  return routeDistanceMeters(geoPointFromLonLat(0, 0), geoPointFromLonLat(...east))
}

type Issue = { readonly code: string; readonly message: string; readonly path: ReadonlyArray<PropertyKey>; readonly params?: { readonly code?: string } }
/** Item expansion of every platform (stops at the first refused item), then the whole field, as the compiler does. */
const compile = (field: TestField) => {
  try {
    const platforms = field.items.map(entry => platformPackData(entry, field.inputs, s2))
    const objects = field.connections.map(c => connectionPackDataSchema.parse(
      createConnectionObject(connectionItemSchema.parse({ pack: 'petroleum', type: 'connection', ...c }), context(), field.inputs, s2, platforms).packData))
    const check = checkConnectedField({ platforms, connections: objects.map(fieldConnectionOf) }, field.inputs.s2, field.inputs.fluids)
    // SE-01: each connection object stores the warnings the whole-field check gives for it.
    expect(objects.flatMap(o => o.fieldCheck.warnings)).toEqual(check.warnings.filter(w => objects.some(o => o.connection.itemId === w.itemId)))
    return { issues: check.refusals.map(refusalIssue) as ReadonlyArray<Issue>, warnings: check.warnings.map(w => w.code), notEvaluated: check.notEvaluated }
  } catch (error) {
    if (error instanceof z.ZodError) return { issues: error.issues as ReadonlyArray<Issue>, warnings: [], notEvaluated: [] }
    throw error
  }
}

type Case = readonly [id: string, field: TestField, expected: string | null, warnings?: string[]]
const cases: Case[] = [['S2-baseline-in', B, null]]
// AR-01
cases.push(
  ['AR-01-in', B, null],
  ['AR-01-out-topology_outlet_unconnected', mod(B, f => drop(f, 'multiphase-pipeline')), 'topology_outlet_unconnected'],
  ['AR-01-out-topology_daisy_chain', mod(B, f => {
    const inputs = copyOf(f, B.inputs, cgId, 'plant:cg-2', 'OP01.CG2')
    f.connections.push({ ...structuredClone(conn(f, 'multiphase-pipeline')), id: 'daisy', from: { plantId: 'plant:cg-2', portId: 'prod-out' }, to: { plantId: cgId, portId: 'prod-out' } })
    return inputs
  }), 'topology_daisy_chain'],
  ['AR-01-out-topology_slot_shared', mod(B, f => {
    const inputs = copyOf(f, B.inputs, cgId, 'plant:cg-2', 'OP01.CG2')
    param(f, silviaId, { tieBackSlots_count: 2 })
    const index = (portId: Raw['from']['portId']) => typeof portId === 'string' ? portId.replace('[1]', '[2]') : portId.map(p => p.replace('[1]', '[2]'))
    f.connections.push(...structuredClone(f.connections).map(c => ({
      ...c, id: `${c.id}-2`, from: c.connectionKind === 'multiphase-pipeline' ? { ...c.from, plantId: 'plant:cg-2' } : { ...c.from, portId: index(c.from.portId) },
      to: c.connectionKind === 'multiphase-pipeline' ? c.to : { ...c.to, plantId: 'plant:cg-2' },
    })))
    return inputs
  }), 'topology_slot_shared'],
  ['AR-01-out-topology_split_hub', mod(B, f => {
    const inputs = copyOf(f, B.inputs, silviaId, 'plant:hub-2', 'OP01.S2')
    conn(f, 'chemical-umbilical').from.plantId = 'plant:hub-2'
    return inputs
  }), 'topology_split_hub'],
)
// AR-02
cases.push(
  ['AR-02-in', B, null],
  ['AR-02-out-port_unknown', mod(B, f => { conn(f, 'multiphase-pipeline').to.portId = 'prod-in[2]' }), 'port_unknown'],
  ['AR-02-out-port_kind_mismatch', mod(B, f => { conn(f, 'water-injection-line').to.portId = 'chem-in' }), 'port_kind_mismatch'],
  ['AR-02-out-port_kind_mismatch-cable-swap', mod(B, f => { conn(f, 'power-and-fibre-cable').to.portId = ['fibre-in', 'ac-in'] }), 'port_kind_mismatch'],
  ['AR-02-out-port_unknown-wi-in-no-injectors', mod(B, f => param(f, cgId, { injectors_count: 0 })), 'port_unknown'],
  ['AR-02-out-port_direction', mod(B, f => { const c = conn(f, 'multiphase-pipeline'); [c.from, c.to] = [c.to, c.from] }), 'port_direction'],
  ['AR-02-out-port_no_connection_item', mod(B, f => { conn(f, 'power-and-fibre-cable').to.portId = ['ac-in', 'radio'] }), 'port_no_connection_item'],
  ['AR-02-out-connection_kind_undefined', mod(B, f => {
    f.connections.push({ id: 'exp', connectionKind: 'export-pipeline', from: { plantId: silviaId, portId: 'oil-export' }, to: { plantId: 'terminal', portId: 'in' }, parameters: {} })
  }), 'connection_kind_undefined'],
)
// AR-03: the operating point (item expansion) and the six counted ranges at and past both ends
cases.push(
  ['AR-03-in-operating-points', mod(B, () => point(B.inputs, cgId, { initialState: 'shut-in-pressurised' })), null],
  ['AR-03-out-operating_point_unknown', mod(B, () => point(B.inputs, silviaId, { initialState: 'settle-out' })), 'operating_point_unknown'],
)
for (const { template, name, range: [min, max] } of pin.s2.countRanges) {
  const plantId = template === 'silvia' ? silviaId : cgId
  for (const [value, side, tag] of [[min, 'in', 'at-min'], [max, 'in', 'at-max'], [min - 1, 'out', 'below-min'], [max + 1, 'out', 'above-max']] as const) {
    if (name === 'ownProducers_count' && value === 0) continue // FL-S1's carrier needs one own producer: AR-03-out-FL-S1-no-producer
    cases.push([`AR-03-${side}-${name}-${tag}`, mod(B, f => {
      param(f, plantId, { [name]: value })
      if (name === 'injectors_count' && value === 0) drop(f, 'water-injection-line') // no injectors, no wi-in port, no line
    }), side === 'in' ? null : 'parameter_out_of_range'])
  }
}
cases.push(['AR-03-out-FL-S1-no-producer', mod(B, f => param(f, silviaId, { ownProducers_count: 0 })), 'parameter_out_of_range'])
// AR-04
cases.push(
  ['AR-04-in', B, null],
  ['AR-04-out-inlet_slots_exceeded', mod(B, f => {
    const inputs = copyOf(f, B.inputs, cgId, 'plant:cg-2', 'OP01.CG2')
    f.connections.push({ ...structuredClone(conn(f, 'multiphase-pipeline')), id: 'mp-2', from: { plantId: 'plant:cg-2', portId: 'prod-out' } })
    return inputs
  }), 'inlet_slots_exceeded'],
)
// AR-05: oil and gas from the blocks at both producer ends and RF-1's count; the liquid legs at and just past each limit (SYN)
const rf1Producers = pin.s2.rf1.instances.find(entry => entry.plantId === cgId)!.parameters!.producers_count!
for (const [n, tag] of [[lo, 'min'], [rf1Producers, 'rf1'], [hi, 'max']] as const) cases.push([`AR-05-in-producers-${tag}`, rf1(syn(), n), null])
cases.push(['AR-05-out-oil-gas-silvia-plateau', mod(rf1(syn({ hubPointAdmission: allPoints }), lo), () => point(syn({ hubPointAdmission: allPoints }), silviaId, { fieldLifePoint: 'plateau' })), 'capacity_exceeded'])
for (const [phase, limit] of [['hp-liquid', capacity.liquidCapacity_m3_per_s], ['mp-liquid', capacity.mpLiquidCapacity_m3_per_s]] as const) {
  cases.push(
    [`AR-05-in-${phase}-at-limit`, rf1(syn({ stageLiquid: () => ({ ...half, [phase]: limit }) })), null],
    [`AR-05-out-${phase}`, rf1(syn({ stageLiquid: () => ({ ...half, [phase]: limit * (1 + 1e-6) }) })), 'capacity_exceeded'],
  )
}
// AR-06, AR-07, AR-10
const stacksWith = (volumeId: string, patch: Record<string, unknown>) => pin.s2.stacks.map(entry => entry.volumeId === volumeId ? { ...entry, ...patch } : entry)
const lowLine = stacksWith(pin.s2.lineVolumeId, { designPressure_Pa: closedIn_Pa - 1 })
cases.push(
  ['AR-06-in', B, null],
  ['AR-06-out-meg_supply_missing', mod(B, f => drop(f, 'chemical-umbilical')), 'meg_supply_missing'],
  ['AR-07-in', B, null],
  ['AR-07-out-overpressure_unprotected', mod(B, () => element(B.inputs, cgId, { overpressureProtection: undefined })), 'overpressure_unprotected'],
  ['AR-07-out-overpressure_unprotected-value', mod(B, () => element(B.inputs, cgId, { overpressureProtection: 'none' })), 'overpressure_unprotected'],
  ['AR-07-out-rating-line', rf1(syn({ stacks: lowLine })), 'overpressure_rating_insufficient'],
  ['AR-07-out-rating-reception', rf1(syn({ stacks: stacksWith(pin.s2.receptionVolumeId, { reliefBasis: 'none' }) })), 'overpressure_rating_insufficient'],
  ['AR-07-out-rating-hipps-no-length', mod(rf1(syn({ stacks: lowLine })), () => element(syn({ stacks: lowLine }), cgId, { overpressureProtection: 'hipps' })), 'overpressure_rating_insufficient'],
  ['AR-10-in', B, null],
  ['AR-10-out-no_control_path', mod(B, f => drop(f, 'power-and-fibre-cable')), 'no_control_path'],
)
// AR-11 V0 to V4 (SYN receipt), V5 on the synthetic ranges
const receipt = (patch: Record<string, unknown>) => rf1(syn({ receipt: { ...synReceipt, ...patch } as FieldRuleInputs['receipt'] }))
const covered = (without: string) => receipt({ coveredEntries: synReceipt.state === 'present' ? synReceipt.coveredEntries.filter(id => id !== without) : [] })
const early = (n: number) => mod(rf1(syn({ ...isolateAr05, hubPointAdmission: joinReceiptAdmission }), n), () => point(syn({ ...isolateAr05, hubPointAdmission: joinReceiptAdmission }), silviaId, { fieldLifePoint: 'early' }))
cases.push(
  ['AR-11-in', B, null],
  ['AR-11-out-fluid_missing', mod(B, () => element(B.inputs, cgId, { fluidId: undefined })), 'fluid_missing'],
  ['AR-11-out-fluid_not_in_catalogue', mod(B, () => element(B.inputs, cgId, { fluidId: 'FL-XX' })), 'fluid_not_in_catalogue'],
  ['AR-11-out-property_receipt_missing', rf1(syn({ receipt: { state: 'absent' } })), 'property_receipt_missing'],
  ['AR-11-out-fluid_not_covered-W-CG-A', covered('W-CG-A'), 'fluid_not_covered'],
  ['AR-11-out-fluid_not_covered', covered('FL-CG-A'), 'fluid_not_covered'],
  ['AR-11-out-property_receipt_stale', receipt({ consumedBlocks: [...(synReceipt.state === 'present' ? synReceipt.consumedBlocks : []).filter(e => e.fence !== 'op01-fluid-catalogue'), { fence: 'op01-fluid-catalogue', sha256: 'c'.repeat(64) }] }), 'property_receipt_stale'],
  ['AR-11-out-V4-family', receipt({ compositionDomain: synReceipt.compositionDomain!.filter(e => e.familyId !== 'hub-mixture') }), 'inflow_outside_composition_domain'],
  ['AR-11-in-V4-at-bound', rf1(syn({ v4: { familyInflows: families, coordinate: salt[1] } })), null],
  ['AR-11-out-V4-numeric', rf1(syn({ v4: { familyInflows: families, coordinate: salt[1] * 1.01 } })), 'inflow_outside_composition_domain'],
  ['AR-11-out-V5-parameter', mod(B, f => { conn(f, 'multiphase-pipeline').parameters.innerDiameter_m = 0.31 }), 'connection_parameter_unverified'],
  ['AR-11-out-V5-no-range', rf1(syn({ verifiedRanges: undefined })), 'connection_parameter_unverified'],
  ['AR-11-out-V5-declared-with-value', mod(B, f => { conn(f, 'water-injection-line').parameters.innerDiameter_m = 0.2 }), 'connection_parameter_unverified'],
  ['AR-11-out-V5-riser', mod(B, f => { (conn(f, 'multiphase-pipeline').parameters.risers as Array<Record<string, string>>)[0]!.riserType = 'R-X' }), 'connection_parameter_unverified'],
  ['AR-11-in-V5-stream-max', rf1(syn(), hi), null],
  ['AR-11-out-V5-hub-point-plateau-producers-min', mod(rf1(syn({ ...isolateAr05, hubPointAdmission: joinReceiptAdmission }), lo), () => point(syn({ ...isolateAr05, hubPointAdmission: joinReceiptAdmission }), silviaId, { fieldLifePoint: 'plateau' })), 'connection_stream_unverified'],
  ['AR-11-out-V5-hub-point-early-producers-max', early(hi), 'connection_stream_unverified'],
  [`AR-11-in-V5-hub-point-early-producers-${joinReceiptAdmission.points.early.producersRange_count[1]}`, early(joinReceiptAdmission.points.early.producersRange_count[1]), null],
  [`AR-11-out-V5-hub-point-early-producers-${joinReceiptAdmission.points.early.producersRange_count[1] + 1}`, early(joinReceiptAdmission.points.early.producersRange_count[1] + 1), 'connection_stream_unverified'],
  ['AR-11-out-V5-stream', rf1(syn({ verifiedStreamRange: { ...synStream, gasRate_Sm3_per_s: [hi * perWell.gas, hi * perWell.gas] } })), 'connection_stream_unverified'],
)
// AR-11 V5 against the written ranges (op01-c-multiphase-pipeline): RF-1's own item values from the block references; the
// SYN receipt stands in for V1 to V4 only. The platforms are placed closer than any tested route, so AR-13 stays inside.
const live = syn({ verifiedRanges: liveRanges, verifiedStreamRange: pin.s2.verifiedStreamRange })
const routed = (n: number, route_m: number) => mod(rf1(live, n, false), f => { placeApart(f, routeLo / 2); conn(f, 'multiphase-pipeline').parameters.routeLength_m = route_m })
const [rc48, rc50, rf1Line] = [linePoint('RC-48'), linePoint('RC-50'), linePoint('rf1')]
const inWarningBox = (n: number, route_m: number) => (liveRanges.jointRegion ?? [])
  .some(box => box.warning !== undefined && box.routeLength_m[0] <= route_m && route_m <= box.routeLength_m[1] && box.gasRate_Sm3_per_s[0] <= n * perWell.gas && n * perWell.gas <= box.gasRate_Sm3_per_s[1])
const warnProducers = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  .find(n => n !== rc48.producers_count && n !== rf1Line.producers_count && inWarningBox(n, rf1Line.routeLength_m))!
cases.push(
  ['AR-11-in-V5-route-max', routed(rf1Producers, routeHi), null],
  ['AR-11-out-V5-route-beyond', routed(rf1Producers, routeHi + 1), 'connection_parameter_unverified'],
  ['AR-11-out-V5-route-register-max', routed(rf1Producers, registerRange[1]), 'connection_parameter_unverified'],
  ['AR-11-out-V5-corner-producers-max-route-max', routed(hi, registerRange[1]), 'connection_stream_unverified'],
  ['AR-11-in-V5-corner-producers-min-route-min', routed(lo, registerRange[0]), null],
  ['AR-11-in-V5-corner-producers-max-route-min', routed(hi, registerRange[0]), null],
  // RC-50's configuration with the route 1 m below the verified lower end (W2-02: the pack's own outside test of RC-50).
  ['AR-11-out-V5-route-below-RC-50', routed(rc50.producers_count!, routeLo - 1), 'connection_parameter_unverified'],
  // Owner Q-P5-1 (a): the warning boxes leave out RC-48's verified point. The inside test takes, as the predicate does, the
  // fewest producers at RF-1's route, other than RC-48's and RF-1's counts, whose stream lies inside a box with `warning`.
  [`AR-11-in-V5-warning-producers-${warnProducers}-rf1-route`, routed(warnProducers, rf1Line.routeLength_m), null, ['connection_restart_unverified']],
  ['AR-11-contrast-V5-warning-RC-48', routed(rc48.producers_count!, rc48.routeLength_m), null, []],
  ['AR-11-contrast-V5-warning-rf1', routed(rf1Line.producers_count!, rf1Line.routeLength_m), null, []],
)
// AR-12, AR-13 (at the register range ends, length = distance, and 1 m short)
cases.push(
  ['AR-12-in', B, null],
  ['AR-12-out-tag_prefix_collision', mod(B, f => copyOf(f, B.inputs, cgId, 'plant:cg-2', 'OP01.CG')), 'tag_prefix_collision'],
)
registerRange.forEach((end, index) => {
  const tag = index === 0 ? 'min' : 'max'
  const at13 = (short: number, span: Range) => mod(rf1(syn({ verifiedRanges: { ...synRanges, routeLength_m: span } })), f => {
    conn(f, 'multiphase-pipeline').parameters.routeLength_m = placeApart(f, end) - short
  })
  const ranges: Range = [registerRange[0] - 1, registerRange[1] + 1] // V5 isolated: the synthetic route range spans both ends
  cases.push([`AR-13-in-${tag}`, at13(0, ranges), null], [`AR-13-out-${tag}`, at13(1, ranges), 'connection_shorter_than_distance'])
})

/** The field each register code's refusal names first (its path after the plantId or itemId). */
const fieldHeads: Readonly<Record<string, ReadonlyArray<string>>> = {
  topology_outlet_unconnected: ['ports'], topology_daisy_chain: ['ports'], topology_slot_shared: ['ports'], topology_split_hub: ['ports'],
  port_unknown: ['from', 'to'], port_kind_mismatch: ['from', 'to'], port_direction: ['from', 'to'], port_no_connection_item: ['from', 'to'], connection_kind_undefined: ['connectionKind'],
  operating_point_unknown: ['operatingPoint'], parameter_out_of_range: ['parameters'], inlet_slots_exceeded: ['parameters'], capacity_exceeded: ['operatingPoint'],
  meg_supply_missing: ['ports'], overpressure_unprotected: ['overpressureProtection'], overpressure_rating_insufficient: ['designPressure_Pa', 'to'], no_control_path: ['ports'],
  fluid_missing: ['fluidId'], fluid_not_in_catalogue: ['fluidId'], property_receipt_missing: ['fluidId'], fluid_not_covered: ['fluidId'], property_receipt_stale: ['fluidId'],
  inflow_outside_composition_domain: ['fluidId'], connection_parameter_unverified: ['parameters'], connection_stream_unverified: ['from'],
  tag_prefix_collision: ['tagPrefix'], connection_shorter_than_distance: ['parameters'],
}

describe('S2 refusal tests (receipt:assembly-rules-refusals-s2 ids)', () => {
  test.each(cases.map(([id, field, expected, warnings]) => [id, field, expected, warnings] as const))('%s', (_, field, expected, warnings) => {
    const { issues, warnings: got } = compile(field)
    const ids = [...field.items.map(entry => entry.id), ...field.connections.map(c => c.id)]
    for (const issue of issues) {
      const code = (issue as { params?: { code?: string } }).params?.code ?? ''
      // SE-05: the exact form, path ['packs', 'petroleum', 'items', <plantId | itemId>, <the row's field>…].
      expect(issue).toMatchObject({ code: 'custom' })
      expect([issue.path.slice(0, 3), ids.includes(String(issue.path[3])), fieldHeads[code]?.includes(String(issue.path[4]))]).toEqual([['packs', 'petroleum', 'items'], true, true])
      expect(issue.message.startsWith(`${code}: `)).toBe(true)
    }
    const codes = issues.map(issue => (issue as { params?: { code?: string } }).params?.code ?? '')
    if (expected === null) expect(codes).toEqual([])
    else expect(codes).toContain(expected)
    if (warnings !== undefined) expect([...new Set<string>(got)].sort()).toEqual(warnings)
  })
})

describe('the register (field-rules/register.ts)', () => {
  const ids = new Set(cases.map(([id]) => id))
  test('32 rows: 27 stated, 4 without a numeric limit, 1 warning', () => {
    expect([s2Register.length, s2Register.filter(row => row.limitStated === true).length, s2Register.filter(row => row.limitStated === false).length]).toEqual([32, 27, 4]) // xbuild:literal the page's counts
  })
  test.each(s2Register.filter(row => row.limitStated !== false).map(row => [`${row.code} ${row.scope ?? ''}`, row] as const))('%s: inside and outside tests exist here', (_, row) => {
    expect(row.inside.length * row.outside.length).toBeGreaterThan(0)
    for (const id of [...row.inside, ...row.outside]) expect(ids.has(id)).toBe(true)
  })
})

describe('rows without a numeric limit are never marked passed', () => {
  test('AR-06 capacity, AR-07 injection and chemical, AR-08, AR-09 are reported not-evaluated with their stage, and refuse nothing', () => {
    const { issues, notEvaluated } = compile(rf1(pin, undefined, false))
    const noLimit = s2Register.filter(row => row.limitStated === false)
    expect(noLimit.map(row => row.rule)).toEqual(['AR-06', 'AR-07', 'AR-08', 'AR-09'])
    for (const row of noLimit) {
      expect(notEvaluated).toContainEqual({ code: row.code, rule: row.rule, scope: row.scope, reason: `no numeric limit in S2; needed by ${row.neededBy}` })
      expect(row.inside.length + row.outside.length).toBe(0)
    }
    expect(issues).toEqual([])
  })
})

describe('RF-1 at the pin (blocks only, no stand-in)', () => {
  /** Item expansion in the scenario's order (platforms first), each item seeing the objects expanded before it. */
  const objectsOf = async (scenario: { items: ReadonlyArray<unknown>; config: unknown }) => {
    const objects: OperationalObject[] = []
    for (const raw of scenario.items) objects.push(...(await petroleumScenarioSupport.expandItem(raw as never, { ...context(scenario.config), objects })).objects)
    return objects
  }
  test('the connected RF-1 compiles with no waiver; V4 and nothing else is not evaluated beyond the no-limit rows', async () => {
    const objects: OperationalObject[] = await objectsOf(rf1S2Case)
    const log = validatePlatforms(objects, petroleumConfigSchema.parse(rf1S2Case.config))
    expect(log.warnings).toEqual([])
    expect(log.notEvaluated.map(row => row.rule)).toEqual(['AR-06', 'AR-07', 'AR-08', 'AR-09', 'AR-11'])
    // SE-02: Silvia's prefix is derived, labelled so in packData and in the compile log; Carl-Gustaf's is the block's.
    const source = 'derived from op01-design-basis-s2#pressureStacksS2 volume ids (W2-21)'
    expect(log.derived).toEqual([{ plantId: silviaId, field: 'tagPrefix', value: 'OP01.S', source }]) // xbuild:literal the derived prefix
    const data = (id: string) => objects.find(object => object.id === id)!.packData as { ports: { portId: string }[]; tagPrefix: unknown; connection: { parameters: Record<string, unknown> } }
    expect(data(cgId).tagPrefix).toEqual({ value: 'OP01.CG', source: `op01-rf1-s2 instance ${cgId} tagPrefix` }) // xbuild:literal owner Q14 (a)
    // NUM-01: instance ports (RF-1's one slot; wi-in with one injector), never a template `[n]`.
    const ports = [silviaId, cgId].flatMap(id => data(id).ports.map(port => port.portId))
    expect(ports).toEqual(expect.arrayContaining(['prod-in[1]', 'wi-out[1]', 'chem-out[1]', 'wi-in']))
    expect(ports.filter(portId => portId.endsWith('[n]'))).toEqual([])
    // NUM-02: a block reference is kept beside the value read through it.
    expect(data('rf1-multiphase-pipeline').connection.parameters.innerDiameter_m).toEqual({ ref: 'op01-c-multiphase-pipeline#rf1InnerDiameter_m', value: op01CMultiphasePipeline.get('rf1InnerDiameter_m') })
  })
  test('an unread block reference fails the connection packData schema (REL: no run code of its own)', () => {
    const raw = { ...rf1S2Case.items[2]!, parameters: { innerDiameter_m: 'op01-c-multiphase-pipeline#noSuchKey' } }
    expect(() => createConnectionObject(connectionItemSchema.parse(raw), context(), pin, s2, [])).toThrow(z.ZodError)
  })
  test.each([[lo, []], [warnProducers, ['connection_restart_unverified']], [rf1Producers, []], [hi, []]] as const)('RF-1 with %p producers: warnings %p', (n, warnings) => {
    const { issues, warnings: got } = compile(rf1(pin, n, false))
    expect(issues).toEqual([])
    expect(got).toEqual([...warnings])
  })
  test('the S1 waivers carried into S2 are each waiver_unused (D2-05)', async () => {
    const config = { ...rf1S2Case.config, ownerWaivers: rf1Case.config.ownerWaivers }
    const objects = await objectsOf({ ...rf1S2Case, config })
    try { validatePlatforms(objects, petroleumConfigSchema.parse(config)) } catch (error) {
      expect((error as z.ZodError).issues.map(issue => (issue as { params?: { code?: string } }).params?.code)).toEqual(['waiver_unused', 'waiver_unused', 'waiver_unused'])
      return
    }
    throw new Error('expected waiver_unused')
  })
  test('a connection item in stage S1 is refused (run code, no rule, exact path)', () => {
    const item = connectionItemSchema.parse(rf1S2Case.items[2]!)
    try { createConnectionObject(item, context(), pin, petroleumConfigSchema.parse({ stage: 'S1' }), []) } catch (error) {
      expect((error as z.ZodError).issues).toEqual([expect.objectContaining({ code: 'custom', path: ['packs', 'petroleum', 'items', item.id, 'type'], params: { code: 'connection_not_in_stage' } })])
      return
    }
    throw new Error('expected connection_not_in_stage')
  })
})
