// Online multiphase Rachford–Rice split as a convex minimisation (NUM).
// F(β) = −Σ z_i ln t_i, t_i = 1 + Σ_{j≠ref} β_j (K_ij − 1); Newton with a backtracking line search that keeps
// every t_i > 0 and meets the Armijo condition. A negative β is an absent phase (negative flash).
import type { KSet } from './k-set.ts'
import { ValidityEvent } from './validity.ts'

export interface Split {
  /** Phase amounts per outlet, in moles of feed; a negative amount is an absent phase. */
  readonly amounts: Float64Array
  /** Component moles per outlet (zero for an absent phase). */
  readonly moles: ReadonlyArray<Float64Array>
  readonly iterations: number
}

/** A split that does not converge is a validity event, never a fallback (phase-properties, No fallback). */
export class SplitNotConvergedError extends ValidityEvent {
  constructor(detail: string, volumeId?: string) {
    super('split-not-converged', detail, volumeId)
    this.name = 'SplitNotConvergedError'
  }

  override located(volumeId: string): SplitNotConvergedError {
    return new SplitNotConvergedError(this.detail, volumeId)
  }
}

const maxIterations = 256 // xbuild:literal bound on Newton steps; Newton on a convex function converges quadratically, not a plant value
const fractionToBoundary = 0.99 // xbuild:literal fraction-to-boundary step rule (Nocedal and Wright, 2nd ed., section 16.6), not a plant value
const armijo = 1e-4 // xbuild:literal line-search sufficient-decrease constant (Nocedal and Wright, 2nd ed., section 3.1)

const solveLinear = (H: number[][], g: number[]): number[] => {
  const n = g.length
  if (n === 1) return [-g[0]! / H[0]![0]!]
  if (n === 2) {
    const det = H[0]![0]! * H[1]![1]! - H[0]![1]! * H[1]![0]!
    return [(-g[0]! * H[1]![1]! + g[1]! * H[0]![1]!) / det, (-g[1]! * H[0]![0]! + g[0]! * H[1]![0]!) / det]
  }
  throw new Error(`unsupported: a split with ${n + 1} phases`)
}

/** Drops phase `drop` from a set; where it was the reference, the next phase becomes the reference. */
const without = (kset: KSet, drop: number): KSet => {
  const keep = kset.K.map((_, j) => j).filter(j => j !== drop)
  const reference = drop === kset.reference ? keep[0]! : kset.reference
  const base = kset.K[reference]!
  if (keep.some(j => kset.K[j]!.some((value, i) => value > 0 && !(base[i]! > 0)))) throw new Error('unsupported: the new reference phase holds none of a component another phase holds')
  const K = keep.map(j => kset.K[j]!.map((value, i) => (base[i]! > 0 ? value / base[i]! : 0)))
  const carried = new Map([...kset.carried].filter(([, j]) => j !== drop).map(([i, j]) => [i, keep.indexOf(j)]))
  if ([...kset.carried.values()].includes(drop)) throw new Error('unsupported: an absent phase carries a component held by no other phase')
  return { outletIds: keep.map(j => kset.outletIds[j]!), reference: keep.indexOf(reference), K, carried }
}

/** A phase whose K-values against the reference are all at or below 1 over the feed's components cannot be present;
 * all at or above 1 makes the reference absent. Then the convex problem is unbounded, so the check comes first. */
const boundAbsent = (feed: Float64Array, kset: KSet): number | undefined => {
  const active = [...feed.keys()].filter(i => feed[i]! > 0 && !kset.carried.has(i))
  for (let j = 0; j < kset.K.length; j++) {
    if (j === kset.reference) continue
    if (active.every(i => kset.K[j]![i]! <= 1)) return j
    if (active.every(i => kset.K[j]![i]! >= 1)) return kset.reference
  }
  return undefined
}

/** The split with absent phases removed: a phase that fails the K-bound check, or whose amount comes out negative,
 * is absent, and the remaining phases are split again so that every mole of feed leaves by a present phase. */
// spec: model/phase-properties.md#online-phase-split
export const splitOnline = (feed: Float64Array, kset: KSet): Split => {
  const bound = boundAbsent(feed, kset)
  const split = bound === undefined ? splitFixed(feed, kset) : undefined
  const absent = bound ?? [...split!.amounts.keys()].find(j => split!.amounts[j]! < 0)
  if (absent === undefined) return split!
  const iterations = split?.iterations ?? 0
  if (kset.K.length === 2) {
    const present = absent === 0 ? 1 : 0
    const moles = kset.K.map((_, j) => (j === present ? Float64Array.from(feed) : new Float64Array(feed.length)))
    const amounts = new Float64Array(2)
    amounts[present] = feed.reduce((sum, value) => sum + value, 0)
    amounts[absent] = split?.amounts[absent] ?? 0
    return { amounts, moles, iterations }
  }
  const reducedSet = without(kset, absent)
  const reduced = splitOnline(feed, reducedSet)
  const amounts = new Float64Array(kset.K.length)
  const moles = kset.K.map(() => new Float64Array(feed.length))
  kset.outletIds.forEach((id, j) => {
    const r = reducedSet.outletIds.indexOf(id)
    if (r < 0) { amounts[j] = split?.amounts[j] ?? 0; return }
    amounts[j] = reduced.amounts[r]!
    moles[j]!.set(reduced.moles[r]!)
  })
  return { amounts, moles, iterations: iterations + reduced.iterations }
}

const splitFixed = (feed: Float64Array, kset: KSet): Split => {
  const total = feed.reduce((sum, value) => sum + value, 0)
  const phases = kset.K.length
  const free = [...Array(phases).keys()].filter(j => j !== kset.reference)
  const moles = kset.K.map(() => new Float64Array(feed.length))
  const amounts = new Float64Array(phases)
  if (total <= 0) return { amounts, moles, iterations: 0 }
  const active = [...feed.keys()].filter(i => feed[i]! > 0 && !kset.carried.has(i))
  const activeTotal = active.reduce((sum, i) => sum + feed[i]!, 0)
  const z = (i: number) => feed[i]! / activeTotal
  const t = (beta: number[], i: number) => 1 + free.reduce((sum, j, n) => sum + beta[n]! * (kset.K[j]![i]! - 1), 0)
  // F with a bound on its rounding error: a sum of active.length logarithm terms is exact to within
  // (active.length + 1) ε Σ |z_i ln t_i| (Higham, Accuracy and Stability of Numerical Algorithms, 2nd ed., 4.2).
  const F = (beta: number[]): { value: number; rounding: number } => {
    let value = 0
    let size = 0
    for (const i of active) {
      const ti = t(beta, i)
      if (ti <= 0) return { value: Number.POSITIVE_INFINITY, rounding: 0 }
      value -= z(i) * Math.log(ti)
      size += Math.abs(z(i) * Math.log(ti))
    }
    return { value, rounding: (active.length + 1) * Number.EPSILON * size }
  }
  // Start at the centre of the phase simplex (every β = 1/phases), not at β = 0. β = 0 puts the whole feed in the
  // reference phase, where t_i = 1: with the gas as reference and absent, and K against it spanning many decades, each
  // full Newton step from there only about doubles a liquid's β (t_i ≈ 1 + β K_i), so it takes some log2(β* K_max)
  // steps to reach the region where Newton converges quadratically. At the centre t_i = Σ_j K_ij / phases ≥ 1/phases
  // > 0 for every component, inside the domain, and every phase starts at a share the size of its amount.
  let beta = free.map(() => 1 / phases)
  let iterations = 0, atEdge = false
  for (; iterations < maxIterations; iterations++) {
    const g = free.map(() => 0)
    const H = free.map(() => free.map(() => 0))
    for (const i of active) {
      const ti = t(beta, i)
      free.forEach((j, a) => {
        g[a]! -= z(i) * (kset.K[j]![i]! - 1) / ti
        free.forEach((k, b) => { H[a]![b]! += z(i) * (kset.K[j]![i]! - 1) * (kset.K[k]![i]! - 1) / (ti * ti) })
      })
    }
    const step = solveLinear(H, g)
    const slope = g.reduce((sum, value, a) => sum + value * step[a]!, 0)
    const f0 = F(beta)
    // Newton decrement: below rounding of F, the minimum is reached (Boyd and Vandenberghe, 9.5.1). The decrement
    // (about the squared step) stops the loop while the step itself can still be ~√ε, so the last full step is taken
    // (where it keeps every t_i > 0): β is then the round-off root, not wherever the count of steps stopped. Without it
    // β jumps by up to ~1e-8 when that count changes, and the UV solve's (p, T) with it (D2-32, the F2 step's Newton).
    if (-slope <= Number.EPSILON * (1 + Math.abs(f0.value))) {
      const last = beta.map((value, a) => value + step[a]!)
      if (Number.isFinite(F(last).value)) beta = last
      break
    }
    // Largest step that keeps every t_i > 0, shortened by the fraction-to-boundary rule (Nocedal and Wright, 16.6).
    let alpha = 1
    for (const i of active) {
      const d = free.reduce((sum, j, a) => sum + step[a]! * (kset.K[j]![i]! - 1), 0)
      if (d < 0) alpha = Math.min(alpha, fractionToBoundary * t(beta, i) / -d)
    }
    // At the domain's edge with a phase negative: a component with a vanishing feed share and a large K bounds the
    // negative-flash domain (t_i > 0), and the minimum lies within round-off of that bound (a trace of TEG,
    // z = 3.6e-28, K_aq = 5.6e5, bounds the aqueous β of a dry condensate at −3.1e-4, RC-50). The fraction-to-boundary
    // step then only closes 99 % of the gap each time and the gradient never vanishes. The phase is absent; the caller
    // drops it and splits again (splitOnline).
    if (alpha < Math.sqrt(Number.EPSILON) && (beta.some(value => value < 0) || beta.reduce((sum, value) => sum + value, 0) > 1)) { atEdge = true; break }
    // Armijo, up to the rounding of the two evaluations of F: near the minimum the decrease a Newton step promises
    // (λ²/2, still above the stopping test) can lie below the rounding of F, where the test without it halves an exact
    // step for ever and the solve stalls (20VA004 at F1, fix-split-f1).
    const armijoHolds = (next: { value: number; rounding: number }) => next.value <= f0.value + armijo * alpha * slope + f0.rounding + next.rounding
    while (!armijoHolds(F(beta.map((value, a) => value + alpha * step[a]!)))) {
      alpha /= 2
      if (alpha < Number.EPSILON) throw new SplitNotConvergedError('line search found no feasible decrease')
    }
    beta = beta.map((value, a) => value + alpha * step[a]!)
  }
  if (!atEdge && iterations >= maxIterations) throw new SplitNotConvergedError(`no convergence in ${maxIterations} Newton steps`)
  const betaOf = (j: number) => (j === kset.reference ? 1 - beta.reduce((sum, value) => sum + value, 0) : beta[free.indexOf(j)]!)
  for (let j = 0; j < phases; j++) amounts[j] = betaOf(j) * activeTotal
  for (const i of active) {
    const xRef = z(i) / t(beta, i)
    for (let j = 0; j < phases; j++) if (amounts[j]! > 0) moles[j]![i] = betaOf(j) * kset.K[j]![i]! * xRef * activeTotal
  }
  for (const [i, j] of kset.carried) if (feed[i]! > 0) { moles[j]![i] = feed[i]!; amounts[j]! += feed[i]! }
  return { amounts, moles, iterations }
}
