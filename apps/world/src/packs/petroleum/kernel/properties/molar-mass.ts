// Molar masses over the component set (NUM): the kernel carries component moles, the boundary streams are published
// by mass, and these values convert between the two (op01-fluid-molar-masses, W-02).
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01FluidMolarMasses } from '../../blocks/op01-fluid-molar-masses.ts'

export interface NamedMolarMass {
  readonly name: string
  readonly molarMass_kg_per_mol: number
}

/** Molar mass of each component in index order: defined components from op01-fluid-molar-masses, the shared
 * pseudo-components from op01-fluid-basis#pseudoComponents, each matched by name exactly once. */
// spec: basis/fluid-characterisation.md#component-set-and-index-order
export const molarMasses = (
  components: ReadonlyArray<string>,
  defined: ReadonlyArray<NamedMolarMass>,
  pseudo: ReadonlyArray<NamedMolarMass>,
): Float64Array => Float64Array.from(components, name => {
  const found = [...defined, ...pseudo].filter(item => item.name === name)
  if (found.length !== 1) throw new Error(`unsupported: component ${name} has ${found.length} molar-mass entries in op01-fluid-molar-masses and op01-fluid-basis#pseudoComponents`)
  const value = found[0]!.molarMass_kg_per_mol
  if (!(value > 0)) throw new Error(`unsupported: component ${name} has molar mass ${value}`)
  return value
})

/** The pin's molar masses over op01-fluid-basis#components. */
// spec: basis/fluid-characterisation.md#selected-values
export const molarMassesAtPin = (): Float64Array =>
  molarMasses(op01FluidBasis.get('components'), op01FluidMolarMasses.get('components'), op01FluidBasis.get('pseudoComponents'))

/** Total molar flow of a stream given by mass flow and mole fractions: n = m · Σx / Σ(x·M). The fractions are
 * used as written (they sum to one within rounding), so the stream carries exactly its mass flow. */
// spec: basis/fluid-characterisation.md#selected-values
export const molarFlowOf = (massFlow_kg_per_s: number, moleFraction: ReadonlyArray<number>, molarMass: Float64Array): number => {
  if (moleFraction.length !== molarMass.length) throw new Error(`a composition over ${moleFraction.length} components against ${molarMass.length} molar masses`)
  const moles = moleFraction.reduce((sum, x) => sum + x, 0)
  const mass = moleFraction.reduce((sum, x, i) => sum + x * molarMass[i]!, 0)
  if (!(mass > 0)) throw new Error('a composition with no mass')
  return massFlow_kg_per_s * moles / mass
}
