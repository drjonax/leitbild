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

/** The set as the rounds use it: `carriedBy[i]` is the row that carries component i wholly, −1 where none does. */
interface RoundSet { readonly ids: ReadonlyArray<string>; readonly reference: number; readonly K: ReadonlyArray<Float64Array>; readonly carriedBy: Int8Array }
const roundSet = (kset: KSet, components: number): RoundSet => {
  const carriedBy = new Int8Array(components).fill(-1)
  for (const [i, j] of kset.carried) carriedBy[i] = j
  return { ids: kset.outletIds, reference: kset.reference, K: kset.K, carriedBy }
}

/** Drops phase `drop` from a set; where it was the reference, the next phase becomes the reference. */
const without = (set: RoundSet, drop: number): RoundSet => {
  const keep: number[] = []
  for (let j = 0; j < set.K.length; j++) if (j !== drop) keep.push(j)
  const reference = drop === set.reference ? keep[0]! : set.reference
  const base = set.K[reference]!, nc = base.length
  const K = keep.map(j => {
    const row = set.K[j]!, next = new Float64Array(nc)
    for (let i = 0; i < nc; i++) {
      const value = row[i]!, b = base[i]!
      if (b > 0) next[i] = value / b
      else if (value > 0) unsupported('a later case (D2-27 re-base)', 'the new reference phase holding none of a component another phase holds')
    }
    return next
  })
  const carriedBy = new Int8Array(set.carriedBy.length)
  for (let i = 0; i < carriedBy.length; i++) {
    const j = set.carriedBy[i]!
    if (j === drop) unsupported('a later case (an ion with no aqueous phase; D2-27, Q-REBASE)', 'an absent phase carrying a component held by no other phase')
    carriedBy[i] = j < 0 ? -1 : keep.indexOf(j)
  }
  return { ids: keep.map(j => set.ids[j]!), reference: keep.indexOf(reference), K, carriedBy }
}

/** A phase whose K-values against the reference are all at or below 1 over the feed's components cannot be present;
 * all at or above 1 makes the reference absent. Then the convex problem is unbounded, so the check comes first. */
const boundAbsent = (feed: Float64Array, set: RoundSet): number | undefined => {
  for (let j = 0; j < set.K.length; j++) {
    if (j === set.reference) continue
    const K = set.K[j]!
    let below = true, above = true
    for (let i = 0; i < feed.length; i++) if (feed[i]! > 0 && set.carriedBy[i]! < 0) { if (!(K[i]! <= 1)) below = false; if (!(K[i]! >= 1)) above = false }
    if (below) return j
    if (above) return set.reference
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
  const set = roundSet(kset, feed.length), split = splitRounds(feed, set)
  checkLeft(feed, set, split)
  return split
}

const incipientSumMax = 1 + 1e-9 // xbuild:literal spec: model/phase-properties.md#online-phase-split, the end check's limit on Σ x_i K_i
const holdsMoles = (moles: Float64Array): boolean => { for (let i = 0; i < moles.length; i++) if (moles[i]! > 0) return true; return false }

/** The end check of the rounds: every phase that left satisfies Σ x_i K_i ≤ 1 + 1e-9 against the phases present, x the
 * composition the reference would have there (z_i/t_i, t_i = Σ_j β_j K_ij over the phases present, so it holds also where
 * the reference itself left). A phase above the limit should be there: the split has no answer, it isn't put back. */
const checkLeft = (feed: Float64Array, set: RoundSet, split: Split): void => {
  const phases = set.K.length
  let all = true
  for (let j = 0; j < phases; j++) if (!holdsMoles(split.moles[j]!)) all = false
  if (all) return
  const inSplit = (i: number) => feed[i]! > 0 && set.carriedBy[i]! < 0
  const held = new Float64Array(phases), t = new Float64Array(feed.length)
  for (let j = 0; j < phases; j++) for (let i = 0; i < feed.length; i++) if (inSplit(i)) held[j]! += split.moles[j]![i]!
  for (let i = 0; i < feed.length; i++) if (inSplit(i)) for (let j = 0; j < phases; j++) if (held[j]! > 0) t[i]! += held[j]! * set.K[j]![i]!
  for (let j = 0; j < phases; j++) {
    if (held[j]! > 0) continue
    let incipient = 0
    for (let i = 0; i < feed.length; i++) if (inSplit(i)) { const K = set.K[j]![i]!; if (K > 0) incipient += feed[i]! * K / t[i]! }
    if (!(incipient <= incipientSumMax)) throw new SplitNotConvergedError(`${set.ids[j]} left the split, but its incipient mole fractions against the phases present sum to ${incipient}, above ${incipientSumMax}`)
  }
}

const splitRounds = (feed: Float64Array, set: RoundSet): Split => {
  const bound = boundAbsent(feed, set)
  const split = bound === undefined ? splitFixed(feed, set) : undefined
  // Of several negative amounts the most negative leaves, one phase a round; at equal amounts the first in the set's
  // order, which is gas, oil, aqueous (k-table.ts).
  const absent = bound ?? mostNegative(split!.amounts)
  if (absent === undefined) return split!
  const iterations = split?.iterations ?? 0
  const phases = set.K.length, amounts = new Float64Array(phases)
  amounts[absent] = split?.amounts[absent] ?? 0
  if (phases === 2) {
    let sum = 0
    for (let i = 0; i < feed.length; i++) sum += feed[i]!
    amounts[1 - absent] = sum
    return { amounts, moles: absent === 0 ? [new Float64Array(feed.length), Float64Array.from(feed)] : [Float64Array.from(feed), new Float64Array(feed.length)], iterations }
  }
  const reduced = splitRounds(feed, without(set, absent)), moles: Float64Array[] = []
  for (let j = 0, r = 0; j < phases; j++) {
    if (j === absent) { moles.push(new Float64Array(feed.length)); continue }
    amounts[j] = reduced.amounts[r]!
    moles.push(reduced.moles[r++]!)
  }
  return { amounts, moles, iterations: iterations + reduced.iterations }
}

// The working arrays of one splitFixed (it neither calls itself nor hands them out); they grow with the component set.
let z = new Float64Array(0), k0 = new Float64Array(0), k1 = new Float64Array(0), active = new Int32Array(0)
let nf = 0, na = 0, rounding = 0
/** t of active component m at the free phases' β (b1 unread where one phase is free). */
const tAt = (b0: number, b1: number, m: number): number => (nf === 1 ? 1 + b0 * k0[m]! : 1 + (b0 * k0[m]! + b1 * k1[m]!))
// F with a bound on its rounding error (`rounding`, set beside it): a sum of na logarithm terms is exact to within
// (na + 1) ε Σ |z_i ln t_i| (Higham, Accuracy and Stability of Numerical Algorithms, 2nd ed., 4.2), and each
// t_i, a sum of nf products and 1, to within (nf + 1) ε (1 + Σ |β_a (K_ai − 1)|), which moves its logarithm by that over
// t_i. Without the second part a K of 1e13 on a trace (rf1's heaviest oil) left the bound below F's own noise, and the
// Armijo test halved the last, exact step for ever (RC-14 rf1, the splits saved at the stop: converged, never ended).
const functionAt = (b0: number, b1: number): number => {
  let value = 0, size = 0, inside = 0
  for (let m = 0; m < na; m++) {
    const q0 = b0 * k0[m]!, q1 = nf === 1 ? 0 : b1 * k1[m]!, ti = nf === 1 ? 1 + q0 : 1 + (q0 + q1), zi = z[m]!
    if (ti <= 0) { rounding = 0; return Number.POSITIVE_INFINITY }
    const term = zi * Math.log(ti)
    value -= term
    size += Math.abs(term)
    inside += zi * (1 + Math.abs(q0) + Math.abs(q1)) / ti
  }
  rounding = ((na + 1) * size + (nf + 1) * inside) * Number.EPSILON
  return value
}

// perf-props (D2-36): flat loops over the active components, K − 1 and z formed once per split, the one or two free
// phases' amounts in scalars: nothing is allocated between the feed and the answer.
const splitFixed = (feed: Float64Array, set: RoundSet): Split => {
  const nc = feed.length, phases = set.K.length, moles = set.K.map(() => new Float64Array(nc)), amounts = new Float64Array(phases)
  let total = 0
  for (let i = 0; i < nc; i++) total = total + feed[i]!
  if (total <= 0) return { amounts, moles, iterations: 0 }
  if (phases !== 2 && phases !== 3) throw new Error(`unsupported: a split with ${phases} phases`) // xbuild:literal one or two free phases
  if (z.length < nc) { z = new Float64Array(nc); k0 = new Float64Array(nc); k1 = new Float64Array(nc); active = new Int32Array(nc) }
  const free0 = set.reference === 0 ? 1 : 0, free1 = phases === 2 ? -1 : 3 - set.reference - free0 // xbuild:literal the row numbers 0, 1 and 2 sum to 3
  let activeTotal = 0
  na = 0; nf = phases - 1
  for (let i = 0; i < nc; i++) if (feed[i]! > 0 && set.carriedBy[i]! < 0) { active[na++] = i; activeTotal = activeTotal + feed[i]! }
  const K0 = set.K[free0]!, K1 = free1 < 0 ? K0 : set.K[free1]!
  for (let m = 0; m < na; m++) { const i = active[m]!; z[m] = feed[i]! / activeTotal; k0[m] = K0[i]! - 1; k1[m] = K1[i]! - 1 }
  // Start at the centre of the phase simplex (every β = 1/phases), not at β = 0. β = 0 puts the whole feed in the
  // reference phase, where t_i = 1: with the gas as reference and absent, and K against it spanning many decades, each
  // full Newton step from there only about doubles a liquid's β (t_i ≈ 1 + β K_i), so it takes some log2(β* K_max)
  // steps to reach the region where Newton converges quadratically. At the centre t_i = Σ_j K_ij / phases ≥ 1/phases
  // > 0 for every component, inside the domain, and every phase starts at a share the size of its amount.
  let b0 = 1 / phases, b1 = nf === 1 ? 0 : 1 / phases
  let iterations = 0, atEdge = false, tooCoarse = false
  for (; iterations < maxIterations; iterations++) {
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h10 = 0, h11 = 0
    for (let m = 0; m < na; m++) {
      const zi = z[m]!, a = k0[m]!
      if (nf === 1) { const ti = 1 + b0 * a; g0 -= zi * a / ti; h00 += zi * a * a / (ti * ti); continue }
      const b = k1[m]!, ti = 1 + (b0 * a + b1 * b), tt = ti * ti
      g0 -= zi * a / ti; h00 += zi * a * a / tt; h01 += zi * a * b / tt
      g1 -= zi * b / ti; h10 += zi * b * a / tt; h11 += zi * b * b / tt
    }
    let s0 = 0, s1 = 0
    if (nf === 1) s0 = -g0 / h00
    else { const det = h00 * h11 - h01 * h10; s0 = (-g0 * h11 + g1 * h01) / det; s1 = (-g1 * h00 + g0 * h10) / det }
    const slope = nf === 1 ? g0 * s0 : g0 * s0 + g1 * s1
    const f0 = functionAt(b0, b1), rounding0 = rounding
    // The page's rule: converged when the Newton decrement is below 1e-16 and every phase-fraction residual (the gradient)
    // is below 1e-8. The decrement alone weighs a phase by its share, and let an oil phase of 1e-11 through 1.2 % wrong
    // (RC-14 rf1, the stop at 286.75 s). A split that does not reach both has no answer. The decrement
    // (about the squared step) stops the loop while the step itself can still be ~√ε, so the last full step is taken
    // (where it keeps every t_i > 0): β is then the round-off root, not wherever the count of steps stopped. Without it
    // β jumps by up to ~1e-8 when that count changes, and the UV solve's (p, T) with it (D2-32, the F2 step's Newton).
    if (-slope < decrementMax && Math.abs(g0) < residualMax && Math.abs(g1) < residualMax) {
      if (Number.isFinite(functionAt(b0 + s0, b1 + s1))) { b0 += s0; b1 += s1 }
      break
    }
    // The decrement is met and the step moves no β, but the residual is not met: one double can't hold this β.
    if (-slope < decrementMax && b0 + s0 === b0 && b1 + s1 === b1) { tooCoarse = true; break }
    // Largest step that keeps every t_i > 0, shortened by the fraction-to-boundary rule (Nocedal and Wright, 16.6).
    let alpha = 1
    for (let m = 0; m < na; m++) {
      const d = nf === 1 ? s0 * k0[m]! : s0 * k0[m]! + s1 * k1[m]!
      if (d < 0) alpha = Math.min(alpha, fractionToBoundary * tAt(b0, b1, m) / -d)
    }
    // At the domain's edge with a phase negative: a component with a vanishing feed share and a large K bounds the
    // negative-flash domain (t_i > 0), and the minimum lies within round-off of that bound (a trace of TEG,
    // z = 3.6e-28, K_aq = 5.6e5, bounds the aqueous β of a dry condensate at −3.1e-4, RC-50). The fraction-to-boundary
    // step then only closes 99 % of the gap each time and the gradient never vanishes. The phase is absent; the caller
    // drops it and splits again (splitOnline).
    if (alpha < Math.sqrt(Number.EPSILON) && (b0 < 0 || b1 < 0 || b0 + b1 > 1)) { atEdge = true; break }
    // Armijo, up to the rounding of the two evaluations of F: near the minimum the decrease a Newton step promises
    // (λ²/2, still above the stopping test) can lie below the rounding of F, where the test without it halves an exact
    // step for ever and the solve stalls (20VA004 at F1, fix-split-f1).
    for (;;) {
      const next = functionAt(b0 + alpha * s0, b1 + alpha * s1)
      if (next <= f0 + armijo * alpha * slope + rounding0 + rounding) break
      alpha /= 2
      if (alpha < Number.EPSILON) { tooCoarse = true; break }
    }
    if (tooCoarse) break
    b0 += alpha * s0; b1 += alpha * s1
  }
  // Every split that one double can settle keeps its answer to the last bit; the rest go to the page's two doubles.
  const rows = nf === 1 ? [K0] : [K0, K1]
  const precise = tooCoarse || (!atEdge && iterations >= maxIterations) ? solveInTwoDoubles(z.slice(0, na), rows.map(K => Float64Array.from(active.subarray(0, na), i => K[i]!))) : undefined
  if (precise !== undefined) { b0 = precise.beta[0]!; b1 = precise.beta[1] ?? 0; iterations += precise.iterations }
  const reference = precise?.reference ?? 1 - (b0 + b1)
  for (let j = 0; j < phases; j++) amounts[j] = (j === set.reference ? reference : j === free0 ? b0 : b1) * activeTotal
  for (let m = 0; m < na; m++) {
    const i = active[m]!, xRef = z[m]! / (precise?.t[m] ?? tAt(b0, b1, m))
    for (let j = 0; j < phases; j++) if (amounts[j]! > 0) moles[j]![i] = (j === set.reference ? reference : j === free0 ? b0 : b1) * set.K[j]![i]! * xRef * activeTotal
  }
  for (let i = 0; i < nc; i++) { const j = set.carriedBy[i]!; if (j >= 0 && feed[i]! > 0) { moles[j]![i] = feed[i]!; amounts[j]! += feed[i]! } }
  return { amounts, moles, iterations }
}
