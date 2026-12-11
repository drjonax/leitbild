// The S1 train as split nodes and their routes (NUM), assembled from the blocks at the pin.
// F0 (D-17): every vessel and scrubber is a zero-holdup split node whose K-value set is the S1 table's on its family's
// face at its hot-reference outlets' (p, T); headers, coolers, machines and the booster pump pass moles through unchanged.
import type { TablePhase } from '../../properties/table-reader.ts'
import { one } from '../../../blocks/reader.ts'
import { liquidRoutes, routeOutlets, volumeFace, type OutletRoute, type VolumeFace } from '../../properties/node-split.ts'
import { recycleEdges, type InternalEdge } from './edges.ts'
import type { TrainInputs } from '../inputs.ts'

export type Target = { readonly kind: 'node'; readonly id: string } | { readonly kind: 'boundary'; readonly id: string }
export interface Outlet {
  readonly streamId: string
  readonly gas: boolean
  readonly to: Target
}
export type SystemId = 'separation' | 'gas-compression'

/** A vessel or scrubber: its property face (volumeId, family, ksetAt, the cached F0 kset) and its outlets. */
export interface SplitNode extends VolumeFace {
  readonly id: string
  readonly system: SystemId
  readonly outlets: ReadonlyArray<Outlet>
  /** Per outlet, in `outlets` order, the table phases its route takes. */
  readonly outletPhases: ReadonlyArray<ReadonlyArray<TablePhase>>
}
export interface Train {
  readonly components: ReadonlyArray<string>
  readonly fieldLifePoint: string
  readonly entry: { readonly streamId: string; readonly moleFraction: ReadonlyArray<number>; readonly to: string }
  readonly nodes: ReadonlyArray<SplitNode>
  /** Internal edges (the recycles), each drawn from a node's outlet and returned into a node. */
  readonly edges: ReadonlyArray<InternalEdge>
}
/** Where a gas outlet name (`hp-gas`, `lp-gas`, a header id) leads: the scrubber of the stage that takes it. */
// spec: systems/gas-compression/train-overview.md#topology-and-interfaces
export const gasRoute = (inputs: TrainInputs, name: string): Target => {
  const header = inputs.headers.find(candidate => candidate.headerId === name || candidate.connects.includes(name))
  const keys = header === undefined ? [name] : [name, header.headerId]
  const stage = inputs.trainArrangement.find(candidate => candidate.suctionFrom.some(from => keys.includes(from)))
  if (stage !== undefined) return { kind: 'node', id: stage.suctionScrubberTag }
  if (header !== undefined && header.headerId === name) return { kind: 'boundary', id: name }
  throw new Error(`no stage or header takes gas outlet ${name}`)
}
const liquidRoute = (inputs: TrainInputs, to: string): Target =>
  inputs.stages.some(stage => stage.vesselTag === to) ? { kind: 'node', id: to } : { kind: 'boundary', id: to }
/** At F0 a shut recycle or minimum-flow valve passes nothing; an open one passes its recycle stream as an imposed
 * edge (a valve law needs a density no block gives at F0, W-06). Refused: an absent opening (not taken as shut), an
 * open valve without a recycle stream, a recycle stream at a shut valve. */
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const assertRecycleOpenings = (inputs: TrainInputs, edges: ReadonlyArray<InternalEdge>): void => {
  for (const tag of inputs.recycleValveTags) {
    const opening = one(inputs.equipment, item => item.tag === tag, `hot-reference element ${tag} at ${inputs.fieldLifePoint}`).valveOpening_fraction
    if (opening === undefined) throw new Error(`unsupported: ${tag} opening absent at ${inputs.fieldLifePoint}`)
    const imposed = edges.some(edge => edge.valveTag === tag)
    if ((opening > 0) !== imposed) throw new Error(`unsupported at F0: valve ${tag} at opening ${opening} ${imposed ? 'with' : 'without'} a recycle stream at ${inputs.fieldLifePoint}`)
  }
}
/** A split node on its family's face; its outlets are its block routes, each paired with the hot-reference outlet stream
 * that carries the route's phases; its F0 set is read at those streams' (p, T). */
const node = (inputs: TrainInputs, id: string, system: SystemId, routes: ReadonlyArray<OutletRoute<Target>>): SplitNode => {
  const streams = inputs.streams.filter(stream => stream.tag === id && stream.streamId !== inputs.entryStreamId)
  if (streams.length < 2) throw new Error(`vessel ${id} has ${streams.length} outlet streams at ${inputs.fieldLifePoint}`)
  const routed = routeOutlets(streams, routes)
  const outlets = streams.map((stream, k) => ({ streamId: stream.streamId, gas: routed[k]!.phases.includes('gas'), to: routed[k]!.to }))
  return { ...volumeFace(inputs.propertyTable, inputs.components, id, streams), id, system, outlets, outletPhases: routed.map(route => route.phases) }
}
/** Separators from the stage table (gasTo, oilTo, waterTo); scrubbers from the scrubber table (liquidTo) and the
 * train arrangement (gas to the stage's machine, then on to the header it discharges into). */
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const assembleTrain = (inputs: TrainInputs): Train => {
  const edges = recycleEdges(inputs)
  assertRecycleOpenings(inputs, edges)
  const separators = inputs.stages.map(stage => node(inputs, stage.vesselTag, 'separation', [
    ...(stage.gasTo === undefined ? [] : [{ phases: ['gas'] as ReadonlyArray<TablePhase>, to: gasRoute(inputs, stage.gasTo) }]),
    ...liquidRoutes(stage.oilTo === undefined ? undefined : liquidRoute(inputs, stage.oilTo), stage.waterTo === undefined ? undefined : liquidRoute(inputs, stage.waterTo)),
  ]))
  const scrubbers = inputs.trainArrangement.map(stage => {
    const scrubber = inputs.scrubbers.find(item => item.tag === stage.suctionScrubberTag)
    if (scrubber === undefined) throw new Error(`no scrubber element for ${stage.suctionScrubberTag}`)
    if (stage.dischargeTo.length !== 1) throw new Error(`unsupported: stage ${stage.stageId} discharges to ${stage.dischargeTo.length} headers`)
    return node(inputs, scrubber.tag, 'gas-compression', [{ phases: ['gas'], to: gasRoute(inputs, stage.dischargeTo[0]!) }, ...liquidRoutes(liquidRoute(inputs, scrubber.liquidTo), undefined)])
  })
  const entryStream = inputs.streams.find(stream => stream.streamId === inputs.entryStreamId)
  if (entryStream === undefined) throw new Error(`boundary stream ${inputs.entryStreamId} is not in the hot reference at ${inputs.fieldLifePoint}`)
  const nodes = [...separators, ...scrubbers]
  const bad = edges.find(edge => !nodes.some(item => item.id === edge.to) || !nodes.some(item => item.outlets.some(outlet => outlet.streamId === edge.from)))
  if (bad !== undefined) throw new Error(`unsupported: edge ${bad.id} draws from ${bad.from} into ${bad.to}, not a node outlet into a node`)
  const entry = { streamId: entryStream.streamId, moleFraction: entryStream.moleFraction_mol_per_mol, to: entryStream.tag }
  return { components: inputs.components, fieldLifePoint: inputs.fieldLifePoint, entry, nodes, edges }
}
