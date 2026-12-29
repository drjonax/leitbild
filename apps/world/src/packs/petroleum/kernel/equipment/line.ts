// The interfield line as one inventory (FA, case-RC-47; interface by SE, xbuild 2026-12-12-s2). OE-13 cells (N, U per
// cell; the inventory module integrates them from the flows here), OE-14 dynamic face momentum dW_f/dt with the drift
// form of slip (HY-7 per face class, drift.ts; no-slip is refused), OE-15 valve end links by HY-4 (W2-15, CR-39),
// OE-16 heat loss to sea for submerged cells, adiabatic above. Convective momentum flux neglected (OE-14). E-12 donor
// sides are returned per face for counting, never located. E-13: a line cell without gas space is a validity event.
// A valve inside the line (20XV5004) adds its loss to its face's friction; closed, the caller makes its face a wall.
import type { LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { TablePhase } from '../properties/table-reader.ts'
import { solvePS, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { warnOrStop } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { lowDropFlow } from './low-drop.ts'
import { gammaXT, gasFormShare, hemChokeFlux, hemCriticalRatio, hemFlow, hy4Law, iecGasFlow, inherentCharacteristic, mixtureOfState, type MultiphaseLaw, type PsFlash } from './choke.ts'
import { colebrook, driftAtFace, homogeneousFriction, type DriftTable } from './drift.ts'
import { standardGravity_m_per_s2 as g } from './vessel.ts'

/** The item's parameters as read for the line (op01-c-multiphase-pipeline via the item's references; end depths and
 * sea temperature from op01-site-seabed; spool lengths from lineClosureInputs.topsidesSpool_m, D2-09). */
export interface LineParameters {
  readonly itemId: string
  readonly routeLength_m: number
  readonly innerDiameter_m: number
  readonly wallRoughness_m: number
  readonly overallHeatTransferCoefficient_W_per_m2_K: number
  readonly seaTemperature_K: number
  readonly fromEndWaterDepth_m: number
  readonly toEndWaterDepth_m: number
  /** Per end, as `op01-c-multiphase-pipeline#risers` states it (type and topsides elevation). */
  readonly risers: ReadonlyArray<{ readonly end: 'from' | 'to'; readonly riserType: string; readonly topsidesElevation_m: number }>
  readonly spoolLength_m: { readonly from: number; readonly to: number }
}

export interface LineCell { readonly cellId: string; readonly length_m: number; readonly volume_m3: number; readonly elevation_m: number; readonly submerged: boolean }

/** HY-7 face class: tabulated wavy-stratified drift (a) on seabed faces, Nicklin (b) on riser faces. */
export type FaceClass = 'seabed' | 'riser'

/** Face f joins cells `from` and `from + 1`. */
export interface LineFace { readonly faceId: string; readonly from: number; readonly length_m: number; readonly sinTheta: number; readonly faceClass: FaceClass; readonly valveTag?: string | undefined }

/** OE-15: a valve link between a platform volume and an end cell, the valve in series with the pipe from the valve to
 * the end cell's centre (1/C² sum; the pipe's C = A√(2/K), K = f L/D fully rough). C_dA_t = C/√2 (W2-14). */
export interface EndLink {
  readonly end: 'from' | 'to'
  readonly valveTag: string
  readonly volumeId: string
  readonly characteristic: string
  readonly valveCoefficientMax_m2: number
  readonly pressureDropRatioFactor_fraction?: number | undefined
  readonly pipeLength_m: number
  readonly pipeCoefficient_m2: number
  /** The line bore's area, m2: the largest throat of a link without x_T (*Series links*, rule 3). */
  readonly boreArea_m2: number
  /** C of the elements in series at full travel, m2. */
  readonly seriesCoefficient_m2: number
  readonly throatArea: 'C/sqrt2 (W2-14)'
}

export interface LineGeometry {
  readonly itemId: string
  readonly innerDiameter_m: number
  readonly area_m2: number
  readonly wallRoughness_m: number
  readonly cells: ReadonlyArray<LineCell>
  readonly faces: ReadonlyArray<LineFace>
  readonly overallHeatTransferCoefficient_W_per_m2_K: number
  readonly seaTemperature_K: number
}

/** Phase flows through a face, positive downstream, each part at its donor's phase composition and enthalpy. */
export interface FaceFlux {
  readonly gas: InventoryFlow
  readonly liquid: InventoryFlow
  readonly mixtureFlux_m_per_s: number
  readonly drift_m_per_s: number
  /** The donor sides; a change between accepted steps is one E-12 crossing (counted, not located). */
  readonly donor: { readonly convective: 'from' | 'to'; readonly drift: 'from' | 'to' }
}

/** Cells and faces along the route, the cell grid per section from `lineClosureInputs.cells` (D2-09; N = 60). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: connections/multiphase-pipeline.md#equations-and-validity
export const lineGeometry = (parameters: LineParameters, cells: LineClosureInputs['cells'], closure: LineClosureInputs): LineGeometry => {
  const top = (end: 'from' | 'to') => {
    const riser = parameters.risers.filter(r => r.end === end)
    if (riser.length !== 1 || riser[0]!.riserType !== 'rigid-jacket') return unsupported('a later case (riser form)', `${parameters.itemId} riser at ${end}: only one vertical rigid-jacket riser is built`)
    return riser[0]!.topsidesElevation_m
  }
  const [zFrom, zTo, dFrom, dTo] = [top('from'), top('to'), -parameters.fromEndWaterDepth_m, -parameters.toEndWaterDepth_m]
  const sections: ReadonlyArray<readonly [number, number, number, number]> = [
    [cells.spoolCarlGustaf, parameters.spoolLength_m.from, zFrom, zFrom], [cells.riserCarlGustaf, zFrom - dFrom, zFrom, dFrom],
    [cells.seabed, parameters.routeLength_m, dFrom, dTo], [cells.riserSilvia, zTo - dTo, dTo, zTo], [cells.spoolSilvia, parameters.spoolLength_m.to, zTo, zTo],
  ]
  const D = parameters.innerDiameter_m
  const area_m2 = Math.PI * D * D / 4 // xbuild:literal circle area
  const out: LineCell[] = []
  for (const [n, length, z0, z1] of sections) for (let k = 0; k < n; k++) {
    const elevation_m = z0 + (z1 - z0) * (k + 1 / 2) / n
    out.push({ cellId: `${parameters.itemId}.cell-${out.length + 1}`, length_m: length / n, volume_m3: area_m2 * length / n, elevation_m, submerged: elevation_m < 0 })
  }
  const faces = out.slice(1).map((cell, k): LineFace => {
    const length_m = (out[k]!.length_m + cell.length_m) / 2
    const sinTheta = (cell.elevation_m - out[k]!.elevation_m) / length_m
    if (!(Math.abs(sinTheta) <= 1)) throw new Error(`unsupported: face ${k + 1} of ${parameters.itemId} has sin θ ${sinTheta}`)
    return { faceId: `${parameters.itemId}.face-${k + 1}`, from: k, length_m, sinTheta, faceClass: Math.abs(sinTheta) < closure.nearHorizontalSine ? 'seabed' : 'riser' }
  })
  return { itemId: parameters.itemId, innerDiameter_m: D, area_m2, wallRoughness_m: parameters.wallRoughness_m, cells: out, faces, overallHeatTransferCoefficient_W_per_m2_K: parameters.overallHeatTransferCoefficient_W_per_m2_K, seaTemperature_K: parameters.seaTemperature_K }
}

/** The end link at `end`: the valve from its block row, the pipe from the valve to the end cell's centre. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
export const lineEndLink = (geometry: LineGeometry, end: 'from' | 'to', volumeId: string, valve: { readonly tag: string; readonly characteristic: string; readonly flowCoefficientMax_m2: number; readonly pressureDropRatioFactor_fraction?: number | undefined }): EndLink => {
  const cell = end === 'from' ? geometry.cells[0]! : geometry.cells[geometry.cells.length - 1]!
  const D = geometry.innerDiameter_m
  const pipeLength_m = cell.length_m / 2
  const K = colebrook(Infinity, geometry.wallRoughness_m / D) * pipeLength_m / D
  const pipeCoefficient_m2 = geometry.area_m2 * Math.sqrt(2 / K)
  return {
    end, valveTag: valve.tag, volumeId, characteristic: valve.characteristic, valveCoefficientMax_m2: valve.flowCoefficientMax_m2, pressureDropRatioFactor_fraction: valve.pressureDropRatioFactor_fraction,
    pipeLength_m, pipeCoefficient_m2, boreArea_m2: geometry.area_m2, seriesCoefficient_m2: (valve.flowCoefficientMax_m2 ** -2 + pipeCoefficient_m2 ** -2) ** (-1 / 2), throatArea: 'C/sqrt2 (W2-14)',
  }
}

type PhaseLump = { readonly mass: number; readonly volume: number; readonly moles: Float64Array; readonly enthalpy: number }

/** Who donates a draw: a line cell donates every phase of its held split (D2-71, D2-72: a D-8-absent phase included, at
 * the properties D2-70 evaluates); a vessel (the manifold behind the departure link) only its reported phases (D-8,
 * E-6/E-7). */
export type LinkDonor = 'line-cell' | 'vessel'
/** A state with every phase it holds in place of the reported ones: how a line cell donates, and how a throat is read. */
const donated = (state: FlashState): FlashState => ({ ...state, split: state.held.split, phases: state.held.phases })
/** The phases D-8 lets no vessel draw (absent, though they hold moles). */
// spec: model/phase-properties.md#bookkeeping-and-presence
export const undrawnPhases = (state: FlashState): ReadonlyArray<TablePhase> => state.held.split.phases.filter(phase => !state.split.phases.includes(phase))
/** A vessel's state as it donates: all but `undrawn`, D-8's choice at the step's start. Chosen anew at each iterate, the
 * flow would jump where a phase crosses D-8's threshold, and a step that ends there would have no solution. */
const drawnFrom = (state: FlashState, undrawn: ReadonlyArray<TablePhase> = undrawnPhases(state)): FlashState => {
  const { split, phases } = state.held, kept = split.phases.flatMap((phase, j) => (undrawn.includes(phase) ? [] : [j]))
  return { ...state, split: { ...split, phases: kept.map(j => split.phases[j]!), amounts: Float64Array.from(kept, j => split.amounts[j]!), moles: kept.map(j => split.moles[j]!) }, phases: phases.filter(p => !undrawn.includes(p.phase)) }
}

interface Lumps { readonly gas: PhaseLump; readonly liquid: PhaseLump }
/** Kept per state: both faces of a cell read them, each for its flows and for its momentum. */
const lumpsOf = new WeakMap<FlashState, Lumps>()
/** The cell's gas and its one liquid field (oil and aqueous together, OE-13), by mass, volume, moles and enthalpy, over
 * every phase the cell holds (D2-71). */
const lumps = (cell: FlashState): Lumps => {
  const known = lumpsOf.get(cell)
  if (known !== undefined) return known
  const { split, phases } = cell.held
  const nc = split.moles[0]!.length
  const lump = (liquid: boolean): PhaseLump => phases.reduce((sum, p) => (p.phase !== 'gas') !== liquid ? sum : {
    mass: sum.mass + p.moles * p.molarMass_kg_per_mol, volume: sum.volume + p.moles * p.molarVolume_m3_per_mol, enthalpy: sum.enthalpy + p.moles * p.molarEnthalpy_J_per_mol,
    moles: sum.moles.map((v, i) => v + split.moles[split.phases.indexOf(p.phase)]![i]!),
  }, { mass: 0, volume: 0, moles: new Float64Array(nc), enthalpy: 0 })
  const made = { gas: lump(false), liquid: lump(true) }
  lumpsOf.set(cell, made)
  return made
}

/** A mass flow (kg/s) of a phase lump as component and enthalpy flows; a flow out of a cell without the phase raises. */
const carried = (lump: PhaseLump, massFlow: number, into: { moles: Float64Array; enthalpy: number }): void => {
  if (massFlow === 0) return
  if (!(lump.mass > 0)) unsupported('a later case (a phase leaving a line cell)', `${massFlow} kg/s drawn from an absent phase`)
  for (let i = 0; i < into.moles.length; i++) into.moles[i]! += massFlow * lump.moles[i]! / lump.mass
  into.enthalpy += massFlow * lump.enthalpy / lump.mass
}

const faceState = (face: LineFace, a: FlashState, b: FlashState, W: number, area: number) => {
  for (const [s, c] of [[a, face.from], [b, face.from + 1]] as const) if (!(s.gasVolumeFraction > 0)) warnOrStop('line-cell-liquid-full', `cell ${c + 1}`, `cell ${c + 1} has gas fraction ${s.gasVolumeFraction} (E-13)`, s.gasVolumeFraction)
  const [la, lb] = [lumps(a), lumps(b)]
  const density = (l: { gas: PhaseLump; liquid: PhaseLump }) => (l.gas.mass + l.liquid.mass) / (l.gas.volume + l.liquid.volume)
  const meanDensity = (density(la) + density(lb)) / 2
  return { la, lb, meanDensity, j: W / (area * meanDensity), liquidFraction: 1 - (a.gasVolumeFraction + b.gasVolumeFraction) / 2 }
}

/** OE-14 phase flows at face f for mixture mass flow W (kg/s) between cell states a (from) and b (to). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
export const faceFlux = (face: LineFace, geometry: LineGeometry, a: FlashState, b: FlashState, W_kg_per_s: number, drift: DriftTable): FaceFlux => {
  const A = geometry.area_m2
  const { la, lb, j, liquidFraction } = faceState(face, a, b, W_kg_per_s, A)
  const s = driftAtFace(drift, face.faceClass, face.sinTheta, liquidFraction, j).s_m_per_s
  const [up, upAlpha] = j >= 0 ? [la, a.gasVolumeFraction] : [lb, b.gasVolumeFraction]
  const [gasSource, gasAlpha, liquidSource, liquidAlpha] = s >= 0 ? [la, a.gasVolumeFraction, lb, 1 - b.gasVolumeFraction] : [lb, b.gasVolumeFraction, la, 1 - a.gasVolumeFraction]
  const J = gasAlpha * liquidAlpha * s
  const nc = a.split.moles[0]!.length
  const gas = { moles: new Float64Array(nc), enthalpy: 0 }
  const liquid = { moles: new Float64Array(nc), enthalpy: 0 }
  if (up.gas.mass > 0) carried(up.gas, A * up.gas.mass / up.gas.volume * upAlpha * j, gas)
  if (gasSource.gas.mass > 0) carried(gasSource.gas, A * gasSource.gas.mass / gasSource.gas.volume * J, gas)
  if (up.liquid.mass > 0) carried(up.liquid, A * up.liquid.mass / up.liquid.volume * (1 - upAlpha) * j, liquid)
  if (liquidSource.liquid.mass > 0) carried(liquidSource.liquid, -A * liquidSource.liquid.mass / liquidSource.liquid.volume * J, liquid)
  return {
    gas: { component_mol_per_s: gas.moles, enthalpy_W: gas.enthalpy }, liquid: { component_mol_per_s: liquid.moles, enthalpy_W: liquid.enthalpy },
    mixtureFlux_m_per_s: j, drift_m_per_s: s, donor: { convective: j >= 0 ? 'from' : 'to', drift: s >= 0 ? 'from' : 'to' },
  }
}

/** OE-14 dW_f/dt, kg/s2: A[(p_c − p_c+1)/Δx_f − ρ̄ g sin θ − τ_f], τ_f from (a)'s HY-6 shear or HY-2 on the mixture
 * (viscosities of the table's mean state). `valve_m2`: C f(h) of a valve at the face, whose loss W²/(ρ̄ C²) adds to the
 * friction. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const faceMomentumDerivative = (face: LineFace, geometry: LineGeometry, a: FlashState, b: FlashState, W_kg_per_s: number, drift: DriftTable, valve_m2 = Infinity): number => {
  const A = geometry.area_m2
  const { meanDensity, j, liquidFraction } = faceState(face, a, b, W_kg_per_s, A)
  const { mean } = drift.inputs
  const tau = driftAtFace(drift, face.faceClass, face.sinTheta, liquidFraction, j).tau_Pa_per_m
    ?? homogeneousFriction(geometry.innerDiameter_m, geometry.wallRoughness_m, meanDensity, mean.liquidViscosity_Pa_s * liquidFraction + mean.gasViscosity_Pa_s * (1 - liquidFraction), j)
  const valveLoss = W_kg_per_s * Math.abs(W_kg_per_s) / (meanDensity * valve_m2 ** 2 * face.length_m)
  return A * ((a.pressure_Pa - b.pressure_Pa) / face.length_m - meanDensity * g * face.sinTheta - tau - valveLoss)
}

/** OE-16 heat loss of a cell to sea, W (positive out); 0 above the sea surface. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
export const cellHeatLoss = (geometry: LineGeometry, cell: LineCell, temperature_K: number): number =>
  cell.submerged ? geometry.overallHeatTransferCoefficient_W_per_m2_K * Math.PI * geometry.innerDiameter_m * cell.length_m * (temperature_K - geometry.seaTemperature_K) : 0

/** Whether the link's law switches with the gas mass fraction. A link without x_T (13XV0010) takes HEM at every gas mass
 * fraction, with no gas branch (CR-39, *Series links*, rule 3). */
// spec: model/valves-and-actuators.md#series-links
export const switchesLaw = (link: Pick<EndLink, 'pressureDropRatioFactor_fraction'>): boolean => link.pressureDropRatioFactor_fraction !== undefined

/** k of rule 1: π²/8 · 10⁻¹²/N_5 · ((K_v/C)/(K_v/C_v))², from C = Q √(ρ/Δp) in SI (K_v = 36 000 C), K_v = 0.865 C_v and
 * N_5 = 0.00241 for C_v and mm. */
const attachedFittings = Math.PI ** 2 / 8 * 1e-12 / 0.00241 * (36000 / 0.865) ** 2 // xbuild:literal *Series links* rule 1, the page's formula (0.887)
/** x_T of a link whose throttling element has C = `C_m2` (at its travel) and `xT`, in a link of `link_m2`, with the
 * elements upstream of it at `upstream_m2` (Infinity: none). */
// spec: model/valves-and-actuators.md#series-links
export const seriesXT = (xT: number, C_m2: number, link_m2: number, upstream_m2: number): number =>
  xT * (C_m2 / link_m2) ** 2 / (1 + attachedFittings * xT * (C_m2 / upstream_m2) ** 2)

/** OE-15 link flow from `upstream` to `downstream` (mixture at in-situ fractions, no slip in a valve) by HY-4 at the
 * upstream gas mass fraction: HEM, the gas form, or between them their blend; a link without x_T takes HEM alone (rules 3
 * and 4). γ is from the upstream face's `gasGammaAt` (D2-13). 0 at zero travel. `inSeries_m2`: C f(h) of an on/off valve
 * in series with the link (20XV5003); it and the pipe are on the line's side, so upstream of the valve only where the line
 * supplies. Below Δp_reg both laws are CR-50's cubic; Δp < 0 raises (`endLinkFlowEitherWay` takes the flow from the side
 * with the higher pressure). A line cell upstream donates its held split (D2-71, D2-72), a vessel what D-8 lets it draw
 * (`undrawn`). The HEM throat counts every phase of what was drawn: one left out below D-8 there would take its share of
 * h_1 − h_t with it, and the flow would jump. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const endLinkFlow = (link: EndLink, upstream: LinkSide, downstream: FlashState, travel: number, settings: FlashSettings, branchOf?: (gasMassFraction: number) => MultiphaseLaw | undefined, inSeries_m2 = Infinity): { readonly flow: InventoryFlow; readonly law: MultiphaseLaw; readonly gasMassFraction: number } => {
  const mix = mixtureOfState(upstream.face, upstream.donor === 'line-cell' ? donated(upstream.state) : drawnFrom(upstream.state, upstream.undrawn))
  const [p1, p2] = [upstream.state.pressure_Pa, downstream.pressure_Pa]
  // D2-31: `branchOf` holds init's start-integration branch; else the real switch.
  const law: MultiphaseLaw = switchesLaw(link) ? branchOf?.(mix.gasMassFraction) ?? hy4Law(mix.gasMassFraction) : 'hy4-hem-subcritical'
  const w = law === 'hy4-hem-subcritical' ? 0 : gasFormShare(mix.gasMassFraction)
  const f = inherentCharacteristic(link.characteristic, travel)
  const C = f === 0 ? 0 : ((link.valveCoefficientMax_m2 * f) ** -2 + link.pipeCoefficient_m2 ** -2 + inSeries_m2 ** -2) ** (-1 / 2)
  /** The gas form on the homogeneous density; choked wherever HEM is (the ratio cap 1 − p_t* / p_1). */
  const gasForm = (ps: PsFlash): number => {
    const valve = link.valveCoefficientMax_m2 * f, upstream_m2 = upstream.donor === 'line-cell' ? (link.pipeCoefficient_m2 ** -2 + inSeries_m2 ** -2) ** (-1 / 2) : Infinity
    const xT = seriesXT(link.pressureDropRatioFactor_fraction!, valve, C, upstream_m2), gamma = upstream.face.gasGammaAt(p1, upstream.state.temperature_K).gamma
    return lowDropFlow(p1 - p2, drop => {
      const x = (p1 - downstreamAt(drop)) / p1
      // Where HEM's flux still rises at p_2 its critical ratio is beyond x and caps nothing.
      const cap = hemChokeFlux(ps, mix, downstreamAt(drop)).regime === 'hy4-hem-subcritical' ? Infinity : hemCriticalRatio(ps, mix, Math.min(x, gammaXT(gamma, xT)))
      return iecGasFlow(C, xT, gamma, p1, mix.density_kg_per_m3, x, cap)
    })
  }
  let massFlow = 0
  if (C > 0 && p2 > p1) return unsupported('plan-RC-13 (link reverse flow)', `${link.valveTag} at Δp ${p1 - p2}`)
  // At and above Δp_reg the law reads p_2 itself, not p_1 less the drop, so that nothing there changes by a digit.
  const downstreamAt = (drop: number) => (drop === p1 - p2 ? p2 : p1 - drop)
  if (C > 0) {
    const ps: PsFlash = (N, S, p, T) => donated(solvePS(upstream.face, N, S, p, T, settings, upstream.state.leftOut))
    const hem = w === 1 ? 0 : lowDropFlow(p1 - p2, drop => hemFlow(ps, mix, C, downstreamAt(drop), switchesLaw(link) ? undefined : link.boreArea_m2))
    massFlow = w === 0 ? hem : (1 - w) * hem + w * gasForm(ps)
  }
  const flow = { component_mol_per_s: mix.component_mol.map(n => massFlow * n / mix.mass_kg), enthalpy_W: massFlow * mix.enthalpy_J_per_kg }
  return { flow, law, gasMassFraction: mix.gasMassFraction }
}

/** One side of an end link: its live state, its face and how it donates; of a vessel, the phases not drawn in this step
 * (absent: D-8 at the state itself). */
export interface LinkSide { readonly state: FlashState; readonly face: PropertyFace; readonly donor: LinkDonor; readonly undrawn?: ReadonlyArray<TablePhase> | undefined }

/** The simplified settings (`blend`, rc47.ts): within ±`width` the link carries two streams at once, `a`'s fluid at the drop
 * (width + d)²/(4 width) and `b`'s back at (width − d)²/(4 width). The two drops differ by d and meet the one-way law at
 * ±width with its slope, so nothing kinks where the flow turns. Each side gives only what it holds, and what leaves one
 * side enters the other. */
const blendedLinkFlow = (link: EndLink, a: LinkSide, b: LinkSide, d: number, width: number, travel: number, settings: FlashSettings, branchOf: ((gasMassFraction: number) => MultiphaseLaw | undefined) | undefined, inSeries_m2: number): ReturnType<typeof endLinkFlow> & { readonly source: LinkSide } => {
  const oneWay = (from: LinkSide, drop: number) => endLinkFlow(link, from, { ...from.state, pressure_Pa: from.state.pressure_Pa - drop }, travel, settings, branchOf, inSeries_m2)
  const out = oneWay(a, (width + d) ** 2 / (4 * width)), back = oneWay(b, (width - d) ** 2 / (4 * width)) // xbuild:literal numerical: the smooth positive part
  const flow = { component_mol_per_s: out.flow.component_mol_per_s.map((v, i) => v - back.flow.component_mol_per_s[i]!), enthalpy_W: out.flow.enthalpy_W - back.flow.enthalpy_W }
  return d >= 0 ? { ...out, flow, source: a } : { ...back, flow, source: b }
}

/** OE-15 at any pressure difference (CR-50): the flow from `a` to `b`, negative when it runs the other way. The side with
 * the higher pressure supplies the pressure, the mixture, the gas mass fraction, the composition and the enthalpy;
 * `source` names it. At zero difference the flow is zero whichever side is asked. `blend_Pa`: within it, both sides'
 * fluid at once (`blendedLinkFlow`). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: model/valves-and-actuators.md#low-pressure-drop-and-reverse-flow
export const endLinkFlowEitherWay = (link: EndLink, a: LinkSide, b: LinkSide, travel: number, settings: FlashSettings, branchOf?: (gasMassFraction: number) => MultiphaseLaw | undefined, inSeries_m2 = Infinity, blend_Pa?: number): ReturnType<typeof endLinkFlow> & { readonly source: LinkSide } => {
  const d = a.state.pressure_Pa - b.state.pressure_Pa
  if (blend_Pa !== undefined && Math.abs(d) < blend_Pa) return blendedLinkFlow(link, a, b, d, blend_Pa, travel, settings, branchOf, inSeries_m2)
  if (a.state.pressure_Pa >= b.state.pressure_Pa) return { ...endLinkFlow(link, a, b.state, travel, settings, branchOf, inSeries_m2), source: a }
  const back = endLinkFlow(link, b, a.state, travel, settings, branchOf, inSeries_m2)
  return { ...back, flow: { component_mol_per_s: back.flow.component_mol_per_s.map(v => -v), enthalpy_W: -back.flow.enthalpy_W }, source: b }
}
