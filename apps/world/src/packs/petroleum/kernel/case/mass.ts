// The mass view of an F0 network solve (NUM): the kernel carries component molar flows, mol/s; a case compares
// mass flows, kg/s, so every outlet stream, boundary and the entry is summed over component flow × molar mass.
import type { NetworkFlows } from '../network/train/solve.ts'

export interface MassFlows {
  /** Mass flow per outlet stream id, kg/s. */
  readonly streams: ReadonlyMap<string, number>
  /** Mass flow leaving at each boundary, kg/s. */
  readonly boundaries: ReadonlyMap<string, number>
  /** Mass flow entering at the boundary stream, kg/s. */
  readonly entry: number
}

/** ṁ = Σ nᵢ·Mᵢ over the component set (index order of op01-fluid-basis#components). */
// spec: model/reference-cases.md#rc-01-hot-reference
export const massFlowOf = (componentFlows_mol_per_s: Float64Array, molarMass_kg_per_mol: Float64Array): number => {
  if (componentFlows_mol_per_s.length !== molarMass_kg_per_mol.length) throw new Error(`component flows over ${componentFlows_mol_per_s.length} components against ${molarMass_kg_per_mol.length} molar masses`)
  return componentFlows_mol_per_s.reduce((mass, n, i) => mass + n * molarMass_kg_per_mol[i]!, 0)
}

const toMass = (flows: ReadonlyMap<string, Float64Array>, molarMass: Float64Array): ReadonlyMap<string, number> =>
  new Map([...flows].map(([id, flow]) => [id, massFlowOf(flow, molarMass)]))

/** The solve's streams, boundaries and entry in kg/s. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const massFlows = (flows: Pick<NetworkFlows, 'streams' | 'boundaries' | 'entry'>, molarMass_kg_per_mol: Float64Array): MassFlows => ({
  streams: toMass(flows.streams, molarMass_kg_per_mol),
  boundaries: toMass(flows.boundaries, molarMass_kg_per_mol),
  entry: massFlowOf(flows.entry, molarMass_kg_per_mol),
})
