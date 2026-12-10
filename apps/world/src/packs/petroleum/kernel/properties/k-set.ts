// K-value sets against one reference phase (NUM). F0 fidelity (xbuild 2026-12-09-s1, owner decision 4):
// the set is frozen at a volume's hot-reference phase compositions; the split itself stays online (split.ts).

export interface PhaseComposition {
  /** The outlet this phase leaves by (a hot-reference stream id). */
  readonly outletId: string
  readonly gas: boolean
  /** Mole fractions over op01-fluid-basis#components, in index order. */
  readonly moleFraction: ReadonlyArray<number>
}

export interface KSet {
  readonly outletIds: ReadonlyArray<string>
  readonly reference: number
  /** K[j][i] = x_j,i / x_ref,i; K[reference] is all ones. Zero where phase j holds none of component i. */
  readonly K: ReadonlyArray<Float64Array>
  /** Components the reference phase holds none of, carried wholly by the one phase that holds them (e.g. Na+, Cl-). */
  readonly carried: ReadonlyMap<number, number>
}

/** Gas is the reference where the volume has a gas phase; otherwise its first liquid outlet. */
// spec: model/phase-properties.md#k-value-method
export const frozenKSet = (phases: ReadonlyArray<PhaseComposition>): KSet => {
  if (phases.length < 2) throw new Error('a K-value set needs at least two phases')
  const count = phases[0]!.moleFraction.length
  if (phases.some(phase => phase.moleFraction.length !== count)) throw new Error('phase compositions differ in component count')
  const gasIndex = phases.findIndex(phase => phase.gas)
  const reference = gasIndex >= 0 ? gasIndex : 0
  const raw = phases[reference]!.moleFraction
  const carried = new Map<number, number>()
  for (let i = 0; i < count; i++) {
    if (raw[i]! > 0) continue
    const holders = phases.flatMap((phase, j) => (phase.moleFraction[i]! > 0 ? [j] : []))
    if (holders.length === 1) carried.set(i, holders[0]!)
    else if (holders.length > 1) throw new Error(`unsupported: component ${i} is absent from the reference phase but held by ${holders.length} phases`)
  }
  // Salt-free basis: each phase's fractions over the components the split shares, renormalised to one,
  // before K is formed; carried components (the ions) are added to their phase after the split.
  const shared = phases.map(phase => {
    const sum = phase.moleFraction.reduce((total, value, i) => total + (carried.has(i) ? 0 : value), 0)
    return phase.moleFraction.map((value, i) => (carried.has(i) ? 0 : value / sum))
  })
  const ref = shared[reference]!
  const K = phases.map(() => new Float64Array(count))
  for (let i = 0; i < count; i++) if (ref[i]! > 0) shared.forEach((x, j) => { K[j]![i] = x[i]! / ref[i]! })
  return { outletIds: phases.map(phase => phase.outletId), reference, K, carried }
}
