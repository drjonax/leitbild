// The simple separation's edges. Each counts what it has received less what it gave, by phase, so that the mass of all
// parts together never changes. Two of them set flows: Silvia's wells, a flow that stands until her inlet valve shuts,
// and the compressors, which until part D take the reference flow by the pressure controller's demand and the vessel's
// pressure, nothing when they are stopped, and give the scrubbers' liquid back in proportion to the gas.
import type { VariableId } from '../../measurement/measurement.ts'
import { lineOpen } from './flow-laws.ts'
import { notCalculated, phases, savedNumber, savedValues, type Nozzle, type Nozzles, type PhaseValues, type SilviaPart, type Stream, type StreamConnection, type Streams } from './part.ts'
import { streamOf } from './simple-vessel.ts'
import { standardAtmosphere_Pa } from './flow-laws.ts'

interface Edge { readonly partId: string; readonly connections: ReadonlyArray<StreamConnection>; readonly pressure_Pa?: number | undefined; readonly reads?: ReadonlyArray<string> | undefined; readonly streams?: ((ends: Nozzles, read: (tag: string) => number) => Streams) | undefined
  /** The one variable that tells its flow, kg/s received (`flow.<item>`), as it stood at the last evaluation. */
  readonly flowTag?: VariableId | undefined }
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const edgePart = ({ partId, connections, pressure_Pa = standardAtmosphere_Pa, reads = [], streams, flowTag }: Edge): SilviaPart => {
  let y = new Float64Array(phases.length), flow_kg_per_s = 0
  const massTags = phases.map(phase => `${phase}Mass.${partId}`), tags = { reads, gives: [...massTags, ...(flowTag === undefined ? [] : [flowTag])], notCalculated: [] }
  const nozzle: Nozzle = { pressure_Pa, temperature_K: Number.NaN, draw: { gas: 0, oil: 0, water: 0 }, density_kg_per_m3: Number.NaN, moleFraction_mol_per_mol: notCalculated }
  return {
    partId, connections, tags, massTags, size: y.length, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: () => Object.fromEntries(connections.map(c => [c.id, nozzle])), streams: streams ?? (() => ({})),
    derivative: (all, dy) => {
      phases.forEach((phase, k) => { dy[k] = connections.reduce((sum, c) => sum + (c.to === partId ? 1 : -1) * all[c.id]!.flow_kg_per_s[phase], 0) })
      flow_kg_per_s = dy.reduce((a, b) => a + b, 0)
    },
    value: (at, tag) => (tag === flowTag ? flow_kg_per_s : at[massTags.indexOf(tag)]!),
    save: () => savedValues(tags, tag => (tag === flowTag ? flow_kg_per_s : y[massTags.indexOf(tag)]!)),
    load: saved => { y = Float64Array.from(massTags, tag => savedNumber(saved, tag)); if (flowTag !== undefined) flow_kg_per_s = savedNumber(saved, flowTag) },
  }
}

/** A flow given from outside, as it stands when it is asked for. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const givenStream = (flow_kg_per_s: PhaseValues, temperature_K: number): Stream => ({ flow_kg_per_s, temperature_K, moleFraction_mol_per_mol: notCalculated })
const times = (flow: PhaseValues, share: number): PhaseValues => ({ gas: flow.gas * share, oil: flow.oil * share, water: flow.water * share })
/** A part that gives one stream: `flow` through the shutdown valves `inLine`. */
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const source = (connection: StreamConnection, flow: () => PhaseValues, temperature_K: number, inLine: ReadonlyArray<string>): SilviaPart =>
  edgePart({ partId: connection.from, connections: [connection], reads: inLine.map(tag => `travel.${tag}`), streams: (_, read) => ({ [connection.id]: givenStream(times(flow(), lineOpen(inLine, read)), temperature_K) }) })

/** One draw of gas: the machines it needs (all of them), the loop whose demand sets it, and the valve in its line. */
export interface GasDraw { readonly connection: StreamConnection; readonly machines: ReadonlyArray<string>; readonly demandTag: string; readonly demand_fraction: number; readonly inLine: string; readonly flow_kg_per_s: number; readonly pressure_Pa: number }
/** Liquid from a scrubber back to the separation: `with`, the draws whose gas it follows. */
export interface LiquidReturn { readonly connection: StreamConnection; readonly machine: string; readonly with: ReadonlyArray<string>; readonly inLine: string; readonly flow: PhaseValues; readonly temperature_K: number }
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const compression = (partId: string, draws: ReadonlyArray<GasDraw>, returns: ReadonlyArray<LiquidReturn>): SilviaPart => edgePart({
  partId, connections: [...draws, ...returns].map(d => d.connection),
  reads: [...new Set([...draws.flatMap(d => [...d.machines.map(m => `status.${m}`), `travel.${d.demandTag}`, `travel.${d.inLine}`]), ...returns.flatMap(r => [`status.${r.machine}`, `travel.${r.inLine}`])])],
  streams: (ends, read) => {
    const taken = new Map(draws.map(d => {
      const from = ends[`${d.connection.id}.from`]!, runs = d.machines.every(m => read(`status.${m}`) === 1)
      return [d.connection.id, runs ? d.flow_kg_per_s * read(`travel.${d.demandTag}`) / d.demand_fraction * from.pressure_Pa / d.pressure_Pa * lineOpen([d.inLine], read) : 0] as const
    }))
    const back = (r: LiquidReturn) => (read(`status.${r.machine}`) === 1 ? r.with.reduce((sum, id) => sum + taken.get(id)!, 0) / r.with.reduce((sum, id) => sum + draws.find(d => d.connection.id === id)!.flow_kg_per_s, 0) * lineOpen([r.inLine], read) : 0)
    return Object.fromEntries([...draws.map(({ connection: { id } }) => [id, streamOf(ends[`${id}.from`]!, taken.get(id)!)] as const), ...returns.map(r => [r.connection.id, givenStream(times(r.flow, back(r)), r.temperature_K)] as const)])
  },
})
