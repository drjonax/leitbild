// Internal edges of a subnetwork (NUM): a flow drawn from an outlet stream and returned into a node, its rate set by a
// flow source. F0 has one source, `imposed` (owner Q7: no valve law without a density, W-06); an F1 valve source is
// another kind of the same union, read by the same solve. The S1 edges are the recycles of the field-life points.
import { one } from '../../../blocks/reader.ts'
import type { StateKSet } from '../../properties/k-table.ts'
import { molarFlowOf } from '../../properties/molar-mass.ts'
import { splitToOutlets } from '../../properties/node-split.ts'
import type { TrainInputs } from '../inputs.ts'
import type { TrainEntry } from './boundary.ts'
import type { Train } from './topology.ts'

/** What sets an edge's total molar flow. `imposed`: a fixed total, mol/s; the composition is the tap's. */
export type FlowSource = { readonly kind: 'imposed'; readonly rate_mol_per_s: number }
/** `from`: the outlet stream the edge draws from; `to`: the node it returns into. `id` is its stream id. */
export interface InternalEdge {
  readonly id: string
  readonly valveTag: string
  readonly from: string
  readonly to: string
  readonly flow: FlowSource
}
const outletOf = (inputs: TrainInputs, tag: string, gas: boolean): string =>
  one(inputs.streams, stream => stream.tag === tag && (stream.vapourFraction_mol_per_mol === 1) === gas, `${gas ? 'gas' : 'liquid'} outlet of ${tag} at ${inputs.fieldLifePoint}`).streamId

/** A machine's recycle (machines pass moles through at F0) draws its scrubber's gas and returns through the stage's
 * `recycleReturnTo` cooler into the scrubber that cooler feeds; a minimum-flow valve draws its return stage's liquid and
 * returns into that vessel. A valve neither names raises. */
const route = (inputs: TrainInputs, valveTag: string): { from: string; to: string } => {
  const machine = inputs.machineRecycles.find(item => item.recycleValveTag === valveTag)
  if (machine !== undefined) {
    const stage = one(inputs.trainArrangement, item => item.stageId === machine.stageId, `trainArrangement stage ${machine.stageId}`)
    const back = one(inputs.trainArrangement, item => stage.recycleReturnTo !== undefined && [item.recycleCoolerTag, item.suctionCoolerTag].includes(stage.recycleReturnTo), `stage whose cooler is ${stage.recycleReturnTo} (recycle of ${valveTag})`)
    return { from: outletOf(inputs, stage.suctionScrubberTag, true), to: back.suctionScrubberTag }
  }
  if (!inputs.minimumFlowValveTags.includes(valveTag)) throw new Error(`unsupported: recycle valve ${valveTag} is routed by no machine of op01-s-anti-surge and no minimum-flow loop`)
  const stage = one(inputs.stages, item => item.stageId === inputs.minimumFlowReturnStage, `separation stage ${inputs.minimumFlowReturnStage}`)
  return { from: outletOf(inputs, stage.vesselTag, false), to: stage.vesselTag }
}
/** The recycle streams of the point (the hot-reference streams of a recycle valve) as imposed edges: total molar flow
 * from the stream's mass flow through the molar masses at its hot-reference composition. */
// spec: model/hot-reference.md#continuous-recycle-at-early-and-late-life
export const recycleEdges = (inputs: TrainInputs): ReadonlyArray<InternalEdge> =>
  inputs.streams.filter(stream => inputs.recycleValveTags.includes(stream.tag)).map(stream => ({
    id: stream.streamId,
    valveTag: stream.tag,
    ...route(inputs, stream.tag),
    flow: { kind: 'imposed', rate_mol_per_s: molarFlowOf(stream.massFlow_kg_per_s, stream.moleFraction_mol_per_mol, inputs.molarMass_kg_per_mol) },
  }))
/** An edge's component flows, mol/s, at the current iterate of its tap: `imposed` takes the tap's composition at the
 * fixed total. A tap carrying nothing yet (before its node first splits) passes nothing at this iterate. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const edgeFlow = (edge: InternalEdge, tap: Float64Array): Float64Array => {
  const flow = new Float64Array(tap.length)
  let total = 0
  for (let i = 0; i < tap.length; i++) total += tap[i]!
  if (total > 0) for (let i = 0; i < tap.length; i++) flow[i] = (tap[i]! * edge.flow.rate_mol_per_s) / total
  return flow
}

/** The flows between a train's nodes at the sweeps' current iterate `streams` (kept by the caller): what is left of a
 * stream after the edges that draw on it (an edge draws once it has fed its node), and a node's split of its feed. What reaches each
 * node and leaves each stream is listed once: a solve reads it some hundreds of times. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const trainFlows = (train: Train, entries: ReadonlyArray<TrainEntry>, streams: ReadonlyMap<string, Float64Array>) => {
  const nc = train.components.length, fed = new Set<string>()
  const tapsOf = new Map([...streams.keys()].map(id => [id, train.edges.filter(edge => edge.from === id)] as const))
  const intoOf = new Map(train.nodes.map(({ id }) => [id, {
    entries: entries.filter(e => e.to === id), edges: train.edges.filter(edge => edge.to === id),
    streams: train.nodes.flatMap(other => other.outlets.filter(outlet => outlet.to.kind === 'node' && outlet.to.id === id).map(outlet => outlet.streamId)),
  }] as const))
  const forward = (id: string): Float64Array => {
    let passed = streams.get(id)!
    for (const edge of tapsOf.get(id)!) {
      if (!fed.has(edge.id)) continue
      const drawn = edgeFlow(edge, streams.get(id)!), next = new Float64Array(nc)
      for (let i = 0; i < nc; i++) next[i] = passed[i]! - drawn[i]!
      passed = next
    }
    return passed
  }
  const feedOf = (id: string): Float64Array => {
    const feed = new Float64Array(nc), into = intoOf.get(id)!
    const add = (flow: Float64Array) => { for (let i = 0; i < nc; i++) feed[i]! += flow[i]! }
    for (const e of into.entries) add(e.component_mol_per_s)
    for (const edge of into.edges) { const flow = edgeFlow(edge, streams.get(edge.from)!); add(flow); if (flow.some(v => v > 0)) fed.add(edge.id) }
    for (const streamId of into.streams) add(forward(streamId))
    return feed
  }
  // A node's split is a pure function of its feed (its K-set is held): a feed that has not moved since the last sweep
  // keeps it.
  const splits = new Map<string, { readonly feed: Float64Array; readonly moles: ReadonlyArray<Float64Array> }>()
  const splitOf = (node: Train['nodes'][number], kset: StateKSet): ReadonlyArray<Float64Array> => {
    const feed = feedOf(node.id), known = splits.get(node.id)
    if (known !== undefined && known.feed.every((v, i) => Object.is(v, feed[i]))) return known.moles
    const { moles } = splitToOutlets(feed, { volumeId: node.id, kset, outletPhases: node.outletPhases })
    splits.set(node.id, { feed, moles })
    return moles
  }
  return { forward, splitOf }
}
