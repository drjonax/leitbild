// Boundary test of kernel/equipment/drift.ts (HY-7): hand cases of (b) Nicklin and the HY-2 friction, and the (a) table
// against receipt:cdr-slip-closure-s2 (results.json at the pin: its mean state, the seabed sine ±0.001846722068 and the
// node counts from (a), 928 and 2759 of 3600). The mean state is the receipt's, a test double for the face.
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { buildDriftTable, colebrook, driftAtFace, homogeneousFriction, nicklinDrift, type DriftTableInputs } from './drift.ts'

const D = 0.23022
const g = 9.80665
const receiptMean = { gasDensity_kg_per_m3: 45.50908841179999, liquidDensity_kg_per_m3: 680.7169715157135, gasViscosity_Pa_s: 1.1955583732237663e-05, liquidViscosity_Pa_s: 0.00031776523284351554 }
const sine = 0.001846722068
const inputs: DriftTableInputs = { innerDiameter_m: D, wallRoughness_m: 4.5e-5, mean: receiptMean, sines: [sine], closure }
const table = buildDriftTable(inputs)
const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':').slice(0, 2).join(':') } }

describe('HY-7 hand cases', () => {
  const cases: ReadonlyArray<readonly [string, () => number, number]> = [
    ['(b) s = ((C0 − 1) j + 0.35 √(gD) sin θ)/α_l', () => nicklinDrift(closure, D, 0.2, 2, 1), (0.2 * 2 + 0.35 * Math.sqrt(g * D)) / 0.2],
    ['(b) divides by the holdup floor below it', () => nicklinDrift(closure, D, 1e-4, 0, 1), 0.35 * Math.sqrt(g * D) / 0.001],
    ['HY-2 laminar: 32 μ j / D²', () => homogeneousFriction(D, 4.5e-5, 100, 1e-3, 0.01), 32 * 1e-3 * 0.01 / (D * D)],
    ['HY-2 at j = 0 is 0', () => homogeneousFriction(D, 4.5e-5, 100, 1e-3, 0), 0],
    ['HY-2 turbulent: f ρ j|j|/(2D), sign of j', () => homogeneousFriction(D, 4.5e-5, 100, 1e-5, -3), -colebrook(100 * 3 * D / 1e-5, 4.5e-5 / D) * 100 * 9 / (2 * D)],
  ]
  test.each(cases)('%s', (_, run, expected) => expect(run()).toBeCloseTo(expected, 10))
  test('Colebrook satisfies its implicit equation', () => {
    const f = colebrook(1e6, 2e-4)
    expect(1 / Math.sqrt(f) + 2 * Math.log10(2e-4 / 3.7 + 2.51 / (1e6 * Math.sqrt(f)))).toBeCloseTo(0, 12)
  })
})

describe('HY-7 (a) table', () => {
  test.each([[sine, 928], [-sine, 2759]])('nodes from (a) at sin θ %p match the receipt (%p of 3600)', (s, count) => {
    expect(Math.abs(table.bySine.get(s)!.nodesFromA - count)).toBeLessThanOrEqual(1)
  })
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['riser faces take (b)', () => driftAtFace(table, 'riser', 1, 0.2, 2).closure, '(b)'],
    ['seabed faces take (a)', () => driftAtFace(table, 'seabed', sine, 0.07, 2.5).closure, '(a)'],
    ['zero flux: no drift', () => driftAtFace(table, 'seabed', sine, 0.07, 0).s_m_per_s, 0],
    ['below the |j| floor the drift tapers linearly', () => driftAtFace(table, 'seabed', sine, 0.07, 0.015).s_m_per_s / driftAtFace(table, 'seabed', sine, 0.07, 0.03).s_m_per_s, 0.5],
    ['reverse flow reads the mirrored table, signed', () => Math.sign(driftAtFace(table, 'seabed', sine, 0.07, -2.5).s_m_per_s), -1],
    ['a sine without a table is refused', () => outcome(() => driftAtFace(table, 'seabed', 0.05, 0.07, 2.5)), 'unsupported: no HY-7 (a) table for sin θ 0.05'],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 9) : expect(run()).toBe(expected))
  // CDR `tableInterpolation`: inputs clipped to the grid (holdup 0.002 to 0.95, |j| 0.03 to 20 m/s).
  const at = (liquidFraction: number, j: number) => driftAtFace(table, 'seabed', sine, liquidFraction, j)
  const [[lowHoldup, highHoldup], [, highFlux]] = [closure.tableHoldup, closure.tableMixtureFlux_m_per_s]
  test.each([
    ['a dry face', at(0, 2.5), at(lowHoldup, 2.5)], ['a dry face at round-off', at(-1e-14, 2.5), at(lowHoldup, 2.5)], ['a liquid fraction below the grid', at(1e-6, 2.5), at(lowHoldup, 2.5)],
    ['a liquid fraction above it', at(0.99, 2.5), at(highHoldup, 2.5)], ['a flux above it', at(0.07, 25), at(0.07, highFlux)],
  ])('%s reads the edge of the grid', (_, outside, edge) => {
    expect(outside.s_m_per_s).toBeCloseTo(edge.s_m_per_s, 9)
    expect(outside.tau_Pa_per_m!).toBeCloseTo(edge.tau_Pa_per_m!, 9)
  })
  test('a liquid fraction that is no number is refused', () => expect(() => at(Number.NaN, 2.5)).toThrow('unsupported'))
})
