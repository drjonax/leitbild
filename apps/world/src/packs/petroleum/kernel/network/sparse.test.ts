// The banded LU at its boundary: on a field-shaped pattern (two dense platform blocks, a block-tridiagonal line of cells
// and faces between them, each end coupled to its platform, the platforms first as field.ts lays them out) the reverse
// Cuthill–McKee band is narrow, and the banded solve of I − γ h J equals the dense LU's to round-off; entries outside the
// band are refused, a zero pivot is a singular iteration matrix.
import { describe, expect, test } from 'bun:test'
import { ValidityEvent } from '../properties/validity.ts'
import { factorDense, solveDense, type JacobianPattern } from './integrator-f2.ts'
import { addEntry, bandOrder, createBandMatrix, factorBanded, solveBanded } from './sparse.ts'

type Block = readonly [number, number, number, number]
const patternOf = (size: number, blocks: ReadonlyArray<Block>): JacobianPattern => {
  const rows = Array.from({ length: size }, () => new Set<number>())
  for (const [r0, r1, c0, c1] of blocks) for (let c = c0; c < c1; c++) for (let r = r0; r < r1; r++) rows[c]!.add(r)
  const columnStart = new Int32Array(size + 1), flat: number[] = []
  rows.forEach((set, c) => { flat.push(...[...set].sort((a, b) => a - b)); columnStart[c + 1] = flat.length })
  return { size, columnStart, rows: Int32Array.from(flat) }
}
/** Platform A (a states), platform B (b states), then `cells` line cells of `m` states with a face state between. */
const fieldShaped = (a: number, b: number, cells: number, m: number) => {
  const cell = (k: number) => a + b + k * (m + 1), face = (k: number) => cell(k) + m
  const size = a + b + cells * (m + 1) - 1, blocks: Block[] = [[0, a, 0, a], [a, a + b, a, a + b]]
  for (let k = 0; k < cells; k++) {
    for (const j of [k - 1, k, k + 1]) if (j >= 0 && j < cells) blocks.push([cell(k), cell(k) + m, cell(j), cell(j) + m])
    for (const f of [k - 1, k]) if (f >= 0 && f < cells - 1) blocks.push([cell(k), cell(k) + m, face(f), face(f) + 1])
    if (k < cells - 1) blocks.push([face(k), face(k) + 1, cell(k), cell(k + 1) + m])
  }
  blocks.push([0, a, cell(0), cell(0) + m], [cell(0), cell(0) + m, 0, a], [a, a + b, cell(cells - 1), cell(cells - 1) + m], [cell(cells - 1), cell(cells - 1) + m, a, a + b])
  return patternOf(size, blocks)
}
/** Deterministic values in (−1, 1) (a linear congruential sequence), scaled per column over 12 decades as the field's. */
const values = (pattern: JacobianPattern, seed: number) => {
  let s = seed
  const next = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1
  const n = pattern.size, J = new Float64Array(n * n)
  for (let j = 0; j < n; j++) { const scale = 10 ** (12 * ((j * 7) % 13) / 13 - 6); for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) J[pattern.rows[k]! * n + j] = next() * scale }
  return { J, rhs: Float64Array.from({ length: n }, next) }
}

describe('banded LU against the dense LU', () => {
  test.each([[30, 21, 60, 23, 0.5, 0.1], [30, 21, 60, 23, 1, 0.1], [5, 3, 8, 4, 2 / 3, 0.5]])('platforms %p + %p states, %p cells of %p: γh %p, band below %p of n', (a, b, cells, m, gammaH, share) => {
    const pattern = fieldShaped(a, b, cells, m), n = pattern.size, band = bandOrder(pattern)
    expect(band.lower + band.upper).toBeLessThan(share * n)
    const { J, rhs } = values(pattern, n)
    const dense = new Float64Array(n * n), banded = createBandMatrix(band)
    for (let j = 0; j < n; j++) for (let k = pattern.columnStart[j]!; k < pattern.columnStart[j + 1]!; k++) { const r = pattern.rows[k]!; dense[r * n + j] = -gammaH * J[r * n + j]!; addEntry(banded, r, j, -gammaH * J[r * n + j]!) }
    for (let i = 0; i < n; i++) { dense[i * n + i]! += 1; addEntry(banded, i, i, 1) }
    const x = Float64Array.from(rhs), z = Float64Array.from(rhs)
    solveDense(dense, factorDense(dense, n), x)
    factorBanded(banded)
    solveBanded(banded, z)
    const top = x.reduce((t, v) => Math.max(t, Math.abs(v)), 0)
    const worst = x.reduce((t, v, i) => Math.max(t, Math.abs(v - z[i]!)), 0) / top
    expect(worst).toBeLessThan(1e-11)
  })
  test('an entry outside the band is refused; a zero pivot is a singular iteration matrix', () => {
    const band = bandOrder(fieldShaped(5, 3, 8, 4))
    const m = createBandMatrix(band)
    const far = (i: number) => band.order[i]!
    expect(() => addEntry(m, far(0), far(band.size - 1), 1)).toThrow('outside the declared band')
    let raised: unknown
    try { factorBanded(m) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('integrator-not-converged')
  })
})
