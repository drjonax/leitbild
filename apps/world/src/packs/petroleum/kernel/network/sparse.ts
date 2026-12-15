// Banded LU for the F2 iteration matrix I − γ h J (NUM, case-RC-47, D2-32 lever 1; brought forward from plan-RC-13).
// The declared Jacobian pattern (plus the diagonal) is ordered by reverse Cuthill–McKee, which narrows the band of the
// field (a block-tridiagonal line between two small platform blocks), and the permuted matrix is factored as a band
// with partial pivoting (the row exchanges widen the upper band by the lower one, as LAPACK gbtrf). Exact to
// round-off against the dense LU; no entry outside the pattern is stored, so the pattern must be complete. A row whose
// only pattern entry is its diagonal (a valve travel: dh/dt reads h alone) is eliminated first, exactly: its unknown is
// b_j / A_jj and its column's other entries move to the right side, so no row exchange mixes it with the coupled rows,
// whose round-off would otherwise swamp a travel near its stop (fix-travel-endstop).
import { ValidityEvent } from '../properties/validity.ts'
import type { JacobianPattern } from './integrator-f2.ts'

/** A symmetric permutation and the band it gives: `order[k]` is the original index at position k, `at` its inverse. */
export interface BandOrder { readonly size: number; readonly order: Int32Array; readonly at: Int32Array; readonly lower: number; readonly upper: number
  /** 1 where the row's only pattern entry is its diagonal (eliminated first, exactly). */
  readonly diagonalOnly: Uint8Array }

/** Reverse Cuthill–McKee on the pattern of A + Aᵀ (diagonal included); each component starts at a pseudo-peripheral
 * node (repeated breadth-first search from a least-degree node). */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const bandOrder = (pattern: JacobianPattern): BandOrder => {
  const n = pattern.size
  const adjacent = Array.from({ length: n }, () => new Set<number>()), diagonalOnly = new Uint8Array(n).fill(1)
  for (let j = 0; j < n; j++) for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) {
    const i = pattern.rows[k]!
    if (i >= n) throw new Error(`unsupported: pattern row ${i} outside a square system of ${n}`)
    if (i !== j) { adjacent[i]!.add(j); adjacent[j]!.add(i); diagonalOnly[i] = 0 }
  }
  const neighbours = adjacent.map(s => [...s].sort((a, b) => adjacent[a]!.size - adjacent[b]!.size || a - b))
  const placed = new Uint8Array(n), order: number[] = []
  // Breadth-first levels from `root` over unplaced nodes; the last level's least-degree node and the depth.
  const levels = (root: number): { last: number; depth: number } => {
    const seen = new Set([root])
    let level = [root], depth = 0
    for (;;) {
      const next: number[] = []
      for (const v of level) for (const w of neighbours[v]!) if (!placed[w] && !seen.has(w)) { seen.add(w); next.push(w) }
      if (next.length === 0) return { last: level.reduce((a, b) => (adjacent[b]!.size < adjacent[a]!.size ? b : a)), depth }
      level = next; depth++
    }
  }
  for (;;) {
    let root = -1
    for (let v = 0; v < n; v++) if (!placed[v] && (root < 0 || adjacent[v]!.size < adjacent[root]!.size)) root = v
    if (root < 0) break
    for (let { last, depth } = levels(root), guard = 0; guard < n; guard++) { const again = levels(last); if (again.depth <= depth) break; root = last; ({ last, depth } = again) }
    placed[root] = 1
    for (let head = order.push(root) - 1; head < order.length; head++) for (const w of neighbours[order[head]!]!) if (!placed[w]) { placed[w] = 1; order.push(w) }
  }
  order.reverse()
  const at = new Int32Array(n)
  order.forEach((v, k) => { at[v] = k })
  let lower = 0, upper = 0
  for (let j = 0; j < n; j++) for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) {
    const d = at[pattern.rows[k]!]! - at[j]!
    if (d > lower) lower = d
    if (-d > upper) upper = -d
  }
  return { size: n, order: Int32Array.from(order), at, lower, upper, diagonalOnly }
}

/** A band matrix in the permuted order, row-major, `width` = 2·lower + upper + 1 entries per row (room for the fill of
 * the row exchanges); `pivot` is set by `factorBanded`. `aside`: the entries (i, j, v), i ≠ j, in the column of a
 * diagonal-only row j, kept out of the band and applied to the right side. */
export interface BandMatrix { readonly band: BandOrder; readonly width: number; readonly values: Float64Array; readonly pivot: Int32Array; readonly aside: Array<readonly [number, number, number]> }

// spec: model/computational-design-review.md#field-coupling-and-integrator
export const createBandMatrix = (band: BandOrder): BandMatrix => {
  const width = 2 * band.lower + band.upper + 1
  return { band, width, values: new Float64Array(band.size * width), pivot: new Int32Array(band.size), aside: [] }
}

/** Adds v at (row i, column j) in the original order; an entry outside the band, or off the diagonal of a
 * diagonal-only row, is refused. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const addEntry = (m: BandMatrix, i: number, j: number, v: number): void => {
  if (i !== j && m.band.diagonalOnly[i]) throw new Error(`unsupported: entry (${i}, ${j}) in row ${i}, declared diagonal-only`)
  if (i !== j && m.band.diagonalOnly[j]) { m.aside.push([i, j, v]); return }
  const r = m.band.at[i]!, c = m.band.at[j]!, offset = c - r + m.band.lower
  if (c - r > m.band.upper || r - c > m.band.lower) throw new Error(`unsupported: entry (${i}, ${j}) outside the declared band`)
  m.values[r * m.width + offset]! += v
}

/** In place: L (unit, below) and U (above, band lower + upper) with partial pivoting. A zero pivot is a singular
 * iteration matrix (as the dense LU). */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const factorBanded = (m: BandMatrix): void => {
  const { values: a, width: w, pivot } = m, n = m.band.size, kl = m.band.lower, reach = kl + m.band.upper
  const index = (i: number, j: number) => i * w + j - i + kl
  for (let k = 0; k < n; k++) {
    const last = Math.min(n - 1, k + kl), right = Math.min(n - 1, k + reach)
    let p = k
    for (let i = k + 1; i <= last; i++) if (Math.abs(a[index(i, k)]!) > Math.abs(a[index(p, k)]!)) p = i
    pivot[k] = p
    if (!(a[index(p, k)]! !== 0)) throw new ValidityEvent('integrator-not-converged', `singular iteration matrix at band column ${k}`)
    if (p !== k) for (let j = k; j <= right; j++) { const t = a[index(k, j)]!; a[index(k, j)] = a[index(p, j)]!; a[index(p, j)] = t }
    const diagonal = a[index(k, k)]!
    for (let i = k + 1; i <= last; i++) {
      const l = (a[index(i, k)]! /= diagonal)
      if (l === 0) continue
      const rowI = index(i, 0), rowK = index(k, 0)
      for (let j = k + 1; j <= right; j++) a[rowI + j]! -= l * a[rowK + j]!
    }
  }
}

/** Solves the factored system in place; b and the answer in the original order. */
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const solveBanded = (m: BandMatrix, b: Float64Array): void => {
  const { values: a, width: w, pivot } = m, { size: n, order, lower: kl } = m.band, reach = kl + m.band.upper
  // The diagonal-only rows first: x_j = b_j / A_jj (row j untouched by the factorisation), its column to the right side.
  for (const [i, j, v] of m.aside) b[i]! -= v * (b[j]! / a[m.band.at[j]! * w + kl]!)
  const x = Float64Array.from(order, v => b[v]!)
  for (let k = 0; k < n; k++) {
    const p = pivot[k]!
    if (p !== k) { const t = x[k]!; x[k] = x[p]!; x[p] = t }
    const xk = x[k]!
    if (xk !== 0) for (let i = k + 1, last = Math.min(n - 1, k + kl); i <= last; i++) x[i]! -= a[i * w + k - i + kl]! * xk
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i]!
    const row = i * w - i + kl
    for (let j = i + 1, right = Math.min(n - 1, i + reach); j <= right; j++) s -= a[row + j]! * x[j]!
    x[i] = s / a[row + i]!
  }
  order.forEach((v, k) => { b[v] = x[k]! })
}
