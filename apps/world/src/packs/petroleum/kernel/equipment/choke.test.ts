// Boundary test of kernel/equipment/choke.ts: the capped IEC gas form (HY-4, OA Q24) by hand, the rate-limited
// travel, the choke row of op01-cg-trees-chokes, and HEM against the ideal-gas isentropic nozzle, whose critical
// ratio (2/(γ+1))^(γ/(γ−1)) and small-drop limit C√(ρΔp) are closed forms. The PS flash is an ideal-gas test double.
import { describe, expect, test } from 'bun:test'
import type { FlashState } from '../properties/uv.ts'
import { chokeFlow, chokeOf, chokeTravelDerivative, createLawMonitor, createStartBranches, gasFormShare, travelAtScan, hemChokeFlux, hemCriticalRatio, hemFlow, hemFlux, type Choke, type ChokeCurveProps, type Mixture, type PsFlash } from './choke.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const noHem = (): never => { throw new Error('the gas form reads no HEM inlet') }
const choke: Choke = { tag: 'T', characteristic: 'equal-percentage', rangeability: 50, flowCoefficientMax_m2: 0.000408, pressureDropRatioFactor_fraction: 0.54, strokeTime_s: 60, positionerTimeConstant_s: 0.1 }
const inlet: ChokeCurveProps = { rate_Sm3_per_s: 1.5, inletPressure_Pa: 26.3e6, inletDensity_kg_per_m3: 200, inletEnthalpy_J_per_kg: 0, gamma: 1.65, hemCriticalRatio_fraction: 0.46, gasMassFraction: 0.96 }
const fgxt = 1.65 / 1.4 * 0.54
const iec = (f: number, xs: number) => 0.000408 * f * (1 - xs / (3 * fgxt)) * Math.sqrt(xs * 26.3e6 * 200)

describe('choke flow (HY-4 gas branch, capped)', () => {
  const f37 = 50 ** (0.37 - 1)
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['choked at the HEM cap 0.46 < F_γ x_T', () => chokeFlow(choke, 0.37, inlet, 4.98e6, noHem).massFlow_kg_per_s, iec(f37, 0.46)],
    ['subcritical below the cap: x_s = x', () => chokeFlow(choke, 0.37, inlet, 26.3e6 * 0.9, noHem).massFlow_kg_per_s, iec(f37, 0.1)],
    ['F_γ x_T binds when the cap lies above it', () => chokeFlow(choke, 1, { ...inlet, hemCriticalRatio_fraction: 0.9 }, 1e6, noHem).massFlow_kg_per_s, iec(1, fgxt)],
    ['zero travel is shut', () => chokeFlow(choke, 0, inlet, 4.98e6, noHem).regime, 'shut'],
    ['Δp ≤ 0 is refused', () => outcome(() => chokeFlow(choke, 0.37, inlet, 26.3e6, noHem)), 'unsupported'],
    ['travel: full stroke rate when far from the demand', () => chokeTravelDerivative(choke, 1, 0.2), 1 / 60],
    ['travel: linear zone near the demand', () => chokeTravelDerivative(choke, 0.3701, 0.37), 0.0001 / 0.1],
    ['travel: at rest on the demand', () => chokeTravelDerivative(choke, 0.37, 0.37), 0],
    ['travel: at rest at each stop (E-2)', () => [chokeTravelDerivative(choke, 0, 0), chokeTravelDerivative(choke, 1, 1)], [0, 0]],
    ['travel: off a stop at the stroke rate', () => [chokeTravelDerivative(choke, 1, 0), chokeTravelDerivative(choke, 0, 1)], [1 / 60, -1 / 60]],
    ['a scan puts a closing travel at its stop within one scan of stroke (1/600), not before', () => [0.0016, 0.0017].map(h => travelAtScan(choke, 0, h, 0.1)), [0, 0.0017]],
    ['a scan puts an opening travel at its stop; a demand between the stops is left alone', () => [travelAtScan(choke, 1, 0.999, 0.1), travelAtScan(choke, 0.0005, 0.001, 0.1)], [1, 0.001]],
    ['block row: C, x_T, stroke of 13HV0004-P01', () => { const c = chokeOf('OP01.CG.13HV0004-P01'); return [c.flowCoefficientMax_m2, c.pressureDropRatioFactor_fraction, c.strokeTime_s] }, [0.000408, 0.54, 60]],
    ['block row: a tag without a well number is refused', () => outcome(() => chokeOf('OP01.CG.13HV0004')), 'unsupported'],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 12) : expect(run()).toEqual(expected))
})

// Ideal gas, γ = 1.4, M = 0.02 kg/mol, T1 = 300 K, p1 = 5 MPa: PS flash T_t = T1 (p_t/p1)^((γ−1)/γ).
const R = 8.314462618
const [gamma, M, T1, p1] = [1.4, 0.02, 300, 5e6]
const cp = gamma / (gamma - 1) * R
const ps: PsFlash = (N, _S, p, _T) => {
  const T = T1 * (p / p1) ** ((gamma - 1) / gamma)
  const split = { phases: ['gas' as const], amounts: N, moles: [N], iterations: 0 }, phases = [{ phase: 'gas' as const, moles: N[0]!, molarMass_kg_per_mol: M, molarVolume_m3_per_mol: R * T / p, molarEnthalpy_J_per_mol: cp * T, massDensity_kg_per_m3: p * M / (R * T) }]
  return { pressure_Pa: p, temperature_K: T, split, phases, gasVolumeFraction: 1, iterations: 0, held: { split, phases } } satisfies FlashState // one phase: held = reported (D2-71)
}
const gasInlet: Mixture = { pressure_Pa: p1, temperature_K: T1, component_mol: Float64Array.of(1), mass_kg: M, gasMassFraction: 1, density_kg_per_m3: p1 * M / (R * T1), enthalpy_J_per_kg: cp * T1 / M, entropy_J_per_K: 0 }

describe('HEM (HY-4) against the ideal-gas nozzle', () => {
  const critical = 1 - (2 / (gamma + 1)) ** (gamma / (gamma - 1))
  const read: number[] = []
  const counting: PsFlash = (N, S, p, T) => { read.push(1 - p / p1); return ps(N, S, p, T) }
  test('critical ratio 1 − (2/(γ+1))^(γ/(γ−1)), searched on [0, 0.9]', () => expect(hemCriticalRatio(ps, gasInlet, 0.9)).toBeCloseTo(critical, 7))
  test('D2-21: a bound below the argmax returns the bound and reads no drop past it', () => {
    read.length = 0
    expect(hemCriticalRatio(counting, gasInlet, 0.3)).toBeCloseTo(0.3, 7)
    expect(Math.max(...read)).toBeLessThanOrEqual(0.3)
  })
  test('small drop: ṁ → C √(ρ Δp) (C_dA_t = C/√2)', () => {
    const dp = p1 * 1e-5
    expect(hemFlow(ps, gasInlet, 0.01, p1 - dp) / (0.01 * Math.sqrt(gasInlet.density_kg_per_m3 * dp))).toBeCloseTo(1, 4)
  })
  test('a link past the HEM maximum: the critical flow C/√2 · G(p_t*), the same at every lower p_2, capped by the bore', () => {
    const most = 0.01 / Math.SQRT2 * hemFlux(ps, gasInlet, p1 * (1 - critical))
    for (const p2 of [1 - critical - 1e-3, 0.3, 0.05]) expect(hemFlow(ps, gasInlet, 0.01, p1 * p2) / most).toBeCloseTo(1, 12)
    expect(hemFlow(ps, gasInlet, 0.01, p1 * 0.3, 0.001) / hemFlux(ps, gasInlet, p1 * (1 - critical))).toBeCloseTo(0.001, 12)
  })
  test('D2-22 at a choke: subcritical G(p_2) below the maximum', () => expect(hemChokeFlux(ps, gasInlet, p1 * 0.8)).toEqual({ flux_kg_per_m2_s: hemFlux(ps, gasInlet, p1 * 0.8), regime: 'hy4-hem-subcritical' }))
  test('D2-22 at a choke: critical G(p_t*) past it, the search reading only drops up to p_2', () => {
    read.length = 0
    const G = hemChokeFlux(counting, gasInlet, p1 * 0.3)
    expect(G.regime).toBe('hy4-hem-critical')
    expect(G.flux_kg_per_m2_s).toBeCloseTo(hemFlux(ps, gasInlet, p1 * (1 - critical)), 6)
    expect(Math.max(...read)).toBeLessThanOrEqual(0.7 + 2 ** -20)
  })
  test('D2-22: chokeFlow below 0.8 is C f(h)/√2 · the HEM flux of its inlet', () => {
    const hemInlet = { ...inlet, inletPressure_Pa: p1, gasMassFraction: 0.79 }
    const flow = chokeFlow(choke, 1, hemInlet, p1 * 0.8, () => ({ ps, mixture: gasInlet }))
    expect(flow).toEqual({ massFlow_kg_per_s: 0.000408 / Math.SQRT2 * hemFlux(ps, gasInlet, p1 * 0.8), regime: 'hy4-hem-subcritical' })
  })
})

test('D2-15 monitor: min, max and each crossing of 0.8 with its step; a crossing flags', () => {
  const monitor = createLawMonitor()
  ;[0.75, 0.79, 0.81, 0.78].forEach((x, step) => monitor.record('20HV5001', x, step))
  expect(monitor.report()).toEqual([{ linkId: '20HV5001', minGasMassFraction: 0.75, maxGasMassFraction: 0.81, crossings: [{ step: 2, to: 'iec-gas-capped' }, { step: 3, to: 'hy4-hem-subcritical' }], flagged: true }])
})

describe('D2-31: HY-4 branch held through init’s start integration only', () => {
  test('a link crossing 0.8 in the start integration keeps its t = 0 branch and the excursion is recorded', () => {
    const b = createStartBranches()
    b.set(true)
    expect(b.branchOf('HV-link', 0.732)).toBe('hy4-hem-subcritical')
    b.record('HV-link', 0.732); b.record('HV-link', 0.80003)
    expect(b.branchOf('HV-link', 0.80003)).toBe('hy4-hem-subcritical')
    b.set(false)
    expect(b.report()).toEqual([{ linkId: 'HV-link', branch: 'hy4-hem-subcritical', minimum: 0.732, maximum: 0.80003, crossedSwitch: true }])
  })
  test('outside the start integration the real switch applies (no held branch, nothing recorded)', () => {
    const b = createStartBranches()
    expect(b.branchOf('HV-link', 0.81)).toBeUndefined()
    b.record('HV-link', 0.81)
    expect(b.report()).toEqual([])
  })
})

describe('CR-42: HY-4 passes from HEM to the gas form over gas mass fractions 0.80 to 0.90', () => {
  const flow = (gasMassFraction: number) => chokeFlow(choke, 1, { ...inlet, inletPressure_Pa: p1, gasMassFraction }, p1 * 0.8, () => ({ ps, mixture: gasInlet }))
  const [hem, gas] = [flow(0.79), flow(0.96)]
  test('the share: 0 at 0.80, 1/2 at 0.85, 1 at 0.90, flat at both ends', () => {
    expect([0.5, 0.8, 0.9, 1].map(gasFormShare)).toEqual([0, 0, 1, 1])
    expect(gasFormShare(0.85)).toBeCloseTo(0.5, 12)
    expect([gasFormShare(0.8001) / 1e-4, (1 - gasFormShare(0.8999)) / 1e-4].every(slope => slope < 0.04)).toBe(true)
  })
  test('the flow: the two forms at the ends and their mean in the middle', () => {
    expect([hem.regime, gas.regime, flow(0.85).regime]).toEqual(['hy4-hem-subcritical', 'iec-gas-capped', 'hy4-blend'])
    expect(hem.massFlow_kg_per_s).not.toBeCloseTo(gas.massFlow_kg_per_s, 3)
    expect(flow(0.8).massFlow_kg_per_s).toBe(hem.massFlow_kg_per_s)
    expect(flow(0.9).massFlow_kg_per_s).toBe(gas.massFlow_kg_per_s)
    expect(flow(0.85).massFlow_kg_per_s).toBeCloseTo((hem.massFlow_kg_per_s + gas.massFlow_kg_per_s) / 2, 9)
  })
})
