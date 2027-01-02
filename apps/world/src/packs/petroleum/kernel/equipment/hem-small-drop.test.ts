// HY-4 at a small pressure drop: h_1 − h(p_2, s_1) subtracted term by term (choke.ts, `dropByTerms`). The value is the
// one by plain subtraction, to within that one's own rounding; the scatter over neighbouring states is smaller. The
// state is Carl-Gustaf's production manifold in RC-14 at 478 s, where the plain subtraction stopped the time step.
import { describe, expect, test } from 'bun:test'
import { loadPropertyTableS2, s2PropertyFace } from '../properties/table-s2/adapter.ts'
import { solvePS, stateAtPT } from '../properties/uv.ts'
import { hemFlux, mixtureOfState, type PsFlash } from './choke.ts'

const components = ['nitrogen', 'CO2', 'methane', 'ethane', 'propane', 'i-butane', 'n-butane', 'i-pentane', 'n-pentane', 'PC1_PC', 'PC2_PC', 'PC3_PC', 'PC4_PC', 'PC5_PC', 'PC6_PC', 'PC7_PC', 'PC8_PC', 'water', 'MEG', 'TEG', 'Na+', 'Cl-']
const N = Float64Array.from([0.005943459469997262, 0.029717346899986324, 0.7830513764796405, 0.07429326809996563, 0.03566077659998351, 0.006934037699996806, 0.011886958499994514, 0.004457602029997939, 0.004952881239997713, 0.017617564099991864, 0.008146868149996232, 0.004432734579997949, 0.0018782402699991359, 0.0009923806479995427, 0.00030881789299985735, 0.00006506180869996984, 0.0000013204507599993903, 0.009659305079995526, 0, 0, 0, 0], x => x * 2333)
const [p1, T1] = [5217630.759287442, 289.9636894478671]
const face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.CG.production-manifold')
const ps: PsFlash = (n, S, p, T) => solvePS(face, n, S, p, T, { tolerance: 1e-10, maxIterations: 50 })
const both = (p: number, dp: number) => { const m = mixtureOfState(face, stateAtPT(face, N, p, T1, true)), { enthalpyDropTo: _, ...byValue } = m; return [hemFlux(ps, byValue, p - dp), hemFlux(ps, m, p - dp)] as const }
/** Mean, and the largest distance from the straight line through the values, relative to the mean. */
const line = (v: ReadonlyArray<number>) => {
  const middle = (v.length - 1) / 2, mean = v.reduce((a, b) => a + b, 0) / v.length
  const slope = v.reduce((s, y, i) => s + (i - middle) * (y - mean), 0) / v.reduce((s, _, i) => s + (i - middle) ** 2, 0)
  return { mean, scatter: Math.max(...v.map((y, i) => Math.abs(y - mean - slope * (i - middle)) / mean)) }
}
const sweep = (p: number, dp: number) => { const v = Array.from({ length: 200 }, (_, k) => both(p + k * 8e-9, dp)); return { byValue: line(v.map(q => q[0])), byTerms: line(v.map(q => q[1])) } }

describe('HY-4 at a small drop', () => {
  test.each([100, 1e3, 1e5])('%d Pa: the same flow, within the old scatter, and less scatter', dp => {
    const { byValue, byTerms } = sweep(p1, dp)
    expect(Math.abs(byTerms.mean / byValue.mean - 1)).toBeLessThan(byValue.scatter)
    expect(byTerms.scatter).toBeLessThan(byValue.scatter / 2)
  })
  test('it stays h_1 − h(p_2, s_1), not Δp/ρ: the two differ by 0.29 % in flow at 113.5 Pa', () => {
    const m = mixtureOfState(face, stateAtPT(face, N, p1, T1, true))
    expect(Math.sqrt(2 * m.density_kg_per_m3 * 113.5) / hemFlux(ps, m, p1 - 113.5) - 1).toBeCloseTo(0.0029, 4)
  })
  test('across a grid line of the table (6 MPa) the parts on both sides add up', () => {
    const { byValue, byTerms } = sweep(6e6 + 60, 113.5)
    expect(Math.abs(byTerms.mean / byValue.mean - 1)).toBeLessThan(byValue.scatter)
    expect(byTerms.scatter).toBeLessThan(byValue.scatter / 2)
  })
})
