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

const decrementMax = 1e-16 // xbuild:literal spec: model/phase-properties.md#online-phase-split, the Newton decrement
const residualMax = 1e-8 // xbuild:literal the same rule's second half: every phase-fraction residual Σ z (K − 1) / t

const solveLinear = (H: number[][], g: number[]): number[] => {
  const n = g.length
  if (n === 1) return [-g[0]! / H[0]![0]!]
  if (n === 2) {
    const det = H[0]![0]! * H[1]![1]! - H[0]![1]! * H[1]![0]!
    return [(-g[0]! * H[1]![1]! + g[1]! * H[0]![1]!) / det, (-g[1]! * H[0]![0]! + g[0]! * H[1]![0]!) / det]
  }
  throw new Error(`unsupported: a split with ${n + 1} phases`)
}

const factor = 2 ** 27 + 1 // xbuild:literal splits a double in two halves (Dekker 1971), not a plant value
const twoSum = (a: number, b: number): readonly [number, number] => { const s = a + b, v = s - a; return [s, (a - (s - v)) + (b - v)] }
const twoProduct = (a: number, b: number): readonly [number, number] => {
  const p = a * b, ca = factor * a, ah = ca - (ca - a), al = a - ah, cb = factor * b, bh = cb - (cb - b), bl = b - bh
  return [p, ((ah * bh - p) + ah * bl + al * bh) + al * bl]
}
const stepMin = 1e-300 // xbuild:literal the receipt's shortest step of the line search, not a plant value

/** The page's solver as its receipt has it (receipt:phase-split-solver-s4): the same function, start and two tests, with
 * the amounts β and every t_i carried as sums of two doubles, and the step from the QR factors. Where an absent phase's
 * amount is set by a trace component with a large K, t_i is the small difference of terms near 1: with β in one double
 * the residual then jumps by more than its limit from one double to the next, and no β meets it. */
// spec: model/phase-properties.md#online-phase-split
const solveInTwoDoubles = (z: Float64Array, K: ReadonlyArray<Float64Array>): { readonly beta: number[]; readonly reference: number; readonly t: Float64Array; readonly iterations: number } => {
  const n = z.length, m = K.length
  const A = K.map(k => k.map(v => twoSum(v, -1)[0])), Ae = K.map(k => k.map(v => twoSum(v, -1)[1]))
  const tOf = (b: ReadonlyArray<number>, be: ReadonlyArray<number>) => Float64Array.from(z, (_, i) => {
    let s = 1, e = 0
    for (let j = 0; j < m; j++) {
      const [p, q] = twoProduct(A[j]![i]!, b[j]!), [sum, r] = twoSum(s, p)
      ;[s, e] = twoSum(sum, e + (r + (q + A[j]![i]! * be[j]! + Ae[j]![i]! * b[j]!)))
    }
    return s + e
  })
  const residual = (t: Float64Array) => A.map(a => a.reduce((sum, v, i) => sum + z[i]! * (v / t[i]!), 0))
  const moved = (b: ReadonlyArray<number>, be: ReadonlyArray<number>, d: ReadonlyArray<number>) => {
    const next = b.map((v, j) => { const [s, e] = twoSum(v, d[j]!); return twoSum(s, e + be[j]!) })
    return { b: next.map(v => v[0]), be: next.map(v => v[1]) }
  }
  const largest = (r: ReadonlyArray<number>) => Math.max(...r.map(Math.abs))
  let b: number[] = K.map(() => 1 / (m + 1)), be: number[] = K.map(() => 0), t = tOf(b, be)
  for (let iterations = 0; iterations < maxIterations; iterations++) {
    // The columns of M_ij = √z_i (K_ij − 1)/t_i, scaled to length 1: U = [1 c; 0 u] is their QR factor.
    const M = A.map(a => a.map((v, i) => Math.sqrt(z[i]!) * (v / t[i]!))), scale = M.map(c => Math.hypot(...c))
    const c = m === 1 ? 0 : M[0]!.reduce((sum, v, i) => sum + v / scale[0]! * (M[1]![i]! / scale[1]!), 0)
    const u = m === 1 ? 1 : Math.hypot(...M[1]!.map((v, i) => v / scale[1]! - c * (M[0]![i]! / scale[0]!)))
    if (!scale.every(v => Number.isFinite(v) && v > 0) || !(u > 1e-14)) throw new SplitNotConvergedError('singular: two phases with the same K-values') // xbuild:literal the receipt's test of the factor
    const r = residual(t), y0 = r[0]! / scale[0]!, y1 = m === 1 ? 0 : (r[1]! / scale[1]! - c * y0) / u, d1 = y1 / u
    const d = [(y0 - c * d1) / scale[0]!, d1 / (scale[1] ?? 1)].slice(0, m), decrement = y0 * y0 + y1 * y1
    if (decrement < decrementMax && largest(r) < residualMax) {
      const last = moved(b, be, d), tLast = tOf(last.b, last.be)
      if (tLast.every(v => v > 0) && largest(residual(tLast)) <= largest(r)) { ({ b, be } = last); t = tLast }
      let ref = 1, refLow = 0
      for (let j = 0; j < m; j++) { const [sum, e] = twoSum(ref, -b[j]!); ref = sum; refLow += e - be[j]! }
      return { beta: b.map((v, j) => v + be[j]!), reference: ref + refLow, t, iterations }
    }
    const change = Array.from(z, (_, i) => d.reduce((sum, v, j) => sum + A[j]![i]! * v, 0) / t[i]!)
    for (let s = 1; ; s /= 2) {
      if (s < stepMin) throw new SplitNotConvergedError('line search found no feasible decrease')
      if (change.some(v => s * v <= -1) || !(change.reduce((sum, v, i) => sum + z[i]! * (s * v - Math.log1p(s * v)), 0) <= (1 - armijo) * s * decrement)) continue
      const next = moved(b, be, d.map(v => s * v)), tNext = tOf(next.b, next.be)
      if (tNext.every(v => v > 0)) { ({ b, be } = next); t = tNext; break }
    }
  }
  throw new SplitNotConvergedError(`no convergence in ${maxIterations} Newton steps`)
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

const mostNegative = (amounts: Float64Array): number | undefined => {
  let most: number | undefined
  for (let j = 0; j < amounts.length; j++) if (amounts[j]! < (most === undefined ? 0 : amounts[most]!)) most = j
  return most
}

/** The split with absent phases removed: a phase that fails the K-bound check, or whose amount comes out negative,
 * is absent, and the remaining phases are split again so that every mole of feed leaves by a present phase. */
// spec: model/phase-properties.md#online-phase-split
export const splitOnline = (feed: Float64Array, kset: KSet): Split => {
  const split = splitRounds(feed, kset)
  checkLeft(feed, kset, split)
  return split
}

const incipientSumMax = 1 + 1e-9 // xbuild:literal spec: model/phase-properties.md#online-phase-split, the end check's limit on Σ x_i K_i

/** The end check of the rounds: every phase that left satisfies Σ x_i K_i ≤ 1 + 1e-9 against the phases present, x the
 * composition the reference would have there (z_i/t_i, t_i = Σ_j β_j K_ij over the phases present, so it holds also where
 * the reference itself left). A phase above the limit should be there: the split has no answer, it isn't put back. */
const checkLeft = (feed: Float64Array, kset: KSet, split: Split): void => {
  if (split.moles.every(moles => moles.some(n => n > 0))) return
  const active = [...feed.keys()].filter(i => feed[i]! > 0 && !kset.carried.has(i))
  const held = split.moles.map(moles => active.reduce((sum, i) => sum + moles[i]!, 0))
  const t = active.map(i => held.reduce((sum, n, j) => (n > 0 ? sum + n * kset.K[j]![i]! : sum), 0))
  for (let j = 0; j < held.length; j++) {
    if (held[j]! > 0) continue
    const incipient = active.reduce((sum, i, m) => { const K = kset.K[j]![i]!; return K > 0 ? sum + feed[i]! * K / t[m]! : sum }, 0)
    if (!(incipient <= incipientSumMax)) throw new SplitNotConvergedError(`${kset.outletIds[j]} left the split, but its incipient mole fractions against the phases present sum to ${incipient}, above ${incipientSumMax}`)
  }
}

const splitRounds = (feed: Float64Array, kset: KSet): Split => {
  const bound = boundAbsent(feed, kset)
  const split = bound === undefined ? splitFixed(feed, kset) : undefined
  // Of several negative amounts the most negative leaves, one phase a round; at equal amounts the first in the set's
  // order, which is gas, oil, aqueous (k-table.ts).
  const absent = bound ?? mostNegative(split!.amounts)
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
  const reduced = splitRounds(feed, reducedSet)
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
  let iterations = 0, atEdge = false, tooCoarse = false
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
    let slope = 0
    for (let a = 0; a < nf; a++) slope = slope + g[a]! * step[a]!
    const f0 = F(beta)
    // The page's rule: converged when the Newton decrement is below 1e-16 and every phase-fraction residual (the gradient)
    // is below 1e-8. The decrement alone weighs a phase by its share, and let an oil phase of 1e-11 through 1.2 % wrong
    // (RC-14 rf1, the stop at 286.75 s). A split that does not reach both has no answer. The decrement
    // (about the squared step) stops the loop while the step itself can still be ~√ε, so the last full step is taken
    // (where it keeps every t_i > 0): β is then the round-off root, not wherever the count of steps stopped. Without it
    // β jumps by up to ~1e-8 when that count changes, and the UV solve's (p, T) with it (D2-32, the F2 step's Newton).
    if (-slope < decrementMax && g.every(residual => Math.abs(residual) < residualMax)) {
      const last = shifted(beta, 1, step)
      if (Number.isFinite(F(last).value)) beta = last
      break
    }
    // The decrement is met and the step moves no β, but the residual is not met: one double can't hold this β.
    if (-slope < decrementMax && beta.every((value, a) => value + step[a]! === value)) { tooCoarse = true; break }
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
      if (alpha < Number.EPSILON) { tooCoarse = true; break }
    }
    if (tooCoarse) break
    beta = shifted(beta, alpha, step)
  }
  // Every split that one double can settle keeps its answer to the last bit; the rest go to the page's two doubles.
  const precise = tooCoarse || (!atEdge && iterations >= maxIterations) ? solveInTwoDoubles(z, free.map(j => Float64Array.from(active, i => kset.K[j]![i]!))) : undefined
  if (precise !== undefined) { beta = precise.beta; iterations += precise.iterations }
  let betaSum = 0
  for (let a = 0; a < nf; a++) betaSum = betaSum + beta[a]!
  const betaOf = new Float64Array(phases)
  for (let j = 0; j < phases; j++) betaOf[j] = j === kset.reference ? precise?.reference ?? 1 - betaSum : beta[free.indexOf(j)]!
  for (let j = 0; j < phases; j++) amounts[j] = betaOf[j]! * activeTotal
  for (let m = 0; m < na; m++) {
    const i = active[m]!, xRef = z[m]! / (precise?.t[m] ?? t(beta, m))
    for (let j = 0; j < phases; j++) if (amounts[j]! > 0) moles[j]![i] = betaOf[j]! * kset.K[j]![i]! * xRef * activeTotal
  }
  for (const [i, j] of kset.carried) if (feed[i]! > 0) { moles[j]![i] = feed[i]!; amounts[j]! += feed[i]! }
  return { amounts, moles, iterations }
}
