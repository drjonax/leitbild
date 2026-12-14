// The F0 train with several entries and boundary nodes (NUM, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2,
// split out of train/ per REL plan-rc47). The Silvia train beyond 20VA002 stays F0 (Q2): split nodes at held p, T as
// S1 (train/topology.ts, train/solve.ts unchanged), entered by (i) the Silvia boundary stream into 20VA001, (ii)
// 20VA002's gas, oil and water outflows at the F0 network's held downstream pressure, and (iii) 20PV5001's gas into
// 27VG001; the streams routed to `OP01.S.20VA002` leave as `f0-to-f2` crossings. Each held-T node carries its implied
// heat, so the silvia-train energy closes by construction (logged as `f0HeldTemperatureHeat_W`). Faces come from an
// injected provider (the S2 face at RF-1, D2-11). A boundary node fed by an entry (27VG001) stays an F0 node and its
// entry is the crossing; one fed by none (20VA002, an F2 inventory) leaves the network, and what is routed to it
// crosses back. At F0 machines and coolers pass moles through: their work and duty are inside the held-T heat of the
// node they feed, so neither is published (absent, never 0: SE-05) and the segment's W + Q is the sum of the heats.
import { boundaryLimitedReasons, type F0BoundaryCrossing, type F0BoundaryVolumeId, type InventoryFlow } from '../../inventory/f2-types.ts'
import type { PropertyFace } from '../../properties/face.ts'
import { splitToOutlets } from '../../properties/node-split.ts'
import { stateAtPT } from '../../properties/uv.ts'
import { ValidityEvent } from '../../properties/validity.ts'
import { edgeFlow } from './edges.ts'
import { sweepExtension } from './extrapolate.ts'
import type { Train } from './topology.ts'

/** One entry into the F0 train: component flows, mol/s, and their enthalpy flow, W, into node `to`. */
export interface TrainEntry {
  readonly streamId: string
  readonly to: string
  readonly component_mol_per_s: Float64Array
  readonly enthalpy_W: number
}

/** The F0 solve with its boundary nodes: crossings back to F2, the held-T heat (machine work and cooler duty inside it,
 * `lumped (D2-29)`: absent as terms of their own), and (NUM addition) what leaves the field at the train's own
 * boundaries (export gas, oil, produced water), which the field closure counts as out. */
export interface F0Solution {
  readonly crossings: ReadonlyArray<F0BoundaryCrossing>
  /** D2-29: one lumped held-T heat over the boundary streams (out − in), labelled boundary-limited. */
  readonly heldTemperatureHeat_W: ReadonlyArray<{ readonly nodeId: string; readonly W: number }>
  /** D2-29: the per-node implied-heat log; a node whose internal stream cannot be evaluated is marked, never dropped. */
  readonly heldTemperatureLog: ReadonlyArray<HeldHeatEntry>
  /** SE-05: machine work and cooler duty are not evaluated at F0; they are inside the held-T heat. */
  readonly workAndDuty: typeof lumpedWorkAndDuty
  readonly boundaryOutflows: ReadonlyArray<{ readonly target: string; readonly flow: InventoryFlow }>
}

/** One node of the implied-heat log (D2-29). */
export type HeldHeatEntry = { readonly nodeId: string; readonly W: number }
  | { readonly nodeId: string; readonly status: 'validity event, not evaluated'; readonly streamId: string; readonly reasonId: string; readonly detail: string; readonly pressure_Pa: number; readonly temperature_K: number }
/** SE-05's label for F0 machine work and cooler duty: absent, inside the held-T heat (D2-29). */
export const lumpedWorkAndDuty = 'lumped (D2-29)'
/** The lumped term's node id (D2-29). */
export const lumpedHeldHeat = 'lumped over the boundary streams (D2-29, boundary-limited)'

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
export const solveF0WithBoundaries = (train: Train, entries: ReadonlyArray<TrainEntry>, boundaries: ReadonlyArray<F0BoundaryVolumeId>, faces: TrainFaceProvider, held: HeldState, extend: typeof sweepExtension = sweepExtension): F0Solution => {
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
  const extension = extend(maxSweeps, streams) // fix-rc53-f0: past the bound, extrapolated (train/extrapolate.ts; `extend` a test seam)
  for (let change = Infinity, last = Infinity; ; sweeps++) {
    if (sweeps >= extension.bound) throw new ValidityEvent('network-not-converged', `the F0 network with boundaries did not reach a fixed point in ${maxSweeps} sweeps nor in ${maxSweeps} more with dominant-mode extrapolation`)
    change = 0, extension.start(sweeps)
    for (const { node, kset } of nodes) {
      const split = splitToOutlets(feedOf(node.id), { volumeId: node.id, kset, outletPhases: node.outletPhases })
      node.outlets.forEach((outlet, j) => { split.moles[j]!.forEach((v, i) => { change = Math.max(change, Math.abs(v - streams.get(outlet.streamId)![i]!)) }); streams.set(outlet.streamId, Float64Array.from(split.moles[j]!)) })
    }
    const rate = Math.min(change / last, 1)
    last = change
    // To round-off (numerics): converged where the change is at a few ulps of the scale, or where it no longer shrinks
    // once below √ε of it (the sweep's own noise floor).
    if (change <= 64 * Number.EPSILON * scale || (rate >= 1 && extension.mayStall() && change <= Math.sqrt(Number.EPSILON) * scale)) break // xbuild:literal numerical: 64 ulps
    if (extension.after(rate)) last = Infinity
  }
  // Enthalpy of each node's outlets at its held state. D2-29: an internal stream that cannot be evaluated is kept as its
  // event; a boundary stream or a crossing that reads it raises it (as before), the implied-heat log marks its node.
  const H = new Map<string, number | { readonly event: ValidityEvent; readonly pressure_Pa: number; readonly temperature_K: number }>()
  for (const { node, state } of nodes) for (const outlet of node.outlets) {
    try { H.set(outlet.streamId, stateAtPT(faces(qualified(node.id), outlet.streamId), streams.get(outlet.streamId)!, state.pressure_Pa, state.temperature_K, false).H_J) } catch (error) {
      if (!(error instanceof ValidityEvent)) throw error
      H.set(outlet.streamId, { event: error, ...state })
    }
  }
  const enthalpyOf = (id: string): number => { const h = H.get(id)!; if (typeof h !== 'number') throw h.event; return h }
  const share = (id: string, flow: Float64Array) => { const all = streams.get(id)!.reduce((a, b) => a + b, 0); return all > 0 ? (enthalpyOf(id) * flow.reduce((a, b) => a + b, 0)) / all : 0 }
  const heldTemperatureLog = nodes.map(({ node }): HeldHeatEntry => {
    const reads = [...node.outlets.map(o => o.streamId), ...train.edges.filter(e => e.to === node.id).map(e => e.from), ...train.nodes.flatMap(o => o.outlets.filter(x => x.to.kind === 'node' && x.to.id === node.id).map(x => x.streamId))]
    const failed = reads.find(id => typeof H.get(id) === 'object')
    if (failed !== undefined) { const f = H.get(failed) as Exclude<ReturnType<typeof H.get>, number | undefined>; return { nodeId: node.id, status: 'validity event, not evaluated', streamId: failed, reasonId: f.event.reasonId, detail: f.event.message, pressure_Pa: f.pressure_Pa, temperature_K: f.temperature_K } }
    let inflow = entries.filter(e => e.to === node.id).reduce((sum, e) => sum + e.enthalpy_W, 0)
    for (const edge of train.edges) if (edge.to === node.id) inflow += share(edge.from, edgeFlow(edge, streams.get(edge.from)!))
    for (const other of train.nodes) for (const outlet of other.outlets) if (outlet.to.kind === 'node' && outlet.to.id === node.id) inflow += share(outlet.streamId, forward(outlet.streamId))
    return { nodeId: node.id, W: node.outlets.reduce((sum, outlet) => sum + enthalpyOf(outlet.streamId), 0) - inflow }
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
  const sumH = (flows: ReadonlyArray<{ readonly flow: InventoryFlow }>) => flows.reduce((sum, f) => sum + f.flow.enthalpy_W, 0)
  const lumped = sumH(boundaryOutflows) + sumH(crossings.filter(c => c.direction === 'f0-to-f2')) - entries.reduce((sum, e) => sum + e.enthalpy_W, 0)
  return { crossings, heldTemperatureHeat_W: [{ nodeId: lumpedHeldHeat, W: lumped }], heldTemperatureLog, workAndDuty: lumpedWorkAndDuty, boundaryOutflows }
}
