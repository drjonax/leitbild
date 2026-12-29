// Boundary test of kernel/equipment/well.ts: the producer row at rf1 (choke instance tag, curve, kg per Sm3 of
// the hot-reference wellhead stream at the plateau rate), and the rate root by hand: with the choke inlet held equal at
// both curve points the choked IEC flow W0 is constant, so q = W0/k. Curve properties and the manifold are doubles.
import { describe, expect, test } from 'bun:test'
import type { FlashState } from '../properties/uv.ts'
import { iecGasFlow, inherentCharacteristic, type Choke, type ChokeCurveProps } from './choke.ts'
import { wellAtPoint, wellPoint, type Well, type WellCurve, type WellPoint } from './well.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const choke: Choke = { tag: 'C', characteristic: 'equal-percentage', rangeability: 50, flowCoefficientMax_m2: 0.000408, pressureDropRatioFactor_fraction: 0.54, strokeTime_s: 60, positionerTimeConstant_s: 0.1 }
const props = (rate_Sm3_per_s: number): ChokeCurveProps => ({ rate_Sm3_per_s, inletPressure_Pa: 26.3e6, inletDensity_kg_per_m3: 200, inletEnthalpy_J_per_kg: 1e5, gamma: 1.65, hemCriticalRatio_fraction: 0.46, gasMassFraction: 0.96 })
const read: number[] = []
const curveOf = (rates: ReadonlyArray<number>): WellCurve => ({ rates, point: k => { read.push(k); return props(rates[k]!) }, hem: () => { throw new Error('not read') } })
const curve = curveOf([1, 2])
const well: Well = { wellId: 'OP01.CG.P01', chokeTag: 'C', curve: [1, 2].map(q => ({ rate_Sm3_per_s: q, wellheadPressure_Pa: 26.3e6, wellheadTemperature_K: 300 + q })), moleFraction_mol_per_mol: [0.5, 0.5], massPerStandardVolume_kg_per_Sm3: 1.05, molesPerStandardVolume_mol_per_Sm3: 50 }
const manifold = { pressure_Pa: 4.98e6 } as FlashState
const low: Well = { ...well, curve: [{ ...well.curve[0]!, rate_Sm3_per_s: 0 }, ...well.curve] }
const shutIn = (p: WellPoint) => [p.rate_Sm3_per_s, p.regime, p.wellheadPressure_Pa, p.flow.component_mol_per_s[0]! + p.flow.enthalpy_W]
const W0 = iecGasFlow(0.000408 * inherentCharacteristic('equal-percentage', 0.42), 0.54, 1.65, 26.3e6, 200, (26.3e6 - 4.98e6) / 26.3e6, 0.46)

describe('well point', () => {
  const point = wellPoint(well, curve, choke, 0.42, manifold)
  const rf1 = wellAtPoint('OP01.CG.P01', 'rf1')
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['the hand root lies on the curve', () => W0 / 1.05 > 1 && W0 / 1.05 < 2, true],
    ['q = W0/k', () => point.rate_Sm3_per_s, W0 / 1.05],
    ['wellhead T linear in rate', () => point.wellheadTemperature_K, 300 + W0 / 1.05],
    ['moles in = q · mol per Sm3', () => point.flow.component_mol_per_s[0]! + point.flow.component_mol_per_s[1]!, 50 * W0 / 1.05],
    ['enthalpy in = ṁ h_wellhead (isenthalpic choke)', () => point.flow.enthalpy_W, W0 * 1e5],
    ['between zero rate and the first flowing point: q = W/k', () => wellPoint(low, curveOf([0, 1, 2]), choke, 0.01, manifold).rate_Sm3_per_s, W0 / 1.05 * inherentCharacteristic('equal-percentage', 0.01) / inherentCharacteristic('equal-percentage', 0.42)],
    ['a root past the last flowing point raises', () => outcome(() => wellPoint(well, curve, choke, 1, manifold)), 'unsupported'],
    ['a shut choke: no flow, the wellhead closed in', () => shutIn(wellPoint(low, curveOf([0, 1, 2]), choke, 0, manifold)), [0, 'shut', 26.3e6, 0]],
    ['a manifold above the closed-in wellhead: no flow into the well', () => shutIn(wellPoint(low, curveOf([0, 1, 2]), choke, 0.42, { pressure_Pa: 26.4e6 } as FlashState)), [0, 'shut', 26.3e6, 0]],
    ['rf1 row: choke instance tag', () => rf1.chokeTag, 'OP01.CG.13HV0004-P01'],
    ['rf1 row: 10 flowing points from 0.25 to 4.52 Sm3/s behind the closed-in one', () => [rf1.curve.length, rf1.curve[1]!.rate_Sm3_per_s, rf1.curve.at(-1)!.rate_Sm3_per_s], [11, 0.25, 4.52]],
    ['rf1 row: closed in at the restart keys, not the curve\'s static bound', () => rf1.curve[0], { rate_Sm3_per_s: 0, wellheadPressure_Pa: 27.0e6, wellheadTemperature_K: 280.6 }],
    ['rf1 row: kg per Sm3 = 1.57733819 / 1.5', () => rf1.massPerStandardVolume_kg_per_Sm3, 1.57733819 / 1.5],
    ['a well id off the tag rule is refused', () => outcome(() => wellAtPoint('P01', 'rf1')), 'unsupported'],
    ['D2-21: the root reads only the points it brackets (q in [1, 2] of 0.5 … 8)', () => {
      const wide: Well = { ...well, curve: [0.5, 1, 2, 4, 8].map(q => ({ rate_Sm3_per_s: q, wellheadPressure_Pa: 26.3e6, wellheadTemperature_K: 300 + q })) }
      read.length = 0
      const q = wellPoint(wide, curveOf([0.5, 1, 2, 4, 8]), choke, 0.42, manifold).rate_Sm3_per_s
      return [q, [...new Set(read)].sort()]
    }, [W0 / 1.05, [1, 2]]],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 9) : expect(run()).toEqual(expected))
})
