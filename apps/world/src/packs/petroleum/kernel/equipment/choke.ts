// Carl-Gustaf production chokes and the multiphase law of the two-phase end links (FA, case-RC-47; interface by SE,
// xbuild 2026-12-12-s2, plan-RC-47). One law (HY-4): at a high gas mass fraction the IEC 60534 gas form on the
// homogeneous inlet density with x_s = min(x, x_cap), x_cap = min(F_γ x_T, 1 − p_t* / p_1) (OA Q24), γ the inlet gas
// phase's derived γ (D2-13); at a low one HY-4 HEM, critical where G no longer rises at p_2; between op01-hydraulics-s2's
// two ends a blend of both (CR-42; the end links have HEM only so far). D2-21: every critical search reads only the
// drops its caller needs (F_γ x_T for the gas cap, p_2 for HEM), and the freezing rule runs
// on every throat state read. C_dA_t = C/√2 (W2-14, CR-39). Travel: one state h, the full-stroke rate limit; the
// positioner state is cut (REL) and its time constant only sets the rate limit's linear zone. E-2: travel rests at 0 or 1.
import { lowDropFlow } from './low-drop.ts'
import { one } from '../../blocks/reader.ts'
import { op01HydraulicsS2 } from '../../blocks/op01-hydraulics-s2.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import type { PropertyFace } from '../properties/face.ts'
import { splitPhases } from '../properties/node-split.ts'
import type { TablePhase } from '../properties/table-reader.ts'
import type { FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'

/** HY-4's two forms. */
export type MultiphaseLaw = 'iec-gas-capped' | 'hy4-hem-subcritical'

/** Which flow form a point used; recorded per point (receipt diagnostics). */
export type ChokeRegime = MultiphaseLaw | 'hy4-hem-critical' | 'hy4-blend' | 'shut'

/** The gas mass fraction from which the gas form counts: HEM alone below it. */
export const hy4GasMassFractionSwitch: number = op01HydraulicsS2.get('chokeGasFormMinimumGasMassFraction_fraction')
/** The gas form's share w of the flow at a gas mass fraction (CR-42): 0 below the band, 1 above it, and s²(3 − 2s)
 * inside, so that neither the flow nor its slope steps where a stream enters or leaves the band. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const gasFormShare = (gasMassFraction: number): number => {
  const s = (gasMassFraction - hy4GasMassFractionSwitch) / (op01HydraulicsS2.get('chokeGasFormFullGasMassFraction_fraction') - hy4GasMassFractionSwitch)
  return s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s) // xbuild:literal HY-4's blend, the page's formula
}
/** The form an end link takes at a gas mass fraction: it has no gas form yet, so it stops where that form would count. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const hy4Law = (gasMassFraction: number): MultiphaseLaw => (gasMassFraction >= hy4GasMassFractionSwitch ? 'iec-gas-capped' : 'hy4-hem-subcritical')

/** D2-31: during init's start integration only, each end link keeps the branch it has at t = 0, and its gas mass
 * fraction range there is recorded (with any excursion across 0.8). Outside it every link takes the real switch. */
export interface StartBranchRecord { readonly linkId: string; readonly branch: MultiphaseLaw; readonly minimum: number; readonly maximum: number; readonly crossedSwitch: boolean }
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const createStartBranches = () => {
  let on = false
  const links = new Map<string, { branch: MultiphaseLaw; min: number; max: number }>()
  return {
    set: (start: boolean): void => { on = start },
    active: (): boolean => on,
    /** The branch of `linkId` at `gasMassFraction`: its t = 0 branch in the start integration; else undefined (the switch). */
    branchOf: (linkId: string, gasMassFraction: number): MultiphaseLaw | undefined => {
      if (!on) return undefined
      const r = links.get(linkId) ?? (links.set(linkId, { branch: hy4Law(gasMassFraction), min: gasMassFraction, max: gasMassFraction }), links.get(linkId)!)
      return r.branch
    },
    /** An accepted state's gas mass fraction at `linkId` (start integration only). */
    record: (linkId: string, gasMassFraction: number): void => {
      const r = on ? links.get(linkId) : undefined
      if (r !== undefined) { r.min = Math.min(r.min, gasMassFraction); r.max = Math.max(r.max, gasMassFraction) }
    },
    report: (): ReadonlyArray<StartBranchRecord> => [...links].map(([linkId, r]) => ({ linkId, branch: r.branch, minimum: r.min, maximum: r.max, crossedSwitch: hy4Law(r.min) !== r.branch || hy4Law(r.max) !== r.branch })),
  }
}
/** R of `equal-percentage`: the characteristic's definition on trees-and-chokes (and valves-and-actuators, engineering
 * judgement there). No block key carries it; recorded as an interface item for the lead. */
export const equalPercentageRangeability = 50 // xbuild:literal R = 50, systems/wells/trees-and-chokes.md#equations-and-validity (no block key)
/** IEC 60534-2-1 eq. 38: F_γ = γ/1.40, the air reference of x_T. */
const airGamma = 1.4 // xbuild:literal IEC 60534-2-1 clause 8.7 eq. 38

/** The inlet mixture at one flowing curve point, computed on first read on `cg-wellstream` and interpolated in rate.
 * `hemCriticalRatio_fraction` is the drop ratio 1 − p_t* / p_1 at the HEM argmax searched on [0, F_γ x_T] (D2-21:
 * the gas cap needs no more; the bound itself where G still rises there). */
export interface ChokeCurveProps {
  readonly rate_Sm3_per_s: number
  readonly inletPressure_Pa: number
  readonly inletDensity_kg_per_m3: number
  /** Mixture enthalpy at the wellhead, J/kg (isenthalpic choke: the manifold inflow carries it). */
  readonly inletEnthalpy_J_per_kg: number
  readonly gamma: number
  readonly hemCriticalRatio_fraction: number
  readonly gasMassFraction: number
}

export interface Choke {
  readonly tag: string
  readonly characteristic: 'equal-percentage'
  readonly rangeability: number
  readonly flowCoefficientMax_m2: number
  readonly pressureDropRatioFactor_fraction: number
  readonly strokeTime_s: number
  readonly positionerTimeConstant_s: number
}

/** A solver's iterate beside a valve resting at full travel is past it by rounding only (numerical). */
const travelRounding = 1e-9 // xbuild:literal numerical: not a plant value
/** f(h) of a characteristic; f(0) = 0 (the runtime rule for equal percentage). Rounding past full travel is full travel. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
export const inherentCharacteristic = (characteristic: string, h: number): number => {
  if (!(h >= 0 && h <= 1 + travelRounding)) unsupported('code-choke', `travel ${h} outside [0, 1]`)
  if (h >= 1) return 1
  if (h === 0) return 0
  if (characteristic === 'equal-percentage') return equalPercentageRangeability ** (h - 1)
  if (characteristic === 'linear') return h
  if (characteristic === 'quick-opening') return Math.sqrt(h)
  return unsupported('case-RC-47 (choke)', `characteristic ${characteristic}`)
}

/** The choke `OP01.CG.13HV0004-P<nn>` from `op01-cg-trees-chokes#valves[service=choke]`. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
export const chokeOf = (tag: string): Choke => {
  const element = one(op01CgTreesChokes.get('valves'), v => v.service === 'choke', 'op01-cg-trees-chokes#valves[service=choke]') as Readonly<Record<string, unknown>>
  const nn = /^OP01\.CG\..*-P(\d+)$/.exec(tag)?.[1]
  if (nn === undefined || `OP01.CG.${String(element.tag).replace('{nn}', nn)}` !== tag) throw new Error(`unsupported: ${tag} is not a Carl-Gustaf choke instance`)
  const number = (key: string): number => typeof element[key] === 'number' ? element[key] : unsupported('case-RC-47 (choke)', `op01-cg-trees-chokes#valves[service=choke].${key} (absent)`)
  if (element.characteristic !== 'equal-percentage') throw new Error(`unsupported: ${tag} characteristic ${String(element.characteristic)}`)
  if (number('strokeTimeOpen_s') !== number('strokeTimeClose_s')) throw new Error(`unsupported: ${tag} strokes differ open and close`)
  return {
    tag, characteristic: 'equal-percentage', rangeability: equalPercentageRangeability, flowCoefficientMax_m2: number('flowCoefficientMax_m2'),
    pressureDropRatioFactor_fraction: number('pressureDropRatioFactor_fraction'), strokeTime_s: number('strokeTimeOpen_s'), positionerTimeConstant_s: number('positionerTimeConstant_s'),
  }
}

/** IEC gas form W = C Y √(x_s p_1 ρ_1), Y = 1 − x_s/(3 F_γ x_T), x_s = min(x, x_cap), x_cap = min(F_γ x_T, cap). */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const iecGasFlow = (C: number, xT: number, gamma: number, p1: number, rho1: number, x: number, cap = Infinity): number => {
  const fgxt = gammaXT(gamma, xT)
  const xs = Math.min(x, fgxt, cap)
  return C * (1 - xs / (3 * fgxt)) * Math.sqrt(xs * p1 * rho1) // xbuild:literal IEC 60534-2-1 eq. 36, Y = 1 − x/(3 F_γ x_T)
}

/** F_γ x_T, IEC 60534-2-1 eq. 38 with the air reference γ = 1.40. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const gammaXT = (gamma: number, xT: number): number => gamma / airGamma * xT

/** Mass flow through the choke, kg/s, from the curve properties at the well's rate. Δp ≤ 0 raises. HEM (D2-22,
 * on `hem`'s inlet at the same rate, read only where it counts) and the gas form, blended by `gasFormShare`. */
// spec: systems/wells/trees-and-chokes.md#equations-and-validity
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const chokeFlow = (choke: Choke, travel_fraction: number, inlet: ChokeCurveProps, downstream_Pa: number, hem: () => HemInlet): { readonly massFlow_kg_per_s: number; readonly regime: ChokeRegime } => {
  const x = (inlet.inletPressure_Pa - downstream_Pa) / inlet.inletPressure_Pa
  if (!(x > 0)) return unsupported('plan-RC-13 (choke reverse flow)', `${choke.tag} drop ratio ${x}`)
  const f = inherentCharacteristic(choke.characteristic, travel_fraction), drop = inlet.inletPressure_Pa - downstream_Pa
  if (f === 0) return { massFlow_kg_per_s: 0, regime: 'shut' }
  const w = gasFormShare(inlet.gasMassFraction)
  const gas = w === 0 ? 0 : lowDropFlow(drop, d => iecGasFlow(choke.flowCoefficientMax_m2 * f, choke.pressureDropRatioFactor_fraction, inlet.gamma, inlet.inletPressure_Pa, inlet.inletDensity_kg_per_m3, d === drop ? x : d / inlet.inletPressure_Pa, inlet.hemCriticalRatio_fraction))
  if (w === 1) return { massFlow_kg_per_s: gas, regime: 'iec-gas-capped' }
  const { ps, mixture } = hem()
  let regime: ChokeRegime = 'hy4-hem-subcritical'
  const flux = lowDropFlow(drop, d => { const G = hemChokeFlux(ps, mixture, d === drop ? downstream_Pa : inlet.inletPressure_Pa - d); regime = G.regime; return G.flux_kg_per_m2_s })
  const hemMass = choke.flowCoefficientMax_m2 * f / Math.SQRT2 * flux
  return w === 0 ? { massFlow_kg_per_s: hemMass, regime } : { massFlow_kg_per_s: (1 - w) * hemMass + w * gas, regime: 'hy4-blend' }
}

/** dh/dt toward the demand at the full-stroke rate limit (linear zone of width τ_p/T); no motion past an end
 * stop (E-2). */
// spec: systems/wells/trees-and-chokes.md#dynamics-of-interest
// spec: model/valves-and-actuators.md#validity-and-events
export const chokeTravelDerivative = (choke: Choke, demand_fraction: number, travel_fraction: number): number => {
  if (!(demand_fraction >= 0 && demand_fraction <= 1)) unsupported('code-choke', `demand ${demand_fraction} on ${choke.tag}`)
  const limit = 1 / choke.strokeTime_s
  const rate = Math.min(Math.max((demand_fraction - travel_fraction) / choke.positionerTimeConstant_s, -limit), limit)
  return (travel_fraction >= 1 && rate > 0) || (travel_fraction <= 0 && rate < 0) ? 0 : rate
}

/** E-2, at a scan: where the travel stands from here on. A travel sent to an end stop is put at it once the stroke rate
 * covers the rest within one scan. In the linear zone it would only come nearer and nearer, and an equal-percentage
 * valve passes 2 % there. */
// spec: model/valves-and-actuators.md#validity-and-events
export const travelAtScan = (choke: Pick<Choke, 'strokeTime_s'>, demand_fraction: number, travel_fraction: number, scanPeriod_s: number): number =>
  (demand_fraction === 0 || demand_fraction === 1) && Math.abs(demand_fraction - travel_fraction) <= scanPeriod_s / choke.strokeTime_s ? demand_fraction : travel_fraction

/** A mixture as HY-4 reads it: component moles, mass, gas mass fraction, homogeneous density, h and total S. */
export interface Mixture {
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly component_mol: Float64Array
  readonly mass_kg: number
  readonly gasMassFraction: number
  readonly density_kg_per_m3: number
  readonly enthalpy_J_per_kg: number
  readonly entropy_J_per_K: number
  /** h − h(p_t, s_1) to a throat state solved at this mixture's entropy, J/kg, subtracted term by term; undefined where
   * the face can't (then by value). */
  readonly enthalpyDropTo?: (throat: FlashState) => number | undefined
}

type PhaseAmount = { readonly phase: TablePhase; readonly moles: number; readonly molarMass: number; readonly molarVolume: number; readonly molarEnthalpy: number }

interface PhaseTerm { readonly phase: TablePhase; readonly mass_kg: number; readonly h: number; readonly s: number }

/** HY-4's h_1 − h(p_t, s_1), J/kg, phase by phase: Σ_j [m_1 h_1 − m_t h_t] − T_t Σ_j [m_1 s_1 − m_t s_t]. The second sum
 * is zero at the exact throat; the solved T_t is one of the machine's numbers, so it is a rounding residue, and with it
 * taken out the drop is that at s_1 to second order. Taken by value, both sums are lost in rounding at a small drop:
 * at 113 Pa and 52 bar the flow scattered by 1.5e-10 of itself, more than the time step's tolerance (RC-14 at 478.2 s).
 * Each phase's part is (m_1 − m_t) g + m_t (Δh − T_t Δs) with g = h − T_t s against the first phase's, since the mass
 * is conserved. Δh and Δs come from the face's own route (`differenceAt`). */
// spec: model/hydraulics.md#hy-4-multiphase-choke
const dropByTerms = (face: PropertyFace, inlet: readonly [number, number], terms: ReadonlyArray<PhaseTerm>, throat: FlashState): number | undefined => {
  if (face.differenceAt === undefined || terms.length === 0) return undefined
  const T = throat.temperature_K, at = [throat.pressure_Pa, T] as const, reference = terms[0]!.h - T * terms[0]!.s
  let [sum, mass] = [0, 0]
  for (const p of throat.phases) {
    const m = p.moles * p.molarMass_kg_per_mol, from = terms.find(q => q.phase === p.phase)
    mass += m
    if (from === undefined) { sum -= m * (p.molarEnthalpy_J_per_mol / p.molarMass_kg_per_mol - T * face.propertyAt(p.phase, 'entropy_J_per_kg_K', ...at) - reference); continue }
    const dh = face.differenceAt(p.phase, 'enthalpy_J_per_kg', inlet, at), ds = face.differenceAt(p.phase, 'entropy_J_per_kg_K', inlet, at)
    if (dh === undefined || ds === undefined) return undefined
    sum += (from.mass_kg - m) * (from.h - T * from.s - reference) + m * (dh - T * ds)
  }
  for (const q of terms) if (!throat.phases.some(p => p.phase === q.phase)) sum += q.mass_kg * (q.h - T * q.s - reference)
  return sum / mass
}

const mixtureOf = (face: PropertyFace, pressure_Pa: number, temperature_K: number, component_mol: Float64Array, phases: ReadonlyArray<PhaseAmount>): Mixture => {
  let [mass, gas, volume, enthalpy, entropy] = [0, 0, 0, 0, 0]
  const terms: PhaseTerm[] = []
  for (const p of phases) {
    const m = p.moles * p.molarMass
    mass += m
    if (p.phase === 'gas') gas += m
    volume += p.moles * p.molarVolume
    enthalpy += p.moles * p.molarEnthalpy
    const s = face.propertyAt(p.phase, 'entropy_J_per_kg_K', pressure_Pa, temperature_K)
    entropy += m * s
    terms.push({ phase: p.phase, mass_kg: m, h: p.molarEnthalpy / p.molarMass, s })
  }
  return { pressure_Pa, temperature_K, component_mol, mass_kg: mass, gasMassFraction: gas / mass, density_kg_per_m3: mass / volume, enthalpy_J_per_kg: enthalpy / mass, entropy_J_per_K: entropy, enthalpyDropTo: throat => dropByTerms(face, [pressure_Pa, temperature_K], terms, throat) }
}

const total = (moles: ReadonlyArray<Float64Array>): Float64Array => moles.reduce((sum, m) => sum.map((v, i) => v + m[i]!), new Float64Array(moles[0]!.length))

/** The mixture of a solved F2 state (in-situ fractions: no slip in a valve, OE-15), over the state's `split` and
 * `phases`. For a vessel these are the reported phases (D2-70), so `component_mol` is not the inventory's N: a D-8-absent
 * phase is drawn by no vessel outlet. A line cell's draw passes its held split (`endLinkFlow`, D2-71), so there it is N.
 * `mixtureAt` (TP route, outside D-8) gives N and every phase with moles. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const mixtureOfState = (face: PropertyFace, state: FlashState): Mixture =>
  mixtureOf(face, state.pressure_Pa, state.temperature_K, total(state.split.moles), state.phases.map(p => ({ phase: p.phase, moles: p.moles, molarMass: p.molarMass_kg_per_mol, molarVolume: p.molarVolume_m3_per_mol, molarEnthalpy: p.molarEnthalpy_J_per_mol })))

/** The mixture of feed N at (p, T): the face's K-set split, phase properties from the face (TP; wells and mean state). */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const mixtureAt = (face: PropertyFace, N_mol: Float64Array, pressure_Pa: number, temperature_K: number): Mixture => {
  const split = splitPhases(N_mol, face.ksetAt(pressure_Pa, temperature_K))
  const read = (phase: TablePhase, field: 'molarMass_kg_per_mol' | 'molarVolume_m3_per_mol' | 'enthalpy_J_per_kg') => face.propertyAt(phase, field, pressure_Pa, temperature_K)
  const phases = split.phases.map((phase, k) => ({ phase, moles: split.amounts[k]! })).filter(p => p.moles > 0)
    .map(p => ({ ...p, molarMass: read(p.phase, 'molarMass_kg_per_mol'), molarVolume: read(p.phase, 'molarVolume_m3_per_mol'), molarEnthalpy: read(p.phase, 'enthalpy_J_per_kg') * read(p.phase, 'molarMass_kg_per_mol') }))
  return mixtureOf(face, pressure_Pa, temperature_K, N_mol, phases)
}

/** A PS flash bound to a face and its settings (uv.ts `solvePS`; tests pass a double). */
export type PsFlash = (N_mol: Float64Array, S_J_per_K: number, pressure_Pa: number, guessTemperature_K: number) => FlashState
/** What HEM reads at a choke: the inlet mixture and the PS flash on its face. */
export interface HemInlet { readonly ps: PsFlash; readonly mixture: Mixture }
/** The relative pressure step of the rise test (numerical setting, D2-21): G rises at p_2 when G(p_2 − ε p_1) > G(p_2). */
const riseStep = 2 ** -20 // xbuild:literal numerical setting (D2-21 rise test), not a plant value

/** HEM mass flux G(p_t) = ρ_t √(2 (h_1 − h(p_t, s_1))), kg/(m² s). */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const hemFlux = (ps: PsFlash, inlet: Mixture, throat_Pa: number): number => {
  const t = ps(inlet.component_mol, inlet.entropy_J_per_K, throat_Pa, inlet.temperature_K)
  const [mass, volume, enthalpy] = t.phases.reduce(([m, v, h], p) => [m + p.moles * p.molarMass_kg_per_mol, v + p.moles * p.molarVolume_m3_per_mol, h + p.moles * p.molarEnthalpy_J_per_mol], [0, 0, 0])
  const drop = inlet.enthalpyDropTo?.(t) ?? inlet.enthalpy_J_per_kg - enthalpy / mass
  if (!(drop >= 0)) unsupported('plan-RC-13 (HEM)', `a negative HEM enthalpy drop ${drop} J/kg at ${throat_Pa} Pa`)
  return mass / volume * Math.sqrt(2 * drop)
}

/** Whether G still rises at p_2 (one more throat state, ε p_1 below p_2): below the HEM maximum, so subcritical. */
const rises = (ps: PsFlash, inlet: Mixture, downstream_Pa: number, G2: number): boolean => hemFlux(ps, inlet, downstream_Pa - riseStep * inlet.pressure_Pa) > G2

/** The HEM critical drop ratio 1 − p_t* / p_1 (argmax of G) by golden-section search on [0, bound] (D2-21: the
 * search reads only throat states the caller needs); `bound` itself (to the search's width) where G still rises there. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const hemCriticalRatio = (ps: PsFlash, inlet: Mixture, bound: number): number => {
  if (!(bound > 0 && bound < 1)) throw new Error(`unsupported: HEM search bound ${bound} outside (0, 1)`)
  const G = (x: number) => hemFlux(ps, inlet, inlet.pressure_Pa * (1 - x))
  const r = (Math.sqrt(5) - 1) / 2 // xbuild:literal golden ratio conjugate
  let [a, c] = [0, bound]
  let [x1, x2] = [c - r * (c - a), a + r * (c - a)]
  let [g1, g2] = [G(x1), G(x2)]
  while (c - a > Math.sqrt(Number.EPSILON)) {
    if (g1 > g2) { [c, x2, g2] = [x2, x1, g1]; x1 = c - r * (c - a); g1 = G(x1) } else { [a, x1, g1] = [x1, x2, g2]; x2 = a + r * (c - a); g2 = G(x2) }
  }
  return (a + c) / 2
}

/** HY-4 HEM mass flux at a choke, kg/(m² s): G(p_2) where G still rises at p_2 (subcritical), else G(p_t*) with the
 * argmax searched between p_2 and p_1 only (critical). */
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const hemChokeFlux = (ps: PsFlash, inlet: Mixture, downstream_Pa: number): { readonly flux_kg_per_m2_s: number; readonly regime: 'hy4-hem-subcritical' | 'hy4-hem-critical' } => {
  const x = (inlet.pressure_Pa - downstream_Pa) / inlet.pressure_Pa
  if (!(x > 0)) return unsupported('plan-RC-13 (choke reverse flow)', `HEM drop ratio ${x}`)
  const G2 = hemFlux(ps, inlet, downstream_Pa)
  if (rises(ps, inlet, downstream_Pa, G2)) return { flux_kg_per_m2_s: G2, regime: 'hy4-hem-subcritical' }
  return { flux_kg_per_m2_s: hemFlux(ps, inlet, inlet.pressure_Pa * (1 - hemCriticalRatio(ps, inlet, x))), regime: 'hy4-hem-critical' }
}

/** HEM mass flow at an end link, kg/s: C_dA_t = min(C/√2, `bore_m2`) (W2-14; the bore only where no element of the link
 * has an x_T, *Series links* rule 3) times the flux at p_2, or at the throat pressure p_t* where that lies above p_2. */
// spec: model/hydraulics.md#hy-4-multiphase-choke
// spec: model/valves-and-actuators.md#series-links
export const hemFlow = (ps: PsFlash, inlet: Mixture, C_m2: number, downstream_Pa: number, bore_m2 = Infinity): number =>
  Math.min(C_m2 / Math.SQRT2, bore_m2) * hemChokeFlux(ps, inlet, downstream_Pa).flux_kg_per_m2_s

/** D2-15 per link: min and max gas mass fraction and every crossing of 0.8 with its step; a crossing flags the run. */
export interface LawRecord { readonly linkId: string; readonly minGasMassFraction: number; readonly maxGasMassFraction: number; readonly crossings: ReadonlyArray<{ readonly step: number; readonly to: MultiphaseLaw }>; readonly flagged: boolean }

// spec: model/hydraulics.md#hy-4-multiphase-choke
export const createLawMonitor = () => {
  const records = new Map<string, { min: number; max: number; last: number; crossings: Array<{ step: number; to: MultiphaseLaw }> }>()
  const lawOf = hy4Law
  return {
    /** `switches` false: the link's law doesn't switch, so it has no crossings (*Series links*, rule 3). */
    record: (linkId: string, gasMassFraction: number, step: number, switches = true): void => {
      const r = records.get(linkId)
      if (r === undefined) { records.set(linkId, { min: gasMassFraction, max: gasMassFraction, last: gasMassFraction, crossings: [] }); return }
      if (switches && lawOf(gasMassFraction) !== lawOf(r.last)) r.crossings.push({ step, to: lawOf(gasMassFraction) })
      Object.assign(r, { min: Math.min(r.min, gasMassFraction), max: Math.max(r.max, gasMassFraction), last: gasMassFraction })
    },
    report: (): ReadonlyArray<LawRecord> => [...records].map(([linkId, r]) => ({ linkId, minGasMassFraction: r.min, maxGasMassFraction: r.max, crossings: r.crossings, flagged: r.crossings.length > 0 })),
    saveState: () => [...records],
    loadState: (saved: ReadonlyArray<readonly [string, { min: number; max: number; last: number; crossings: Array<{ step: number; to: MultiphaseLaw }> }]>): void => { records.clear(); for (const [id, r] of saved) records.set(id, r) },
    /** The records as they stand; the returned function puts them back (a read of the field changes nothing). */
    keep: (): (() => void) => {
      const saved = [...records].map(([id, r]) => [id, { ...r, crossings: [...r.crossings] }] as const)
      return () => { records.clear(); for (const [id, r] of saved) records.set(id, { ...r, crossings: [...r.crossings] }) }
    },
  }
}
