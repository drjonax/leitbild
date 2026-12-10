// The F0 network solve (NUM): every split node takes the sum of the outlets routed to it, splits it online, and
// passes its outlets on; the returned scrubber liquids are the tear streams, iterated to a fixed point.
// Flows are in mol/s: the entry is the boundary stream's mole fractions scaled by the port's rate source.
import { splitOnline } from '../properties/split.ts'
import type { Train } from './topology.ts'

export interface NetworkFlows {
  /** Component flows per outlet stream id, mol/s. */
  readonly streams: ReadonlyMap<string, Float64Array>
  /** Component flows leaving at each boundary, mol/s. */
  readonly boundaries: ReadonlyMap<string, Float64Array>
  readonly entry: Float64Array
  readonly sweeps: number
}

const tolerance = Math.sqrt(Number.EPSILON)

/** The steady component balance of each zero-holdup volume: what enters leaves by its phases. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
/** `entryScale` multiplies the entry stream's mole fractions into component flows, mol/s. */
export const solveNetwork = (train: Train, entryScale: number, previous?: NetworkFlows): NetworkFlows => {
  const n = train.components.length
  const entry = Float64Array.from(train.entry.moleFraction, value => value * entryScale)
  const streams = new Map<string, Float64Array>()
  for (const node of train.nodes) for (const outlet of node.outlets) streams.set(outlet.streamId, Float64Array.from(previous?.streams.get(outlet.streamId) ?? new Float64Array(n)))
  const maxSweeps = 4 * train.nodes.length * n // xbuild:literal bound on substitution sweeps (4 per node and component), not a plant value
  let sweeps = 0
  for (; sweeps < maxSweeps; sweeps++) {
    let change = 0
    for (const node of train.nodes) {
      const feed = new Float64Array(n)
      if (train.entry.to === node.id) feed.set(entry)
      for (const other of train.nodes) for (const outlet of other.outlets) {
        if (outlet.to.kind !== 'node' || outlet.to.id !== node.id) continue
        const flow = streams.get(outlet.streamId)!
        for (let i = 0; i < n; i++) feed[i]! += flow[i]!
      }
      const split = splitOnline(feed, node.kset)
      node.outlets.forEach((outlet, j) => {
        const next = split.moles[j]!
        const before = streams.get(outlet.streamId)!
        for (let i = 0; i < n; i++) change = Math.max(change, Math.abs(next[i]! - before[i]!))
        streams.set(outlet.streamId, next)
      })
    }
    if (change <= tolerance * entryScale) break
  }
  if (sweeps >= maxSweeps) throw new Error(`validity: the F0 network did not reach a fixed point in ${maxSweeps} sweeps`)
  const boundaries = new Map<string, Float64Array>()
  for (const node of train.nodes) for (const outlet of node.outlets) {
    if (outlet.to.kind !== 'boundary') continue
    const sum = boundaries.get(outlet.to.id) ?? new Float64Array(n)
    const flow = streams.get(outlet.streamId)!
    for (let i = 0; i < n; i++) sum[i]! += flow[i]!
    boundaries.set(outlet.to.id, sum)
  }
  return { streams, boundaries, entry, sweeps }
}
