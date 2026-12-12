// Carl-Gustaf production chokes and the multiphase law of the two-phase end links (FA, body in case-RC-47; interface
// by SE, xbuild 2026-12-12-s2, plan-RC-47). Equal-percentage characteristic, R from the block. One law (HY-4): at gas
// mass fraction >= 0.8 the IEC 60534 gas form with x_s = min(x, x_cap), x_cap = min(F_γ x_T, 1 − p_t*/p_1) (OA Q24),
// γ the inlet gas phase's derived γ (D2-13, `derived γ (W2-05)`); below 0.8 HY-4 HEM, subcritical only (REL: p_t = p_2,
// one PS flash per link per evaluation); a drop at or past the HEM critical ratio computed at init raises
// `unsupported` (the runtime critical search is parked with plan-RC-13). C_dA_t = C/√2 (W2-14, CR-39). Travel: a
// full-stroke rate limit; the positioner lag is cut (REL). No state other than the travel h.
import { unsupported } from '../unsupported.ts'

/** HY-4's two forms, switched at gas mass fraction 0.8. */
export type MultiphaseLaw = 'iec-gas-capped' | 'hy4-hem-subcritical'

/** Which flow form a point used; recorded per point (receipt diagnostics). */
export type ChokeRegime = MultiphaseLaw | 'shut'

/** The inlet mixture at one flowing curve point, computed once at init on `cg-wellstream` and interpolated in rate:
 * homogeneous density, the gas phase's derived γ, the HEM critical ratio (argmax of the HEM flux) and the gas mass
 * fraction that selects the law. */
export interface ChokeCurveProps {
  readonly rate_Sm3_per_s: number
  readonly inletPressure_Pa: number
  readonly inletDensity_kg_per_m3: number
  readonly gamma: number
  readonly hemCriticalRatio_fraction: number
  readonly gasMassFraction: number
}

export interface Choke {
  readonly tag: string
  readonly characteristic: 'equal-percentage'
  readonly rangeability: number
  readonly flowCoefficientMax_m2: number
  readonly strokeTime_s: number
}

/** The choke of `tag` from `op01-cg-trees-chokes#valves[service=choke]`. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
export const chokeOf = (tag: string): Choke => unsupported('case-RC-47 (choke)', `chokeOf(${tag})`)

/** Mass flow through the choke, kg/s, from the inlet mixture (curve properties at the well's rate) to the downstream
 * pressure. Δp ≤ 0 raises `unsupported` (reverse flow and the low-drop branch are parked). */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const chokeFlow = (choke: Choke, travel_fraction: number, inlet: ChokeCurveProps, downstream_Pa: number): { readonly massFlow_kg_per_s: number; readonly regime: ChokeRegime } =>
  unsupported('case-RC-47 (choke)', `chokeFlow(${choke.tag}, ${travel_fraction}, ${inlet.inletPressure_Pa}, ${downstream_Pa})`)

/** dh/dt toward the demand at the full-stroke rate limit; 0 at a stop it is driven into (E-2). */
// spec: systems/wells/trees-and-chokes.md#dynamics-of-interest
export const chokeTravelDerivative = (choke: Choke, demand_fraction: number, travel_fraction: number): number =>
  unsupported('case-RC-47 (choke)', `chokeTravelDerivative(${choke.tag}, ${demand_fraction}, ${travel_fraction})`)
