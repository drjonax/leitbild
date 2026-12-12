// The F0 train with several entries and boundary nodes (NUM, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2,
// split out of train/ per REL plan-rc47). The Silvia train beyond 20VA002 stays F0 (Q2): split nodes at held p, T as
// S1 (train/topology.ts, train/solve.ts unchanged), entered by (i) the Silvia boundary stream into 20VA001, (ii)
// 20VA002's gas, oil and water outflows at the F0 network's held downstream pressure, and (iii) 20PV5001's gas into
// 27VG001; the streams routed to `OP01.S.20VA002` leave as `f0-to-f2` crossings. Each held-T node carries its implied
// heat, so the silvia-train energy closes by construction (logged as `f0HeldTemperatureHeat_W`). Faces come from an
// injected provider (the S2 face at RF-1, D2-11). A boundary node fed by an entry (27VG001) stays an F0 node and its
// entry is the crossing; one fed by none (20VA002, an F2 inventory) leaves the network, and what is routed to it
// crosses back. At F0 machines and coolers pass moles through: their work and duty are inside the held-T heat of the
// node they feed, so `machineWork_W` and `coolerDuty_W` are 0 here and the segment's W + Q is the sum of the heats.
import { boundaryLimitedReasons, type F0BoundaryCrossing, type F0BoundaryVolumeId, type InventoryFlow } from '../../inventory/f2-types.ts'
import type { PropertyFace } from '../../properties/face.ts'
import { splitToOutlets } from '../../properties/node-split.ts'
import { stateAtPT } from '../../properties/uv.ts'
import { ValidityEvent } from '../../properties/validity.ts'
import { edgeFlow } from './edges.ts'
import type { Train } from './topology.ts'

/** One entry into the F0 train: component flows, mol/s, and their enthalpy flow, W, into node `to`. */
export interface TrainEntry {
  readonly streamId: string
  readonly to: string
  readonly component_mol_per_s: Float64Array
  readonly enthalpy_W: number
}

/** The F0 solve with its boundary nodes: crossings back to F2, the held-T heat per node, machine work and cooler duty
 * (explicit energy terms of the silvia-train segment), and (NUM addition) what leaves the field at the train's own
 * boundaries (export gas, oil, produced water), which the field closure counts as out. */
export interface F0Solution {
  readonly crossings: ReadonlyArray<F0BoundaryCrossing>
  readonly heldTemperatureHeat_W: ReadonlyArray<{ readonly nodeId: string; readonly W: number }>
  readonly machineWork_W: number
  readonly coolerDuty_W: number
  readonly boundaryOutflows: ReadonlyArray<{ readonly target: string; readonly flow: InventoryFlow }>
}

/** The face provider the F0 nodes read (the S2 face per volume at RF-1; the S1 adapter is untouched); with a
 * `streamId`, the face that outlet stream is read on (D2-28). */
export type TrainFaceProvider = (volumeId: string, streamId?: string) => PropertyFace
/** Each F0 node's held (p, T) at the point (NUM addition: the train's S1 nodes do not carry it). */
export type HeldState = (nodeId: string) => { readonly pressure_Pa: number; readonly temperature_K: number }

const qualified = (id: string): string => (id.startsWith('OP01.') ? id : `OP01.S.${id}`)

/** F0 train solved with several entries; nodes in `boundaries` are external (their inflows leave as crossings). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: systems/separation/train-overview.md#topology-and-interfaces
// spec: systems/gas-compression/train-overview.md#topology-and-interfaces
export const solveF0WithBoundaries = (train: Train, entries: ReadonlyArray<TrainEntry>, boundaries: ReadonlyArray<F0BoundaryVolumeId>, faces: TrainFaceProvider, held: HeldState): F0Solution => {
  const nc = train.components.length
  const kept = boundaries.filter(b => entries.some(e => qualified(e.to) === b))
  const removed = boundaries.filter(b => !kept.includes(b) && train.nodes.some(node => qualified(node.id) === b))
  if (removed.length > 1 || boundaries.some(b => !kept.includes(b) && !removed.includes(b))) throw new Error(`unsupported: boundary nodes ${boundaries.join(', ')} (one F2 inventory and entry-fed F0 nodes)`)
  const nodes = train.nodes.filter(node => !removed.includes(qualified(node.id) as F0BoundaryVolumeId)).map(node => {
    const state = held(node.id), face = faces(qualified(node.id))
    return { node, state, face, kset: face.ksetAt(state.pressure_Pa, state.temperature_K) }
  })
  const streams = new Map(train.nodes.flatMap(node => node.outlets.map(outlet => [outlet.streamId, new Float64Array(nc)] as const)))
  const scale = entries.reduce((sum, e) => sum + e.component_mol_per_s.reduce((a, b) => a + b, 0), 0)
  const fed = new Set<string>()
  const forward = (id: string): Float64Array => train.edges.filter(edge => edge.from === id && fed.has(edge.id)).reduce((passed, edge) => passed.map((v, i) => v - edgeFlow(edge, streams.get(id)!)[i]!), streams.get(id)!)
  const feedOf = (id: string): Float64Array => {
    const feed = new Float64Array(nc)
    for (const e of entries) if (e.to === id) e.component_mol_per_s.forEach((v, i) => { feed[i]! += v })
    for (const edge of train.edges) if (edge.to === id) edgeFlow(edge, streams.get(edge.from)!).forEach((v, i) => { feed[i]! += v; if (v > 0) fed.add(edge.id) })
    for (const other of train.nodes) for (const outlet of other.outlets) if (outlet.to.kind === 'node' && outlet.to.id === id) forward(outlet.streamId).forEach((v, i) => { feed[i]! += v })
    return feed
  }
  const maxSweeps = 4 * train.nodes.length * nc // xbuild:literal bound on substitution sweeps (4 per node and component), as solve.ts
  let sweeps = 0
  for (let change = Infinity, last = Infinity; ; sweeps++) {
    if (sweeps >= maxSweeps) throw new ValidityEvent('network-not-converged', `the F0 network with boundaries did not reach a fixed point in ${maxSweeps} sweeps`)
    change = 0
    for (const { node, kset } of nodes) {
      const split = splitToOutlets(feedOf(node.id), { volumeId: node.id, kset, outletPhases: node.outletPhases })
      node.outlets.forEach((outlet, j) => { split.moles[j]!.forEach((v, i) => { change = Math.max(change, Math.abs(v - streams.get(outlet.streamId)![i]!)) }); streams.set(outlet.streamId, Float64Array.from(split.moles[j]!)) })
    }
    const rate = Math.min(change / last, 1)
    last = change
    if (change <= Math.sqrt(Number.EPSILON) * scale * (1 - rate)) break
  }
  // Enthalpy of each node's outlets at its held state; the node's held-T heat is out − in.
  const H = new Map<string, number>()
  for (const { node, state } of nodes) for (const outlet of node.outlets) H.set(outlet.streamId, stateAtPT(faces(qualified(node.id), outlet.streamId), streams.get(outlet.streamId)!, state.pressure_Pa, state.temperature_K, false).H_J)
  const share = (id: string, flow: Float64Array) => { const all = streams.get(id)!.reduce((a, b) => a + b, 0); return all > 0 ? (H.get(id)! * flow.reduce((a, b) => a + b, 0)) / all : 0 }
  const heldTemperatureHeat_W = nodes.map(({ node }) => {
    let inflow = entries.filter(e => e.to === node.id).reduce((sum, e) => sum + e.enthalpy_W, 0)
    for (const edge of train.edges) if (edge.to === node.id) inflow += share(edge.from, edgeFlow(edge, streams.get(edge.from)!))
    for (const other of train.nodes) for (const outlet of other.outlets) if (outlet.to.kind === 'node' && outlet.to.id === node.id) inflow += share(outlet.streamId, forward(outlet.streamId))
    return { nodeId: node.id, W: node.outlets.reduce((sum, outlet) => sum + H.get(outlet.streamId)!, 0) - inflow }
  })
  const leaving = (target: (to: { kind: string; id: string }) => boolean) => train.nodes.flatMap(node => removed.includes(qualified(node.id) as F0BoundaryVolumeId) ? [] : node.outlets.filter(outlet => target(outlet.to)).map(outlet => {
    const flow = forward(outlet.streamId)
    return { outlet, flow: { component_mol_per_s: flow, enthalpy_W: share(outlet.streamId, flow) } }
  }))
  const toRemoved = (to: { kind: string; id: string }) => to.kind === 'node' && removed.includes(qualified(to.id) as F0BoundaryVolumeId)
  const crossings: F0BoundaryCrossing[] = [
    ...entries.filter(e => e.streamId !== train.entry.streamId).map(e => ({ volumeId: (kept.find(b => b === qualified(e.to)) ?? removed[0]!) as F0BoundaryVolumeId, streamId: e.streamId, direction: 'f2-to-f0' as const, flow: { component_mol_per_s: e.component_mol_per_s, enthalpy_W: e.enthalpy_W } })),
    ...leaving(toRemoved).map(({ outlet, flow }) => ({ volumeId: removed[0]!, streamId: outlet.streamId, direction: 'f0-to-f2' as const, flow })),
  ]
  if (crossings.some(c => boundaryLimitedReasons[c.volumeId] === undefined)) throw new Error('unsupported: a crossing at a node with no boundary-limited reason')
  const nodeIds = new Set(train.nodes.map(node => node.id))
  const boundaryOutflows = [...leaving(to => to.kind === 'boundary').map(({ outlet, flow }) => ({ target: outlet.to.id, flow })),
    ...entries.filter(e => !nodeIds.has(e.to)).map(e => ({ target: e.to, flow: { component_mol_per_s: e.component_mol_per_s, enthalpy_W: e.enthalpy_W } }))]
  return { crossings, heldTemperatureHeat_W, machineWork_W: 0, coolerDuty_W: 0, boundaryOutflows }
}
