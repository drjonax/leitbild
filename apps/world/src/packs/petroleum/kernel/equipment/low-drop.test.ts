// CR-50: the flow law below Δp_reg, the end link either way, and the shortened Newton update. The manifold state is
// Carl-Gustaf's in RC-14, which stopped at 2 373.45 s because the departure link had no law at zero drop.
import { describe, expect, test } from 'bun:test'
import { loadPropertyTableS2, s2PropertyFace } from '../properties/table-s2/adapter.ts'
import { stateAtPT } from '../properties/uv.ts'
import { createBdf2Integrator, type ImplicitKernelSystem } from '../network/integrator-f2.ts'
import { endLinkFlow, endLinkFlowEitherWay, type EndLink, type LinkSide } from './line.ts'
import { fractionToZero, lowDropFlow, lowDropLimit_Pa } from './low-drop.ts'

const root = (drop: number) => 3 * Math.sqrt(drop)

describe('lowDropFlow', () => {
  const limit = lowDropLimit_Pa()
  test('the page\'s 5 Pa', () => expect(limit).toBe(5))
  test('at and above the limit the law itself, untouched', () => expect([limit, 7, 113.5].map(d => lowDropFlow(d, root))).toEqual([limit, 7, 113.5].map(root)))
  test('a square root: a = 5/4', () => { for (const s of [0.1, 0.5, 0.9]) expect(lowDropFlow(s * limit, root) / (root(limit) * (1.25 * s - 0.25 * s ** 3)) - 1).toBeCloseTo(0, 12) })
  test('zero at zero, with a finite slope a W_reg/Δp_reg', () => { expect(lowDropFlow(0, root)).toBe(0); expect(lowDropFlow(1e-6, root) / 1e-6).toBeCloseTo(1.25 * root(limit) / limit, 9) })
  test('value and slope meet the law at the limit', () => {
    const h = 1e-5, below = (lowDropFlow(limit, root) - lowDropFlow(limit - h, root)) / h
    expect(below).toBeCloseTo(root(limit) / (2 * limit), 5)
  })
})

describe('an end link either way', () => {
  const components = ['nitrogen', 'CO2', 'methane', 'ethane', 'propane', 'i-butane', 'n-butane', 'i-pentane', 'n-pentane', 'PC1_PC', 'PC2_PC', 'PC3_PC', 'PC4_PC', 'PC5_PC', 'PC6_PC', 'PC7_PC', 'PC8_PC', 'water', 'MEG', 'TEG', 'Na+', 'Cl-']
  const N = Float64Array.from([0.005943459469997262, 0.029717346899986324, 0.7830513764796405, 0.07429326809996563, 0.03566077659998351, 0.006934037699996806, 0.011886958499994514, 0.004457602029997939, 0.004952881239997713, 0.01761756409999186, 0.0008, 0.0004, 0.0002, 0.0001, 0.00005, 0.00002, 0.00001, 0.012, 0.006, 0, 0, 0])
  const face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.CG.production-manifold')
  const settings = { tolerance: 1e-10, maxIterations: 50 }
  const link: EndLink = { end: 'from', valveTag: 'ESDV', volumeId: 'V', characteristic: 'open', valveCoefficientMax_m2: 0.2, pressureDropRatioFactor_fraction: undefined, pipeLength_m: 1, pipeCoefficient_m2: 0.5, boreArea_m2: 1, seriesCoefficient_m2: 0.18, throatArea: 'C/sqrt2 (W2-14)' } as unknown as EndLink
  const travelLink = { ...link, characteristic: 'linear' } as EndLink
  const at = (p: number, donor: LinkSide['donor'] = 'vessel'): LinkSide => ({ state: stateAtPT(face, N, p, 289.96, true), face, donor })
  const p = 6.6e6, flow = (a: LinkSide, b: LinkSide) => endLinkFlowEitherWay(travelLink, a, b, 1, settings, () => 'hy4-hem-subcritical')
  test.each([0.033, 1, 4, 20, 113.5])('%d Pa: swapping the sides turns the sign and keeps the size', drop => {
    const [high, low] = [at(p + drop), at(p)], there = flow(high, low), back = flow(low, high)
    expect(back.flow.enthalpy_W).toBe(-there.flow.enthalpy_W)
    expect([...back.flow.component_mol_per_s].map(v => v + 0)).toEqual([...there.flow.component_mol_per_s].map(v => -v + 0))
    expect([there.source, back.source]).toEqual([high, high])
    expect(there.flow.component_mol_per_s[2]!).toBeGreaterThan(0)
  })
  test('zero difference: no flow, no refusal', () => expect(flow(at(p), at(p)).flow.component_mol_per_s.every(v => v === 0)).toBe(true))
  test('at the limit and above, the flow is endLinkFlow\'s to the last digit', () => {
    for (const drop of [6, 113.5, 1e4]) expect(flow(at(p + drop), at(p)).flow).toEqual(endLinkFlow(travelLink, at(p + drop), at(p).state, 1, settings, () => 'hy4-hem-subcritical').flow)
  })
})

describe('the Newton update that would carry a link across zero', () => {
  const link = (drop_Pa: number) => ({ drop_Pa, limit_Pa: 5 })
  test('the first link to cross from beyond the limit sets the fraction', () => {
    expect(fractionToZero([link(100), link(50)], [link(-100), link(-10)])).toBe(0.5)
    expect(fractionToZero([link(100)], [link(3)])).toBeUndefined()
    expect(fractionToZero([link(4)], [link(-4)])).toBeUndefined() // from inside the cubic: no shortening
  })
  test('two tanks whose feed stops: the bare square root has no law past zero; with the cubic and the landing the link settles at zero', () => {
    // dp1 = −k W, dp2 = +k W on a stiff link, from 113.5 Pa.
    let y = Float64Array.of(113.5, 0), last = 113.5, seen = Number.POSITIVE_INFINITY
    const W = (d: number) => Math.sign(d) * lowDropFlow(Math.abs(d), q => 5 * Math.sqrt(q))
    const system: ImplicitKernelSystem = {
      size: 2, state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
      derivative: (_, x, dy) => { last = x[0]! - x[1]!; seen = Math.min(seen, last); const w = 1000 * W(last); dy[0] = -w; dy[1] = w },
      evaluate: () => {}, scan: () => {}, pattern: () => ({ size: 2, columnStart: Int32Array.of(0, 2, 4), rows: Int32Array.of(0, 1, 0, 1) }), scale: () => new Float64Array(2).fill(1000),
      donorSides: () => new Int8Array(0), endStops: () => [], phaseState: () => [], linkDrops: () => [{ drop_Pa: last, limit_Pa: 5 }],
    }
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 8, contractionLimit: 0.5 } }).advance(system, 0, 1)
    expect(Math.abs(y[0]! - y[1]!)).toBeLessThan(1e-6)
    expect(y[0]! + y[1]!).toBeCloseTo(113.5, 9)
    expect(report.diagnostics.shortenedToZero).toBeGreaterThan(0)
  })
})
