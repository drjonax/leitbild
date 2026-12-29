// Carl-Gustaf producers (FA, case-RC-47; interface by SE, xbuild 2026-12-12-s2). Algebraic, no state: each producer is
// a quasi-steady point on `op01-cg-wells#deliverabilityCurvePlateau` (linear in rate between the points, never
// extrapolated; below the first flowing point it runs to the restart keys at zero rate, as the page has it), solved with its choke inside the right-hand side against the live manifold pressure. The choke
// inlet properties of a flowing point are computed on `cg-wellstream` when the rate root first reads that point
// (D2-21: a point the run never reaches is never evaluated). The wellstream is the point's
// `op01-field-hot-reference#fieldStreams[streamId=cg-wellhead]`, at the plateau rate per well.
import { one } from '../../blocks/reader.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01CgWells } from '../../blocks/op01-cg-wells.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01ProductionProfilesCg } from '../../blocks/op01-production-profiles-cg.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { solvePS, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { atValve, holdWarnings, replayWarnings } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { chokeFlow, gammaXT, hemCriticalRatio, mixtureAt, type Choke, type ChokeCurveProps, type ChokeRegime, type HemInlet } from './choke.ts'
import { bracketedRoot } from './drift.ts'

/** One producer as the curve gives it: flowing wellhead pressure and temperature against rate. */
export interface Well {
  readonly wellId: string
  readonly chokeTag: string
  /** The curve in rate order: the closed-in wellhead at zero rate (the restart keys), then the block's flowing points. */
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

/** The producer `OP01.CG.P<nn>` at `pointId`: the curve and the point's wellhead stream. At zero rate the restart keys: the
 * curve's own zero-rate point is a static bound, and the page has no temperature interpolated to it. */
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
    curve: [
      { rate_Sm3_per_s: 0, wellheadPressure_Pa: op01CgWells.get('restartClosedInWellheadPressure_Pa'), wellheadTemperature_K: op01CgWells.get('restartClosedInWellheadTemperature_K') },
      ...op01CgWells.get('deliverabilityCurvePlateau').filter(p => p.gasRate_Sm3_per_s > 0).map(p => ({ rate_Sm3_per_s: p.gasRate_Sm3_per_s, wellheadPressure_Pa: p.wellheadPressure_Pa, wellheadTemperature_K: p.wellheadTemperature_K })),
    ],
    massPerStandardVolume_kg_per_Sm3: stream.massFlow_kg_per_s / rate, molesPerStandardVolume_mol_per_Sm3: stream.massFlow_kg_per_s / mixtureMolarMass / rate,
  }
}

/** A well's curve as the choke reads it: the rates, each point's inlet properties (computed on first read and
 * kept), and HEM's inlet at a rate between points (D2-22). */
export interface WellCurve {
  readonly rates: ReadonlyArray<number>
  readonly point: (k: number) => ChokeCurveProps
  readonly hem: (rate_Sm3_per_s: number) => HemInlet
}

/** Per curve point on first read, the choke inlet properties on the `cg-wellstream` face: homogeneous density,
 * enthalpy, gas mass fraction, the gas phase's derived γ (D2-13) and the HEM critical ratio searched up to F_γ x_T. */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellCurve = (well: Well, face: PropertyFace, choke: Choke, settings: FlashSettings): WellCurve => {
  const N = Float64Array.from(well.moleFraction_mol_per_mol)
  const ps = (n: Float64Array, s: number, pt: number, t: number) => solvePS(face, n, s, pt, t, settings)
  const kept = new Map<number, ReturnType<typeof holdWarnings<ChokeCurveProps>>>()
  const read = (k: number): ChokeCurveProps => {
    const at = well.curve[k] ?? unsupported('no case (off the deliverability curve)', `point ${k} of ${well.wellId}`)
    const [p, T] = [at.wellheadPressure_Pa, at.wellheadTemperature_K]
    const mixture = mixtureAt(face, N, p, T), gamma = face.gasGammaAt(p, T).gamma
    return { rate_Sm3_per_s: at.rate_Sm3_per_s, inletPressure_Pa: p, inletDensity_kg_per_m3: mixture.density_kg_per_m3, inletEnthalpy_J_per_kg: mixture.enthalpy_J_per_kg, gamma, gasMassFraction: mixture.gasMassFraction,
      hemCriticalRatio_fraction: hemCriticalRatio(ps, mixture, gammaXT(gamma, choke.pressureDropRatioFactor_fraction)) }
  }
  const point = (k: number): ChokeCurveProps => {
    const known = kept.get(k) ?? kept.set(k, holdWarnings(() => read(k))).get(k)!
    replayWarnings(known.warnings)
    return known.value
  }
  const hem = (q: number): HemInlet => {
    const { k, w } = segmentOf(well.curve.map(c => c.rate_Sm3_per_s), q)
    const [a, b] = [well.curve[k]!, well.curve[k + 1]!]
    return { ps, mixture: mixtureAt(face, N, a.wellheadPressure_Pa + w * (b.wellheadPressure_Pa - a.wellheadPressure_Pa), a.wellheadTemperature_K + w * (b.wellheadTemperature_K - a.wellheadTemperature_K)) }
  }
  return { rates: well.curve.map(c => c.rate_Sm3_per_s), point, hem }
}

/** The segment [k, k + 1] holding rate q and its weight; off the curve raises (no extrapolation). */
const segmentOf = (rates: ReadonlyArray<number>, q: number): { readonly k: number; readonly w: number } => {
  const k = rates.findIndex((r, i) => i < rates.length - 1 && q >= r && q <= rates[i + 1]!)
  if (k < 0) return unsupported('no case (off the deliverability curve)', `rate ${q} Sm3/s outside the curve [${rates[0]}, ${rates.at(-1)}]`)
  return { k, w: (q - rates[k]!) / (rates[k + 1]! - rates[k]!) }
}

/** Curve properties at rate q, linear between its two points. */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const curveAt = (curve: WellCurve, q: number): ChokeCurveProps => {
  const node = curve.rates.indexOf(q)
  if (node >= 0) return curve.point(node) // on a point: its own properties, no neighbour read
  const { k, w } = segmentOf(curve.rates, q)
  const [a, b] = [curve.point(k), curve.point(k + 1)]
  const mix = (key: Exclude<keyof ChokeCurveProps, 'rate_Sm3_per_s'>) => a[key] + w * (b[key] - a[key])
  return { rate_Sm3_per_s: q, inletPressure_Pa: mix('inletPressure_Pa'), inletDensity_kg_per_m3: mix('inletDensity_kg_per_m3'), inletEnthalpy_J_per_kg: mix('inletEnthalpy_J_per_kg'), gamma: mix('gamma'), hemCriticalRatio_fraction: mix('hemCriticalRatio_fraction'), gasMassFraction: mix('gasMassFraction') }
}

/** The choke's mass flow, kg/s, with the wellhead at rate q on the curve; no flow where the wellhead is at or below the manifold. */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellChokeFlow = (curve: WellCurve, choke: Choke, travel_fraction: number, q: number, manifold_Pa: number): { readonly massFlow_kg_per_s: number; readonly regime: ChokeRegime } => {
  const props = curveAt(curve, q)
  return props.inletPressure_Pa > manifold_Pa ? chokeFlow(choke, travel_fraction, props, manifold_Pa, () => curve.hem(q)) : { massFlow_kg_per_s: 0, regime: 'shut' }
}

/** Rate q with choke flow(wellhead(q), manifold, travel) = q · (kg per Sm3), the segment found by bisection over the
 * points (D2-21: only the points it brackets are read). No flow through a shut choke or into a well: a manifold at or
 * above the closed-in wellhead takes nothing from it. A root past the last point raises (no extrapolation). */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellPoint = (well: Well, curve: WellCurve, choke: Choke, travel_fraction: number, manifold: FlashState): WellPoint => atValve(choke.tag, () => {
  const pm = manifold.pressure_Pa, k = well.massPerStandardVolume_kg_per_Sm3, rates = curve.rates
  const closedIn = well.curve[0]!
  if (travel_fraction === 0 || pm >= closedIn.wellheadPressure_Pa) {
    return { wellId: well.wellId, rate_Sm3_per_s: 0, wellheadPressure_Pa: closedIn.wellheadPressure_Pa, wellheadTemperature_K: closedIn.wellheadTemperature_K, regime: 'shut', flow: { component_mol_per_s: new Float64Array(well.moleFraction_mol_per_mol.length), enthalpy_W: 0 } }
  }
  const excess = (q: number): number => wellChokeFlow(curve, choke, travel_fraction, q, pm).massFlow_kg_per_s - q * k
  // The search reads colder points than the well is at: only its answer's edges count.
  const [q, lo, hi] = holdWarnings((): readonly [number, number, number] => {
    const first = rates.findIndex(r => r > 0) // the lowest flowing point: the colder ones below are read only for a rate below it
    let [lo, hi] = [first, rates.length - 1]
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (excess(rates[mid]!) > 0) lo = mid; else hi = mid }
    if (lo === first && !(excess(rates[first]!) > 0)) [lo, hi] = [0, first]
    if (hi === rates.length - 1 && !(excess(rates[hi]!) < 0)) return unsupported('no case (past the curve)', `${well.wellId}: choke flow at the curve's last element exceeds its rate`)
    return [bracketedRoot(excess, rates[lo]!, rates[hi]!, rates[hi]! * Number.EPSILON)!, lo, hi]
  }).value
  const [a, b] = [well.curve[lo]!, well.curve[hi]!]
  const flowMoles = q * well.molesPerStandardVolume_mol_per_Sm3
  return {
    wellId: well.wellId, rate_Sm3_per_s: q, wellheadPressure_Pa: curveAt(curve, q).inletPressure_Pa, regime: wellChokeFlow(curve, choke, travel_fraction, q, pm).regime,
    wellheadTemperature_K: a.wellheadTemperature_K + (q - a.rate_Sm3_per_s) / (b.rate_Sm3_per_s - a.rate_Sm3_per_s) * (b.wellheadTemperature_K - a.wellheadTemperature_K),
    flow: { component_mol_per_s: Float64Array.from(well.moleFraction_mol_per_mol, x => flowMoles * x), enthalpy_W: q * k * curveAt(curve, q).inletEnthalpy_J_per_kg },
  }
})
