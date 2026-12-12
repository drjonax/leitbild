// Carl-Gustaf producers (FA, case-RC-47; interface by SE, xbuild 2026-12-12-s2). Algebraic, no state: each producer is
// a quasi-steady point on `op01-cg-wells#deliverabilityCurvePlateau` (flowing points only, linear in rate between them,
// never extrapolated), solved with its choke inside the right-hand side against the live manifold pressure. The choke
// inlet properties are computed once per flowing point at init on `cg-wellstream` (plan-RC-47 Wells). The wellstream
// is the point's `op01-field-hot-reference#fieldStreams[streamId=cg-wellhead]`, at the plateau rate per well.
import { one } from '../../blocks/reader.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01CgWells } from '../../blocks/op01-cg-wells.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01ProductionProfilesCg } from '../../blocks/op01-production-profiles-cg.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { solvePS, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import { chokeFlow, hemCriticalRatio, mixtureAt, type Choke, type ChokeCurveProps, type ChokeRegime } from './choke.ts'
import { bracketedRoot } from './drift.ts'

/** One producer as the curve gives it: flowing wellhead pressure and temperature against rate. */
export interface Well {
  readonly wellId: string
  readonly chokeTag: string
  /** Flowing points of the curve in rate order (rate > 0), as the block states them. */
  readonly curve: ReadonlyArray<{ readonly rate_Sm3_per_s: number; readonly wellheadPressure_Pa: number; readonly wellheadTemperature_K: number }>
  /** Wellstream composition (FL-CG-A with W-COND), op01-fluid-basis#components order. */
  readonly moleFraction_mol_per_mol: ReadonlyArray<number>
  /** Mass and moles of wellstream per standard m3 of gas: the hot-reference wellhead stream over the plateau rate. */
  readonly massPerStandardVolume_kg_per_Sm3: number
  readonly molesPerStandardVolume_mol_per_Sm3: number
}

/** The well-and-choke point at a choke travel and manifold state; `flow` enters the manifold. */
export interface WellPoint {
  readonly wellId: string
  readonly rate_Sm3_per_s: number
  readonly wellheadPressure_Pa: number
  readonly wellheadTemperature_K: number
  readonly regime: ChokeRegime
  readonly flow: InventoryFlow
}

/** The producer `OP01.CG.P<nn>` at `pointId`: the curve's flowing points, the point's wellhead stream. */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellAtPoint = (wellId: string, pointId: string): Well => {
  const nn = /^OP01\.CG\.P(\d+)$/.exec(wellId)?.[1]
  if (nn === undefined) throw new Error(`unsupported: ${wellId} is not a Carl-Gustaf producer (op01-cg-wells#producerTagRule)`)
  const choke = one(op01CgTreesChokes.get('valves'), v => v.service === 'choke', 'op01-cg-trees-chokes#valves[service=choke]')
  const stream = one(op01FieldHotReference.get('fieldStreams'), s => s.streamId === 'cg-wellhead' && s.pointId === pointId, `op01-field-hot-reference#fieldStreams[streamId=cg-wellhead,pointId=${pointId}]`)
  const molarMass = molarMassesAtPin()
  const mixtureMolarMass = stream.moleFraction_mol_per_mol.reduce((sum, x, i) => sum + x * molarMass[i]!, 0)
  const rate = op01ProductionProfilesCg.get('plateauGasRatePerWell_Sm3_per_s')
  return {
    wellId, chokeTag: `OP01.CG.${choke.tag.replace('{nn}', nn)}`, moleFraction_mol_per_mol: stream.moleFraction_mol_per_mol,
    curve: op01CgWells.get('deliverabilityCurvePlateau').filter(p => p.gasRate_Sm3_per_s > 0).map(p => ({ rate_Sm3_per_s: p.gasRate_Sm3_per_s, wellheadPressure_Pa: p.wellheadPressure_Pa, wellheadTemperature_K: p.wellheadTemperature_K })),
    massPerStandardVolume_kg_per_Sm3: stream.massFlow_kg_per_s / rate, molesPerStandardVolume_mol_per_Sm3: stream.massFlow_kg_per_s / mixtureMolarMass / rate,
  }
}

/** Per flowing curve point, the choke inlet properties on the `cg-wellstream` face (once, at init): homogeneous density,
 * enthalpy, gas mass fraction, the gas phase's derived γ (D2-13) and the HEM critical ratio (PS flashes). */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellCurveProps = (well: Well, face: PropertyFace, settings: FlashSettings): ReadonlyArray<ChokeCurveProps> =>
  well.curve.map(point => {
    const N = Float64Array.from(well.moleFraction_mol_per_mol)
    const [p, T] = [point.wellheadPressure_Pa, point.wellheadTemperature_K]
    const mixture = mixtureAt(face, N, p, T)
    return {
      rate_Sm3_per_s: point.rate_Sm3_per_s, inletPressure_Pa: p, inletDensity_kg_per_m3: mixture.density_kg_per_m3, inletEnthalpy_J_per_kg: mixture.enthalpy_J_per_kg,
      gamma: face.gasGammaAt(p, T).gamma, gasMassFraction: mixture.gasMassFraction,
      hemCriticalRatio_fraction: hemCriticalRatio((n, s, pt, t) => solvePS(face, n, s, pt, t, settings), mixture),
    }
  })

/** Curve properties at rate q, linear between flowing points; off the curve raises (no extrapolation). */
const at = (curve: ReadonlyArray<ChokeCurveProps>, q: number): ChokeCurveProps => {
  const k = curve.findIndex((p, i) => i < curve.length - 1 && q >= p.rate_Sm3_per_s && q <= curve[i + 1]!.rate_Sm3_per_s)
  if (k < 0) return unsupported('no case (off the deliverability curve)', `rate ${q} Sm3/s outside the flowing points [${curve[0]?.rate_Sm3_per_s}, ${curve.at(-1)?.rate_Sm3_per_s}]`)
  const [a, b] = [curve[k]!, curve[k + 1]!]
  const w = (q - a.rate_Sm3_per_s) / (b.rate_Sm3_per_s - a.rate_Sm3_per_s)
  const mix = (key: Exclude<keyof ChokeCurveProps, 'rate_Sm3_per_s'>) => a[key] + w * (b[key] - a[key])
  return { rate_Sm3_per_s: q, inletPressure_Pa: mix('inletPressure_Pa'), inletDensity_kg_per_m3: mix('inletDensity_kg_per_m3'), inletEnthalpy_J_per_kg: mix('inletEnthalpy_J_per_kg'), gamma: mix('gamma'), hemCriticalRatio_fraction: mix('hemCriticalRatio_fraction'), gasMassFraction: mix('gasMassFraction') }
}

/** Rate q with choke flow(wellhead(q), manifold, travel) = q · (kg per Sm3). A shut choke (a shut-in well) is RC-13's;
 * a root below the first or past the last flowing point raises (no extrapolation). */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellPoint = (well: Well, curve: ReadonlyArray<ChokeCurveProps>, choke: Choke, travel_fraction: number, manifold: FlashState): WellPoint => {
  if (travel_fraction === 0) return unsupported('plan-RC-13 (shut-in well)', `${well.wellId} with ${choke.tag} shut`)
  const pm = manifold.pressure_Pa
  const k = well.massPerStandardVolume_kg_per_Sm3
  const excess = (q: number): number => {
    const props = at(curve, q)
    return props.inletPressure_Pa > pm ? chokeFlow(choke, travel_fraction, props, pm).massFlow_kg_per_s - q * k : -q * k
  }
  const [low, high] = [curve[0]!.rate_Sm3_per_s, curve.at(-1)!.rate_Sm3_per_s]
  if (!(excess(low) > 0)) return unsupported('no case (below the curve)', `${well.wellId}: choke flow at the lowest flowing point is below its rate`)
  if (!(excess(high) < 0)) return unsupported('no case (past the curve)', `${well.wellId}: choke flow at the curve's last element exceeds its rate`)
  const q = bracketedRoot(excess, low, high, high * Number.EPSILON)!
  const props = at(curve, q)
  const flowMoles = q * well.molesPerStandardVolume_mol_per_Sm3
  const point = well.curve.findIndex((p, i) => i < well.curve.length - 1 && q <= well.curve[i + 1]!.rate_Sm3_per_s)
  const [a, b] = [well.curve[point]!, well.curve[point + 1]!]
  return {
    wellId: well.wellId, rate_Sm3_per_s: q, wellheadPressure_Pa: props.inletPressure_Pa, regime: chokeFlow(choke, travel_fraction, props, pm).regime,
    wellheadTemperature_K: a.wellheadTemperature_K + (q - a.rate_Sm3_per_s) / (b.rate_Sm3_per_s - a.rate_Sm3_per_s) * (b.wellheadTemperature_K - a.wellheadTemperature_K),
    flow: { component_mol_per_s: Float64Array.from(well.moleFraction_mol_per_mol, x => flowMoles * x), enthalpy_W: q * k * props.inletEnthalpy_J_per_kg },
  }
}
