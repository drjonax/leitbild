// Online multiphase Rachford–Rice split as a convex minimisation (NUM).
// F(β) = −Σ z_i ln t_i, t_i = 1 + Σ_{j≠ref} β_j (K_ij − 1); Newton with a backtracking line search that keeps
// every t_i > 0 and meets the Armijo condition. A negative β is an absent phase (negative flash).
import type { KSet } from './k-set.ts'
import { ValidityEvent } from './validity.ts'
import { unsupported } from '../unsupported.ts'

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

const settledStep = Math.sqrt(Number.EPSILON) // a step this small against the phase's own amount leaves an error of round-off size after it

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
  if (keep.some(j => kset.K[j]!.some((value, i) => value > 0 && !(base[i]! > 0)))) unsupported('a later case (D2-27 re-base)', 'the new reference phase holding none of a component another phase holds')
  const K = keep.map(j => kset.K[j]!.map((value, i) => (base[i]! > 0 ? value / base[i]! : 0)))
  const carried = new Map([...kset.carried].filter(([, j]) => j !== drop).map(([i, j]) => [i, keep.indexOf(j)]))
  if ([...kset.carried.values()].includes(drop)) unsupported('a later case (an ion with no aqueous phase; D2-27, Q-REBASE)', 'an absent phase carrying a component held by no other phase')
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

// perf-props (D2-36): the same arithmetic as before in the same order (bit-identical β and moles), written as flat
// loops over the active components with K − 1 and z formed once per split instead of in closures per term.
const splitFixed = (feed: Float64Array, kset: KSet): Split => {
  let total = 0
  for (let i = 0; i < feed.length; i++) total = total + feed[i]!
  const phases = kset.K.length
  const free: number[] = []
  for (let j = 0; j < phases; j++) if (j !== kset.reference) free.push(j)
  const moles = kset.K.map(() => new Float64Array(feed.length))
  const amounts = new Float64Array(phases)
  if (total <= 0) return { amounts, moles, iterations: 0 }
  const active: number[] = []
  for (let i = 0; i < feed.length; i++) if (feed[i]! > 0 && !kset.carried.has(i)) active.push(i)
  let activeTotal = 0
  for (const i of active) activeTotal = activeTotal + feed[i]!
  const na = active.length, nf = free.length
  const z = new Float64Array(na)
  for (let m = 0; m < na; m++) z[m] = feed[active[m]!]! / activeTotal
  // km1[a * na + m] = K[free[a]][active[m]] − 1
  const km1 = new Float64Array(nf * na)
  for (let a = 0; a < nf; a++) { const K = kset.K[free[a]!]!; for (let m = 0; m < na; m++) km1[a * na + m] = K[active[m]!]! - 1 }
  const t = (beta: ArrayLike<number>, m: number) => { let sum = 0; for (let a = 0; a < nf; a++) sum = sum + beta[a]! * km1[a * na + m]!; return 1 + sum }
  // F with a bound on its rounding error: a sum of active.length logarithm terms is exact to within
  // (active.length + 1) ε Σ |z_i ln t_i| (Higham, Accuracy and Stability of Numerical Algorithms, 2nd ed., 4.2), and each
  // t_i, a sum of nf products and 1, to within (nf + 1) ε (1 + Σ |β_a (K_ai − 1)|), which moves its logarithm by that over
  // t_i. Without the second part a K of 1e13 on a trace (rf1's heaviest oil) left the bound below F's own noise, and the
  // Armijo test halved the last, exact step for ever (RC-14 rf1, the splits saved at the stop: converged, never ended).
  const F = (beta: ArrayLike<number>): { value: number; rounding: number } => {
    let value = 0
    let size = 0, inside = 0
    for (let m = 0; m < na; m++) {
      const ti = t(beta, m)
      if (ti <= 0) return { value: Number.POSITIVE_INFINITY, rounding: 0 }
      const term = z[m]! * Math.log(ti)
      value -= term
      size += Math.abs(term)
      let parts = 1
      for (let a = 0; a < nf; a++) parts += Math.abs(beta[a]! * km1[a * na + m]!)
      inside += z[m]! * parts / ti
    }
    return { value, rounding: ((na + 1) * size + (nf + 1) * inside) * Number.EPSILON }
  }
  const shifted = (beta: ArrayLike<number>, alpha: number, step: ArrayLike<number>) => { const out = new Array<number>(nf); for (let a = 0; a < nf; a++) out[a] = beta[a]! + alpha * step[a]!; return out }
  // Start at the centre of the phase simplex (every β = 1/phases), not at β = 0. β = 0 puts the whole feed in the
  // reference phase, where t_i = 1: with the gas as reference and absent, and K against it spanning many decades, each
  // full Newton step from there only about doubles a liquid's β (t_i ≈ 1 + β K_i), so it takes some log2(β* K_max)
  // steps to reach the region where Newton converges quadratically. At the centre t_i = Σ_j K_ij / phases ≥ 1/phases
  // > 0 for every component, inside the domain, and every phase starts at a share the size of its amount.
  let beta: number[] = free.map(() => 1 / phases)
  let iterations = 0, atEdge = false
  const g = new Array<number>(nf), H = free.map(() => new Array<number>(nf))
  for (; iterations < maxIterations; iterations++) {
    for (let a = 0; a < nf; a++) { g[a] = 0; for (let b = 0; b < nf; b++) H[a]![b] = 0 }
    for (let m = 0; m < na; m++) {
      const ti = t(beta, m), zi = z[m]!
      for (let a = 0; a < nf; a++) {
        const ka = km1[a * na + m]!
        g[a]! -= zi * ka / ti
        for (let b = 0; b < nf; b++) H[a]![b]! += zi * ka * km1[b * na + m]! / (ti * ti)
      }
    }
    const step = solveLinear(H, g)
    // Each phase that is there must have settled against its own amount too, not only the whole content: the decrement
    // below weighs a phase by its share, so one of 1e-11 was let through 1.2 % wrong, with 26 or 27 steps by chance, and
    // the UV solve's pressure jumped with it (RC-14 rf1 at 286.75 s, the owner's yes of 28 December 2026). Settled: the
    // step is at most √ε of the amount (the last step below then ends at round-off, Newton being quadratic), or what is
    // left of the gradient is its own rounding. The reference is 1 − Σβ, so it can't be known closer than that sum's rounding.
    const settled = (): boolean => {
      let refBeta = 1, refStep = 0, refSize = 1
      for (let a = 0; a < nf; a++) {
        refBeta -= beta[a]!; refStep -= step[a]!; refSize += Math.abs(beta[a]!)
        if (Math.max(beta[a]!, beta[a]! + step[a]!) <= 0 || Math.abs(step[a]!) <= settledStep * Math.abs(beta[a]!)) continue
        let noise = 0
        for (let m = 0; m < na; m++) {
          const ti = t(beta, m), term = z[m]! * Math.abs(km1[a * na + m]!) / ti
          let parts = 1
          for (let b = 0; b < nf; b++) parts += Math.abs(beta[b]! * km1[b * na + m]!)
          noise += term * ((na + 1) + (nf + 1) * parts / ti)
        }
        if (Math.abs(g[a]!) > noise * Number.EPSILON) return false
      }
      return Math.max(refBeta, refBeta + refStep) <= 0 || Math.abs(refStep) <= Math.max(settledStep * Math.abs(refBeta), (nf + 1) * refSize * Number.EPSILON)
    }
    let slope = 0
    for (let a = 0; a < nf; a++) slope = slope + g[a]! * step[a]!
    const f0 = F(beta)
    // Newton decrement: below rounding of F, the minimum is reached (Boyd and Vandenberghe, 9.5.1). The decrement
    // (about the squared step) stops the loop while the step itself can still be ~√ε, so the last full step is taken
    // (where it keeps every t_i > 0): β is then the round-off root, not wherever the count of steps stopped. Without it
    // β jumps by up to ~1e-8 when that count changes, and the UV solve's (p, T) with it (D2-32, the F2 step's Newton).
    if (-slope <= Number.EPSILON * (1 + Math.abs(f0.value)) && settled()) {
      const last = shifted(beta, 1, step)
      if (Number.isFinite(F(last).value)) beta = last
      break
    }
    // Largest step that keeps every t_i > 0, shortened by the fraction-to-boundary rule (Nocedal and Wright, 16.6).
    let alpha = 1
    for (let m = 0; m < na; m++) {
      let d = 0
      for (let a = 0; a < nf; a++) d = d + step[a]! * km1[a * na + m]!
      if (d < 0) alpha = Math.min(alpha, fractionToBoundary * t(beta, m) / -d)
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
    while (!armijoHolds(F(shifted(beta, alpha, step)))) {
      alpha /= 2
      if (alpha < Number.EPSILON) throw new SplitNotConvergedError('line search found no feasible decrease')
    }
    beta = shifted(beta, alpha, step)
  }
  if (!atEdge && iterations >= maxIterations) throw new SplitNotConvergedError(`no convergence in ${maxIterations} Newton steps`)
  let betaSum = 0
  for (let a = 0; a < nf; a++) betaSum = betaSum + beta[a]!
  const betaOf = new Float64Array(phases)
  for (let j = 0; j < phases; j++) betaOf[j] = j === kset.reference ? 1 - betaSum : beta[free.indexOf(j)]!
  for (let j = 0; j < phases; j++) amounts[j] = betaOf[j]! * activeTotal
  for (let m = 0; m < na; m++) {
    const i = active[m]!, xRef = z[m]! / t(beta, m)
    for (let j = 0; j < phases; j++) if (amounts[j]! > 0) moles[j]![i] = betaOf[j]! * kset.K[j]![i]! * xRef * activeTotal
  }
  for (const [i, j] of kset.carried) if (feed[i]! > 0) { moles[j]![i] = feed[i]!; amounts[j]! += feed[i]! }
  return { amounts, moles, iterations }
}
