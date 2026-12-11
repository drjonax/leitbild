// The F0 network solve (NUM): every split node takes the sum of the outlets routed to it, splits it online, and
// passes its outlets on; the returned scrubber liquids are the tear streams, iterated to a fixed point. An internal
// edge (a recycle) is drawn from an outlet at its flow source's rate and the tap's composition at the current iterate,
// and enters its return node's feed: machines carry it, only the outlet past its taps (forward) passes on.
// Flows are in mol/s: the entry is the boundary stream's mole fractions scaled by the port's rate source.
import { splitToOutlets } from '../../properties/node-split.ts'
import { ValidityEvent } from '../../properties/validity.ts'
import { edgeFlow } from './edges.ts'
import type { Train } from './topology.ts'

export interface NetworkFlows {
  /** Component flows per outlet stream id and per internal edge id, mol/s. An outlet's flow includes its taps. */
  readonly streams: ReadonlyMap<string, Float64Array>
  /** Component flows leaving at each boundary, mol/s. */
  readonly boundaries: ReadonlyMap<string, Float64Array>
  readonly entry: Float64Array
  readonly sweeps: number
  /** The edges whose flow the kernel imposed (source `imposed`): their ids in `streams` and the outlet they draw from. */
  readonly imposed: ReadonlyArray<{ readonly streamId: string; readonly drawnFrom: string }>
}
const tolerance = Math.sqrt(Number.EPSILON)
/** The nodes a source reaches along outlets and edges: the entry node if the entry carries flow, and each cut through
 * its outlets that carry flow. A node no source reaches takes no feed at the fixed point. */
const reached = (train: Train, entry: Float64Array, cuts?: ReadonlyMap<string, ReadonlyArray<Float64Array>>): ReadonlySet<string> => {
  const live = new Set<string>()
  const visit = (id: string): void => {
    if (live.has(id)) return
    live.add(id)
    const cut = cuts?.get(id)
    train.nodes.find(node => node.id === id)?.outlets.forEach((outlet, j) => {
      if (cut !== undefined && !cut[j]!.some(value => value > 0)) return
      if (outlet.to.kind === 'node') visit(outlet.to.id)
      for (const edge of train.edges) if (edge.from === outlet.streamId) visit(edge.to)
    })
  }
  for (const id of cuts?.keys() ?? []) visit(id)
  if (entry.some(value => value > 0)) visit(train.entry.to)
  return live
}
/** The steady component balance of each zero-holdup volume: what enters leaves by its phases. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
/** `entryScale` multiplies the entry stream's mole fractions into component flows, mol/s. `cuts` (F1): an inventory
 * node's outlet component flows, in its outlets' order, set by its subsystem; nothing may flow into a cut but the entry. */
export const solveNetwork = (train: Train, entryScale: number, previous?: NetworkFlows, cuts?: ReadonlyMap<string, ReadonlyArray<Float64Array>>): NetworkFlows => {
  const n = train.components.length
  const fedCut = [...cuts?.keys() ?? []].find(id => train.edges.some(edge => edge.to === id) || train.nodes.some(node => node.outlets.some(outlet => outlet.to.kind === 'node' && outlet.to.id === id)))
  if (fedCut !== undefined) throw new Error(`unsupported: ${fedCut} is an inventory fed by the train; only the boundary entry may feed a cut at F1-RC03`)
  const entry = Float64Array.from(train.entry.moleFraction, value => value * entryScale)
  const streams = new Map<string, Float64Array>()
  // A node no source reaches is zero-fed, a valid state: its outlets are zero, not a warm start's residue decaying
  // through the recycles (a split of such a residue need not converge), and it is not split.
  const live = reached(train, entry, cuts)
  for (const node of train.nodes) for (const outlet of node.outlets) streams.set(outlet.streamId, Float64Array.from((live.has(node.id) ? previous?.streams.get(outlet.streamId) : undefined) ?? new Float64Array(n)))
  const tapped = new Set(train.edges.map(edge => edge.from))
  // Edges whose return node has taken their flow (on a warm start, every edge whose tap carried flow): only those are drawn
  // from their tap. Drawing a recycle its return node has not yet taken sends negative component flows downstream.
  const fed = new Set(train.edges.filter(edge => previous?.streams.get(edge.from)?.some(value => value > 0)).map(edge => edge.id))
  const forward = (id: string): Float64Array => { // the outlet past its taps
    const flow = streams.get(id)!
    return tapped.has(id) ? train.edges.filter(edge => edge.from === id && fed.has(edge.id)).map(edge => edgeFlow(edge, flow)).reduce((passed, taken) => passed.map((value, i) => value - taken[i]!), flow) : flow
  }
  const maxSweeps = 4 * train.nodes.length * n // xbuild:literal bound on substitution sweeps (4 per node and component), not a plant value
  let sweeps = 0
  let last = Infinity
  for (; sweeps < maxSweeps; sweeps++) {
    let change = 0
    for (const node of train.nodes) {
      const cut = cuts?.get(node.id)
      if (cut !== undefined) {
        node.outlets.forEach((outlet, j) => { change = Math.max(change, ...cut[j]!.map((value, i) => Math.abs(value - streams.get(outlet.streamId)![i]!))); streams.set(outlet.streamId, Float64Array.from(cut[j]!)) })
        continue
      }
      if (!live.has(node.id)) continue
      const feed = new Float64Array(n)
      if (train.entry.to === node.id) feed.set(entry)
      for (const edge of train.edges) if (edge.to === node.id) edgeFlow(edge, streams.get(edge.from)!).forEach((value, i) => { feed[i]! += value; if (value > 0) fed.add(edge.id) })
      for (const other of train.nodes) for (const outlet of other.outlets) {
        if (outlet.to.kind !== 'node' || outlet.to.id !== node.id) continue
        const passed = forward(outlet.streamId)
        for (let i = 0; i < n; i++) feed[i]! += passed[i]!
      }
      const split = splitToOutlets(feed, node)
      node.outlets.forEach((outlet, j) => {
        const next = split.moles[j]!
        const before = streams.get(outlet.streamId)!
        for (let i = 0; i < n; i++) change = Math.max(change, Math.abs(next[i]! - before[i]!))
        streams.set(outlet.streamId, next)
      })
    }
    // A contracting sweep's remaining error is about change / (1 - rate): a recycle drawn at its tap's composition is slow.
    const rate = Math.min(change / last, 1)
    last = change
    if (change <= tolerance * entryScale * (1 - rate)) break
  }
  if (sweeps >= maxSweeps) throw new ValidityEvent('network-not-converged', `the F0 network did not reach a fixed point in ${maxSweeps} sweeps`)
  for (const id of tapped) {
    const carried = streams.get(id)!.reduce((sum, value) => sum + value, 0)
    const taken = train.edges.filter(edge => edge.from === id).reduce((sum, edge) => sum + edge.flow.rate_mol_per_s, 0)
    if (!(carried - taken >= -tolerance * entryScale)) throw new ValidityEvent('tap-overdrawn', `the edges draw ${taken} mol/s from ${id}, which carries ${carried} mol/s`, train.nodes.find(node => node.outlets.some(outlet => outlet.streamId === id))?.id)
  }
  const boundaries = new Map<string, Float64Array>()
  for (const node of train.nodes) for (const outlet of node.outlets) {
    if (outlet.to.kind !== 'boundary') continue
    const sum = boundaries.get(outlet.to.id) ?? new Float64Array(n)
    const passed = forward(outlet.streamId)
    for (let i = 0; i < n; i++) sum[i]! += passed[i]!
    boundaries.set(outlet.to.id, sum)
  }
  for (const edge of train.edges) streams.set(edge.id, edgeFlow(edge, streams.get(edge.from)!))
  const imposed = train.edges.filter(edge => edge.flow.kind === 'imposed').map(edge => ({ streamId: edge.id, drawnFrom: edge.from }))
  return { streams, boundaries, entry, sweeps, imposed }
}
