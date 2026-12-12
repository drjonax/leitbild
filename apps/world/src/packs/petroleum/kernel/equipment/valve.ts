// A CA-driven liquid control valve at F1-RC03 (PRC; interface by SE at plan-RC-03, body in code-valves). Travel: a
// positioner lag (state hStar) followed by a stroke-rate limit (state h), clamped at the ends (E-2 is a clamp, no ledger).
// Flow: linear characteristic on a held drop, Q = Q_ref·f(h)/f(h_ref) at the run's point (W-17: the full IEC law
// needs p_c). Other characteristics are refused. A valve closed at the point has no capacity: demanding flow raises.
import { one } from '../../blocks/reader.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'
import { phaseMolarVolumesAt } from '../properties/phase-volume.ts'
import { familyOfVolume, type PropertyTable } from '../properties/table-reader.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'

/** A valve as the travel and held-drop laws read it, from the vessel block's `valves[]` and the hot reference. */
export interface HeldDropValve {
  readonly tag: string
  /** The liquid the valve draws (its `service`): oil from the bay, aqueous from the separation section (OE-07). */
  readonly phase: 'oil' | 'aqueous'
  readonly positionerTimeConstant_s: number
  readonly strokeTimeOpen_s: number
  readonly strokeTimeClose_s: number
  /** The hot-reference outlet stream's volume flow, m3/s, and `valveOpening_fraction`, at the run's point. */
  readonly referenceFlow_m3_per_s: number
  readonly referenceOpening_fraction: number
}

/** A valve's slice of the y vector, in this order (owner: the valve). */
export interface ValveTravel {
  readonly hStar: number
  readonly h: number
}

type Liquid = 'oil' | 'aqueous'
const services: Readonly<Record<string, Liquid>> = { 'oil-outlet': 'oil', 'water-outlet': 'aqueous' }
const massFlow = { oil: 'oilMassFlow_kg_per_s', aqueous: 'aqueousMassFlow_kg_per_s' } as const

/** The hot-reference outlet stream of `volumeId` at `point` that carries the liquid `phase` and nothing else. */
const outletStream = (volumeId: string, point: string, phase: Liquid) => one(op01HotReference.get('streams'),
  s => s.tag === volumeId && s.fieldLifePoint === point && s.gasMassFlow_kg_per_s === 0 && s[massFlow[phase === 'oil' ? 'aqueous' : 'oil']] === 0 && s[massFlow[phase]] > 0,
  `op01-hot-reference#streams outlet of ${volumeId} carrying only ${phase} at ${point}`)

/** The valve `tag` of `volumeId`'s vessel block at `fieldLifePoint`, its reference flow from the outlet stream's
 * moles times the liquid molar volume on `table`'s face of the volume; refuses a characteristic other than linear, a
 * missing actuator key, and a reference flow shared with another valve open at the point (not attributable). */
// spec: model/valves-and-actuators.md#control-valves
// spec: model/valves-and-actuators.md#inherent-characteristics
export const heldDropValve = (volumeId: string, tag: string, fieldLifePoint: string, table: PropertyTable): HeldDropValve => {
  if (op01SHpSeparator.get('vesselTag') !== volumeId) throw new Error(`unsupported: no vessel block with valves is built for ${volumeId} at F1-RC03 (op01-s-hp-separator only)`)
  const valves = op01SHpSeparator.get('valves') as ReadonlyArray<Readonly<Record<string, unknown>>>
  const element = one(valves, v => v.tag === tag, `op01-s-hp-separator#valves[tag=${tag}]`)
  if (element.characteristic !== 'linear') throw new Error(`unsupported: ${tag} characteristic ${String(element.characteristic)}; only linear is built (F1-RC03)`)
  const phase = services[String(element.service)]
  if (phase === undefined) throw new Error(`unsupported: ${tag} service ${String(element.service)} is not a liquid outlet`)
  const number = (key: string): number => {
    if (typeof element[key] !== 'number') throw new Error(`unsupported: op01-s-hp-separator#valves[tag=${tag}].${key} is absent; the valve is not built`)
    return element[key]
  }
  const opening = (t: unknown) => one(op01HotReference.get('equipment'), e => e.tag === t && e.fieldLifePoint === fieldLifePoint, `op01-hot-reference#equipment[tag=${String(t)},fieldLifePoint=${fieldLifePoint}]`).valveOpening_fraction as number
  const sharing = valves.filter(v => v.tag !== tag && v.service === element.service && opening(v.tag) > 0)
  if (sharing.length > 0 && opening(tag) > 0) throw new Error(`unsupported: ${tag} and ${sharing.map(v => String(v.tag)).join(', ')} share the ${phase} outlet flow at ${fieldLifePoint}; the held-drop reference is not attributable`)
  const [stream, molarMass, water] = [outletStream(volumeId, fieldLifePoint, phase), molarMassesAtPin(), outletStream(volumeId, fieldLifePoint, 'aqueous').moleFraction_mol_per_mol]
  const aqueousMolarMass = water.reduce((sum, x, i) => sum + x * molarMass[i]!, 0) / water.reduce((sum, x) => sum + x, 0)
  const v = phaseMolarVolumesAt(familyOfVolume(table, volumeId), table.layout.grid, stream.pressure_Pa, stream.temperature_K, aqueousMolarMass)
  const moles = molarFlowOf(stream[massFlow[phase]], stream.moleFraction_mol_per_mol, molarMass)
  return {
    tag, phase, positionerTimeConstant_s: number('positionerTimeConstant_s'), strokeTimeOpen_s: number('strokeTimeOpen_s'), strokeTimeClose_s: number('strokeTimeClose_s'),
    referenceFlow_m3_per_s: moles * (phase === 'oil' ? v.oil_m3_per_mol : v.aqueous_m3_per_mol), referenceOpening_fraction: opening(tag),
  }
}

/** d(hStar)/dt and dh/dt for the controller's demand (fraction); the rate limit's Δt is the integrator step `step_s`
 * (signature change). Travel clamped to [0, 1]: no motion past an end. */
// spec: model/valves-and-actuators.md#valve-opening
// spec: model/valves-and-actuators.md#validity-and-events
export const valveTravelDerivative = (valve: HeldDropValve, demand_fraction: number, travel: ValveTravel, step_s: number): ValveTravel => {
  if (!(demand_fraction >= 0 && demand_fraction <= 1)) throw new Error(`unsupported: demand ${demand_fraction} on ${valve.tag} outside [0, 1]`)
  if (!(step_s > 0)) throw new Error(`unsupported: travel step ${step_s} s on ${valve.tag}`)
  const rate = Math.min(Math.max((travel.hStar - travel.h) / step_s, -1 / valve.strokeTimeClose_s), 1 / valve.strokeTimeOpen_s)
  const stopped = (travel.h >= 1 && rate > 0) || (travel.h <= 0 && rate < 0)
  return { hStar: (demand_fraction - travel.hStar) / valve.positionerTimeConstant_s, h: stopped ? 0 : rate }
}

/** Liquid volume flow at travel h on the held drop, m3/s: zero at zero travel (f(0) = 0); `unsupported` (W-17) when
 * the valve opens and its reference opening is 0. */
// spec: model/valves-and-actuators.md#liquid-flow
export const heldDropFlow = (valve: HeldDropValve, travel_fraction: number): number => {
  if (travel_fraction === 0) return 0
  if (!(valve.referenceOpening_fraction > 0)) throw new Error(`unsupported: ${valve.tag} is closed at the run's point, so its held-drop capacity is unknown; the full liquid law needs p_c (W-17)`)
  if (!(travel_fraction >= 0 && travel_fraction <= 1)) throw new Error(`unsupported: ${valve.tag} travel ${travel_fraction} outside [0, 1]`)
  return valve.referenceFlow_m3_per_s * travel_fraction / valve.referenceOpening_fraction
}

// ---- F2 outlets (interface by SE, xbuild 2026-12-12-s2, plan-RC-47; bodies in case-RC-47, PRC). ----

/** F2 liquid outlet (20LV5001/5002, 20LV2001/2002): Q = C_max f(h) √(Δp_s0/ρ_1) with Δp_s0 the valve's drop at the
 * solved start state, held for the run (W-17: p_c exists only for PC1–PC8, W2-18). */
export interface HeldDropLiquid { readonly valveTag: string; readonly heldDrop_Pa: number; readonly label: 'held-drop (W-17)' }

// spec: model/valves-and-actuators.md#liquid-flow
export const heldDropLiquidFlow = (valve: HeldDropLiquid, travel_fraction: number, inletDensity_kg_per_m3: number): number =>
  unsupported('case-RC-47 (valve)', `heldDropLiquidFlow(${valve.valveTag}, ${travel_fraction}, ${inletDensity_kg_per_m3})`)

/** D2-14 (OQ-2): the interim element for 20NRV5001, replaced when CR-40 gives its C and x_T. */
export const directionOnlyLabel = 'direction-only (W2-16)'

/** The element's numerical setting against chatter (D2-14), recorded in the receipt: it closes when the link's drop
 * p_up − p_down falls to 0 (flow would reverse) and reopens only at `reopen_Pa`. No engineering meaning. */
export interface DirectionOnlySetting { readonly reopen_Pa: number; readonly label: 'xbuild:literal (D2-14 hysteresis)' }

/** SE's value: small against 20PV5001's drop at the RC-47 points (order 0.4 MPa, #fieldStreams), far above the Newton
 * tolerance. */
export const directionOnlySetting: DirectionOnlySetting = { reopen_Pa: 1000, label: 'xbuild:literal (D2-14 hysteresis)' } // xbuild:literal D2-14 hysteresis, SE

/** A check element with no resistance of its own and no closure dynamics: open passes the link's flow, closed blocks it. */
export interface DirectionOnlyCheck { readonly valveTag: string; readonly label: typeof directionOnlyLabel; readonly setting: DirectionOnlySetting }

/** Its discrete mode, held through each step (f stays smooth) and updated at the accepted step's end; logic-like state,
 * not y. `switches` counts mode changes; `reverseBlocked` is set by any closing. */
export interface DirectionOnlyState { readonly open: boolean; readonly switches: number; readonly reverseBlocked: boolean }

// spec: model/valves-and-actuators.md#check-valves
export const directionOnlyUpdate = (check: DirectionOnlyCheck, state: DirectionOnlyState, upstream_Pa: number, downstream_Pa: number): DirectionOnlyState =>
  unsupported('case-RC-47 (valve)', `directionOnlyUpdate(${check.valveTag}, ${state.open}, ${upstream_Pa}, ${downstream_Pa})`)

/** An F2 gas outlet into F0 at F0's held pressure (`f2-to-f0`): 20PV5001 + 20NRV5001 (direction-only) to 27VG001;
 * `s2s3-mp-sep` + 20XV2004 + 20NRV2001 from 20VA002. IEC gas form on the series C, γ the inlet's derived γ (D2-13). */
export interface GasLink {
  readonly linkId: string
  /** Valve, partition valve, check valve, in flow order. */
  readonly elements: ReadonlyArray<string>
  readonly downstream: 'f0-held'
  readonly check?: DirectionOnlyCheck | undefined
}

/** Mass flow, kg/s, at the control valve's travel; 0 while the check element is closed. */
// spec: model/valves-and-actuators.md#gas-and-vapour-flow
export const gasLinkFlow = (link: GasLink, travel_fraction: number, upstream: { readonly state: FlashState; readonly face: PropertyFace }, downstream_Pa: number, check?: DirectionOnlyState): number =>
  unsupported('case-RC-47 (valve)', `gasLinkFlow(${link.linkId}, ${travel_fraction}, ${upstream.state.pressure_Pa} on ${upstream.face.volumeId}, ${downstream_Pa}, ${check?.open})`)
