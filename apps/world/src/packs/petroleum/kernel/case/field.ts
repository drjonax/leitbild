// Builds the kernel field from the compiled scenario's platform data (NUM, owner decision 1): one subnetwork per
// platform instance; the S1 train on the instance whose process is 's1-train', fed at its own-entry port. The port
// feed is the one source of the field-life point and of the boundary rate.
import type { LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { one } from '../../blocks/reader.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { heldDropValve } from '../equipment/valve.ts'
import { vesselGeometry } from '../equipment/vessel.ts'
import { f1StateLayout } from '../inventory/inventory.ts'
import { levelLoop } from '../logic/controllers.ts'
import { controlNodeScanPeriodAtPin, logicInputsAt, processControlScanOrderAtPin } from '../logic/inputs.ts'
import { bindingOf } from '../measurement/measurement.ts'
import { createScanRk4Integrator, type KernelEvent } from '../network/integrator-f1.ts'
import { createField, type Field, type FieldCheckpoint } from '../network/field.ts'
import type { PropertyTable } from '../properties/table-reader.ts'
import { trainInputsAt } from '../network/inputs.ts'
import { createScanGridIntegrator } from '../network/integrator.ts'
import { createIdleSubsystem, createTrainSubsystem, type PlatformProcess, type PortState } from '../network/subsystem.ts'
import { createF1TrainSubsystem, type BoundarySource } from '../network/subsystem-f1.ts'
import { assembleTrain, type Train } from '../network/train/topology.ts'
import type { TrainInputs } from '../network/inputs.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'
import type { LineParameters } from '../equipment/line.ts'
import type { ChokeCurveProps } from '../equipment/choke.ts'
import { createConnectedField, type ConnectedField } from '../network/field.ts'
import { createBdf2Integrator } from '../network/integrator-f2.ts'
import { createCarlGustafF2, f2Scales, type F2Context } from '../network/subsystem-f2.ts'
import { createLineF2 } from '../network/subsystem-f2-line.ts'
import { createSilviaF2, silviaFeedAt, type BoundaryOutletDrop } from '../network/subsystem-f2-silvia.ts'
import { lineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { op01CMultiphasePipeline } from '../../blocks/op01-c-multiphase-pipeline.ts'
import { op01ConnectionItems } from '../../blocks/op01-connection-items.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import type { DampedNewtonSettings } from '../network/init-f2.ts'
import type { Bdf2Options } from '../network/integrator-f2.ts'
import type { PropertyTableS2 } from '../properties/table-s2/adapter.ts'
import type { FlashSettings } from '../properties/uv.ts'
import type { Fidelity } from '../inventory/f2-types.ts'
import { unsupported } from '../unsupported.ts'

/** The boundary rate at a fed port: the hot-reference stream's mass flow at the feed's point through the molar
 * masses, or a stated molar flow (a rate source, RC-03). */
export type RateSource = 'hot-reference' | { readonly molarFlow_mol_per_s: number }

export interface BoundaryFeed {
  readonly streamId: string
  readonly fieldLifePoint: string
  readonly rate: RateSource
}

/** What the kernel needs of a compiled platform instance; the scenario codec's packData carries these fields. */
export interface PlatformInstance {
  readonly plantId: string
  readonly process: PlatformProcess
  readonly ports: ReadonlyArray<PortState & { readonly feed?: BoundaryFeed | undefined }>
}

export interface FieldOptions {
  readonly alarmIds: ReadonlyArray<string>
  /** The property table every split node reads (loadPropertyTable(), once per caller; SE-27). */
  readonly propertyTable: PropertyTable
  /** A field checkpoint to continue from (Field.checkpoint()). */
  readonly start?: FieldCheckpoint | undefined
  /** Model fidelity (plan-RC-03). Omitted: the F0 path, unchanged. F2 is refused here: an F2 field compiles through
   * `fieldFromConnectedPlatforms` (case-RC-47). */
  readonly fidelity?: Fidelity | undefined
  /** F1 only: component flows added to the fed port's rate, and their steps on the scan grid (rc03Surge). */
  readonly boundary?: { readonly source: BoundarySource; readonly steps: ReadonlyArray<Extract<KernelEvent, { kind: 'boundary-step' }>> } | undefined
  /** F1 only: RK4 steps per scan, 1 unless `run-case --substeps 2` (the convergence diagnostic). */
  readonly substeps?: number | undefined
}

const portOf = ({ portId, kind, usedInS1 }: PortState) => ({ portId, kind, usedInS1 })

/** The F1 subsystem of a train fed at its entry vessel: 20VA001's inventory from the hot reference, its CA loops, their
 * valves and the vessel's level alarms plus `alarmIds`; the fed rate plus `options.boundary`. */
const f1Train = (base: { readonly plantId: string; readonly ports: ReadonlyArray<PortState>; readonly train: Train; readonly inputs: TrainInputs; readonly entryScale: number }, options: FieldOptions) => {
  const { train, inputs } = base
  const volumeId = train.entry.to
  if (op01SHpSeparator.get('vesselTag') !== volumeId) throw new Error(`unsupported: no vessel block with level loops for ${volumeId} at F1-RC03`)
  const fence = op01SHpSeparator.meta.fence
  const logic = logicInputsAt(train.fieldLifePoint)
  const loops = logic.levelLoops(fence).map(element => levelLoop(element, bindingOf(String(element.controlledVariableTag), String(element.setPointRef)).variableId))
  const valveTags = loops.flatMap(loop => loop.legs.map(leg => leg.valveTag))
  const node = one(train.nodes, item => item.id === volumeId, `train node ${volumeId}`)
  const gasOutlet = one(inputs.streams, s => s.streamId === one(node.outlets, o => o.gas, `gas outlet of ${volumeId}`).streamId, `gas outlet stream of ${volumeId}`)
  const element = one(inputs.equipment, e => e.tag === volumeId, `hot-reference element ${volumeId}`) as unknown as Readonly<Record<string, unknown>>
  const level = (key: string): number => {
    if (typeof element[key] !== 'number') throw new Error(`unsupported: op01-hot-reference#equipment[tag=${volumeId}].${key} is absent at ${train.fieldLifePoint}`)
    return element[key]
  }
  const fed = Float64Array.from(train.entry.moleFraction, x => x * base.entryScale)
  return createF1TrainSubsystem({
    ...base, logic, loops, grid: options.propertyTable.layout.grid, scanOrder: processControlScanOrderAtPin(), scanPeriod_s: controlNodeScanPeriodAtPin(), substeps: options.substeps ?? 1,
    layout: f1StateLayout([{ volumeId, partition: true }], train.components.length, valveTags),
    vessel: { face: node, geometry: vesselGeometry(volumeId), temperature_K: gasOutlet.temperature_K, levels_m: { level: level('liquidLevel_m'), interfaceLevel: level('interfaceLevel_m'), oilBayLevel: level('oilBayLevel_m') }, feed_mol_per_mol: train.entry.moleFraction },
    valves: valveTags.map(tag => heldDropValve(volumeId, tag, train.fieldLifePoint, options.propertyTable)),
    alarms: [...new Set([...options.alarmIds, ...logic.levelAlarms(fence).map(record => record.alarmId)])].map(logic.alarm),
    boundary: options.boundary === undefined ? () => fed : t_s => fed.map((v, i) => v + options.boundary!.source(t_s)[i]!),
  })
}

// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const fieldFromPlatforms = (platforms: ReadonlyArray<PlatformInstance>, options: FieldOptions): Field => {
  if (options.fidelity === 'F2') return unsupported('case-RC-47 (field)', 'an F2 field from fieldFromPlatforms (F2 compiles through fieldFromConnectedPlatforms)')
  const f1 = options.fidelity === 'F1'
  if (!f1 && (options.boundary !== undefined || options.substeps !== undefined)) throw new Error('unsupported at F0: a boundary source and substeps need F1 inventories')
  const subnetworks = platforms.map(platform => {
    if (platform.process === 'none') return createIdleSubsystem(platform.plantId, platform.ports.map(portOf))
    if (platform.process !== 's1-train') return unsupported('case-RC-47 (field)', `process ${String(platform.process)} of ${platform.plantId} at F0/F1`)
    // The one-fed-port rule of the S1 train (owner decision 1): its own-entry port is the train's only boundary feed.
    const entries = platform.ports.filter(port => port.usedInS1 && port.feed !== undefined)
    if (entries.length !== 1) throw new Error(`unsupported: ${platform.plantId} needs exactly one fed inlet port in S1, found ${entries.length}`)
    const feed = entries[0]!.feed!
    const inputs = trainInputsAt(feed.streamId, feed.fieldLifePoint, options.propertyTable)
    const train = assembleTrain(inputs)
    const stream = one(inputs.streams, item => item.streamId === feed.streamId, `boundary stream ${feed.streamId} at ${feed.fieldLifePoint}`)
    const molarFlow = feed.rate === 'hot-reference'
      ? molarFlowOf(stream.massFlow_kg_per_s, stream.moleFraction_mol_per_mol, molarMassesAtPin())
      : feed.rate.molarFlow_mol_per_s
    const start = options.start?.subsystems[platform.plantId]
    if (options.start !== undefined && start === undefined) throw new Error(`unsupported: the checkpoint lacks platform ${platform.plantId}`)
    const ports = platform.ports.map(port => (port === entries[0] ? { ...portOf(port), at: { kind: 'node' as const, id: train.entry.to } } : portOf(port)))
    const entryScale = molarFlow / stream.moleFraction_mol_per_mol.reduce((sum, x) => sum + x, 0)
    if (f1) return f1Train({ plantId: platform.plantId, ports, train, inputs, entryScale }, options)
    return createTrainSubsystem({ plantId: platform.plantId, ports, train, logic: logicInputsAt(feed.fieldLifePoint), alarmIds: options.alarmIds, entryScale, start })
  })
  const scanPeriod_s = controlNodeScanPeriodAtPin()
  const integrator = f1 ? createScanRk4Integrator({ scanPeriod_s, substeps: options.substeps ?? 1, boundarySteps: options.boundary?.steps ?? [] }) : createScanGridIntegrator(scanPeriod_s)
  const properties = { tableId: options.propertyTable.id, tableSha256: options.propertyTable.sha256, kset: 'table-per-state' as const }
  return createField(subnetworks, [], { integrator, properties, start: options.start })
}

// ---- S2 (F2) compile (SE, xbuild 2026-12-12-s2; body in case-RC-47) ---------------------------------------------
/** A compiled connection item as the kernel needs it: a physics item becomes the line subsystem; a declared item
 * (`physicsInS2` false) compiles to nothing in the network (the fibre's signal is a logic link, RC-14). */
export interface ConnectionInstance {
  readonly itemId: string
  readonly connectionKind: 'multiphase-pipeline' | 'water-injection-line' | 'chemical-umbilical' | 'power-and-fibre-cable'
  readonly from: { readonly plantId: string; readonly portIds: ReadonlyArray<string> }
  readonly to: { readonly plantId: string; readonly portIds: ReadonlyArray<string> }
  readonly physicsInS2: boolean
  /** Resolved (block references read, derived fields from their sources); present only for a physics item. */
  readonly line?: LineParameters | undefined
}

export interface ConnectedFieldOptions {
  readonly alarmIds: ReadonlyArray<string>
  /** The S2 table every face reads (RF-1 reads only the S2 receipt, AR-11 in S2), loaded once per caller. */
  readonly propertyTable: PropertyTableS2
  /** `op01-field-hot-reference` point the start is solved at (rf1, or an RC-48 to RC-50 point). */
  readonly pointId: string
  /** The line's cell grid, `lineClosureInputs.cells` (D2-09; the doubling diagnostic is parked, REL), and the
   * numerical settings plan-RC-47 names. */
  readonly cells: LineClosureInputs['cells']
  readonly integrator: Bdf2Options
  readonly start: DampedNewtonSettings
  readonly flash: FlashSettings
  /** A template case's producer count (RC-48, RC-49); RF-1's otherwise. */
  readonly producers?: number | undefined
  /** Held drops of the valves that discharge to a boundary with no stated pressure (W-17, W2-18): a lead ruling; absent, they raise. */
  readonly boundaryOutletDrop?: BoundaryOutletDrop | undefined
  /** A test double for the producers' choke curve properties (wellCurveProps at init); absent: computed. */
  readonly wellCurve?: ReadonlyArray<ChokeCurveProps> | undefined
  /** A test double for the end links' HEM critical-ratio search at init; absent: choke.ts `hemCriticalRatio`. */
  readonly criticalRatio?: F2Context['criticalRatio']
}

/** The site values the line reads that no block carries at the pin: `op01-site-seabed` is not generated (codegen, LB).
 * Absent is absent: without them the mapping raises; a test passes a double. */
export interface SiteSeabed { readonly seabedTemperatureOperating_K: number }

/** NUM-03: a connection item (its references read to values, `fieldConnectionOf`) as the kernel's instance. The line's
 * end depths and topsides elevations come from each riser's `verticalHeight_m` (as `op01-c-multiphase-pipeline#risers`
 * names it) split at the riser top of `#rf1Profile`; wall roughness `#rf1WallRoughness_m`; spools `lineClosureInputs`. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const connectionInstanceOf = (item: { readonly itemId: string; readonly connectionKind: string; readonly from: { readonly plantId: string; readonly portId: string | readonly [string, string] }; readonly to: { readonly plantId: string; readonly portId: string | readonly [string, string] }; readonly parameters: Readonly<Record<string, unknown>> }, site: SiteSeabed | undefined): ConnectionInstance => {
  const kind = one(op01ConnectionItems.get('connectionKinds'), k => k.connectionKind === item.connectionKind, `op01-connection-items#connectionKinds[connectionKind=${item.connectionKind}]`)
  const ends = (e: typeof item.from) => ({ plantId: e.plantId, portIds: typeof e.portId === 'string' ? [e.portId] : [...e.portId] })
  const base = { itemId: item.itemId, connectionKind: kind.connectionKind as ConnectionInstance['connectionKind'], from: ends(item.from), to: ends(item.to), physicsInS2: kind.physicsInS2 }
  if (!kind.physicsInS2) return base
  const number = (name: string) => (typeof item.parameters[name] === 'number' ? item.parameters[name] : unsupported('a CR on the item', `${item.itemId}.${name} (absent)`))
  if (site === undefined) return unsupported('codegen (op01-site-seabed is not a block at the pin)', `the sea temperature of ${item.itemId} (op01-site-seabed#seabedTemperatureOperating_K, OE-16)`)
  const profile = op01CMultiphasePipeline.get('rf1Profile') as ReadonlyArray<{ readonly z_m: number; readonly label: string }>
  const risers = (item.parameters.risers as ReadonlyArray<{ readonly end: string; readonly riserType: string; readonly verticalHeight_m: number }>).map(r => {
    const end = item.from.plantId.endsWith(r.end) ? 'from' as const : item.to.plantId.endsWith(r.end) ? 'to' as const : unsupported('a CR on the item', `riser end ${r.end} of ${item.itemId}`)
    const top = one(profile, v => v.label === `${r.end}-riser-top`, `op01-c-multiphase-pipeline#rf1Profile[label=${r.end}-riser-top]`).z_m
    return { end, riserType: r.riserType, topsidesElevation_m: top, waterDepth_m: r.verticalHeight_m - top }
  })
  const depth = (end: 'from' | 'to') => one(risers, r => r.end === end, `${item.itemId} riser at ${end}`).waterDepth_m
  const spool = lineClosureInputs.topsidesSpool_m
  return { ...base, line: {
    itemId: op01CMultiphasePipeline.get('pressureVolumeId'), routeLength_m: number('routeLength_m'), innerDiameter_m: number('innerDiameter_m'), wallRoughness_m: op01CMultiphasePipeline.get('rf1WallRoughness_m'),
    overallHeatTransferCoefficient_W_per_m2_K: number('overallHeatTransferCoefficient_W_per_m2_K'), seaTemperature_K: site.seabedTemperatureOperating_K,
    fromEndWaterDepth_m: depth('from'), toEndWaterDepth_m: depth('to'), risers: risers.map(({ end, riserType, topsidesElevation_m }) => ({ end, riserType, topsidesElevation_m })), spoolLength_m: { from: spool.carlGustaf, to: spool.silvia },
  } }
}

/** RF-1 at F2: Carl-Gustaf (wells, chokes, manifold) and Silvia (slug catcher, HX-6, 20VA002 at F2, the F0 train)
 * joined by the line. A port that a physics connection uses must carry no `feed` (no rate source at a platform edge).
 * Carl-Gustaf is the platform at a physics item's `from` end, Silvia at its `to` end; the producers are
 * `producers` (op01-rf1-s2#carlGustafInstance.parameters.producers_count unless a template case holds another);
 * Silvia's own feed is at op01-rf1-s2#silviaInstance's point (the S1 port feed names S1's). No alarms (REL). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const fieldFromConnectedPlatforms = (platforms: ReadonlyArray<PlatformInstance>, connections: ReadonlyArray<ConnectionInstance>, options: ConnectedFieldOptions): ConnectedField => {
  if (options.alarmIds.length > 0) return unsupported('case-RC-52 (F2 alarms)', `alarms ${options.alarmIds.join(', ')} at F2 (REL: no alarms in RC-47)`)
  const physics = connections.filter(c => c.physicsInS2)
  if (physics.length !== 1 || physics[0]!.connectionKind !== 'multiphase-pipeline' || physics[0]!.line === undefined || physics[0]!.from.portIds.length !== 1 || physics[0]!.to.portIds.length !== 1) return unsupported('a later case', `${physics.length} physics connections (RF-1 has one multiphase line)`)
  const item = physics[0]!, line = item.line!
  const plant = (id: string) => one(platforms, p => p.plantId === id, `platform ${id}`)
  const [cg, silvia] = [plant(item.from.plantId), plant(item.to.plantId)]
  for (const [p, port] of [[cg, item.from.portIds[0]!], [silvia, item.to.portIds[0]!]] as const) if (p.ports.find(q => q.portId === port)?.feed !== undefined) return unsupported('no case (templates/parameters-and-ports.md#what-crossing-a-port-means)', `a pressure-or-rate exchange at a platform edge: ${p.plantId}/${port} is fed and ${item.itemId} uses it`)
  const own = silvia.ports.filter(p => p.feed !== undefined)
  if (own.length !== 1 || silvia.process !== 's1-train' || cg.process !== 'none') return unsupported('a later case', `${silvia.plantId} with ${own.length} fed ports (${silvia.process}), ${cg.plantId} (${cg.process})`)
  const feed = { streamId: own[0]!.feed!.streamId, fieldLifePoint: op01Rf1S2.get('silviaInstance').operatingPoint.fieldLifePoint }
  const producers = options.producers ?? op01Rf1S2.get('carlGustafInstance').parameters.producers_count
  const table = options.propertyTable, silviaFeed = silviaFeedAt(feed, options.pointId, table)
  const context = { table, pointId: options.pointId, flash: options.flash, criticalRatio: options.criticalRatio, scales: f2Scales(table, options.pointId, producers, silviaFeed) }
  const ports = (p: PlatformInstance) => p.ports.map(port => ({ ...portOf(port), ...(port.feed === undefined ? {} : { at: { kind: 'node' as const, id: silviaFeed.node } }) }))
  const carlGustaf = createCarlGustafF2({ plantId: cg.plantId, ports: ports(cg), producers, curve: options.wellCurve }, context)
  const hub = createSilviaF2({ plantId: silvia.plantId, ports: ports(silvia), inletPortId: item.to.portIds[0]!, feed, boundaryOutletDrop: options.boundaryOutletDrop }, context)
  const lineF2 = createLineF2({ itemId: item.itemId, from: { plantId: cg.plantId, portId: item.from.portIds[0]! }, to: { plantId: silvia.plantId, portId: item.to.portIds[0]! }, line, cells: options.cells,
    volumes: { from: 'OP01.CG.production-manifold', to: 'OP01.S.20VA005' }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' } }, context)
  return createConnectedField([carlGustaf, hub], [lineF2], { integrator: createBdf2Integrator(options.integrator), properties: { tableId: table.id, tableSha256: table.sha256, kset: 'table-per-state' }, pointId: options.pointId, start: options.start })
}
