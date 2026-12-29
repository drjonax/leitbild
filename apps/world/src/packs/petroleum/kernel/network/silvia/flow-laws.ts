// The flow through the valves around the simple vessels, kg/s, by the page's laws on constant phase densities: a liquid by
// the square root of the drop, gas by the IEC form, and what is drawn as both by its mass shares of the two on the mixed
// density. The liquid coefficient is the page's times one factor for each outlet, `calibration`, which makes the valve
// pass the hot reference's flow at the hot reference's opening: it stands for the flashing the simple law leaves out.
import { op01SCoalescerStabilisation } from '../../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SHpSeparator } from '../../../blocks/op01-s-hp-separator.ts'
import { op01SLpSeparator } from '../../../blocks/op01-s-lp-separator.ts'
import { op01SMpSeparator } from '../../../blocks/op01-s-mp-separator.ts'
import { op01SReliefBlowdown } from '../../../blocks/op01-s-relief-blowdown.ts'
import { one } from '../../../blocks/reader.ts'
import { iecGasFlow, inherentCharacteristic } from '../../equipment/choke.ts'
import { onOffCoefficient, onOffValveOf, seriesShare, type FailAction, type OnOffValve } from '../../equipment/on-off-valve.ts'
import type { Nozzle } from './part.ts'
import { equipmentAt, streamAt, type SeparationPoint } from './reference.ts'

/** The standard atmosphere, Pa: the pressure of every boundary whose own the pages don't give (produced water, the relief valves' outlets). */
export const standardAtmosphere_Pa = 101325 // xbuild:literal exact by definition (10th CGPM, 1954)

export interface ControlValve { readonly tag: string; readonly flowCoefficientMax_m2: number; readonly characteristic: string; readonly pressureDropRatioFactor_fraction: number; readonly strokeTimeOpen_s: number; readonly strokeTimeClose_s: number; readonly positionerTimeConstant_s: number; readonly failAction: FailAction }
const vesselValves = () => [op01SHpSeparator.get('valves'), op01SMpSeparator.get('valves'), op01SLpSeparator.get('valves'), op01SCoalescerStabilisation.get('valves')].flat() as unknown as ReadonlyArray<ControlValve>
/** A control valve of the separation train by its tag. */
// spec: model/valves-and-actuators.md#control-valves
export const controlValveOf = (tag: string): ControlValve => one(vesselValves(), v => v.tag === tag, `the control valve ${tag}`)

export type Read = (tag: string) => number
const shutdownValves = new Map<string, OnOffValve>()
const shutdownValve = (tag: string) => shutdownValves.get(tag) ?? (shutdownValves.set(tag, onOffValveOf(tag)), shutdownValves.get(tag)!)
/** What shutdown valves in a line leave of a flow that something else sets (wells, a compressor, a pump). */
// spec: model/valves-and-actuators.md#onoff-valves
export const lineOpen = (tags: ReadonlyArray<string>, read: Read): number => tags.reduce((share, tag) => share * inherentCharacteristic(shutdownValve(tag).characteristic, read(`travel.${tag}`)), 1)

/** An outlet: its control valves side by side, and the shutdown valves in its line. */
export interface Outlet { readonly valves: ReadonlyArray<ControlValve>; readonly inLine: ReadonlyArray<string>; readonly calibration: number }
/** The outlet's coefficient at the travels of now, m2, the shutdown valves in series; one that is shut stops it. */
const coefficient = ({ valves, inLine }: Outlet, read: Read): number => {
  if (inLine.some(tag => read(`travel.${tag}`) === 0)) return 0
  const C = valves.reduce((sum, v) => sum + v.flowCoefficientMax_m2 * inherentCharacteristic(v.characteristic, read(`travel.${v.tag}`)), 0)
  return C * inLine.reduce((share, tag) => share * seriesShare(C, onOffCoefficient(shutdownValve(tag), read(`travel.${tag}`))), 1)
}
/** kg/s from `from` to a pressure; none against it. */
// spec: model/valves-and-actuators.md#liquid-flow
// spec: model/valves-and-actuators.md#gas-and-vapour-flow
export const outletFlow = (outlet: Outlet, from: Nozzle, to_Pa: number, gasGamma: number, read: Read): number => {
  const drop = from.pressure_Pa - to_Pa, C = drop > 0 ? coefficient(outlet, read) : 0
  if (C === 0) return 0
  const liquid = outlet.calibration * C * Math.sqrt(drop * from.density_kg_per_m3), { gas } = from.draw
  return gas === 0 ? liquid : (1 - gas) * liquid + gas * iecGasFlow(C, outlet.valves[0]!.pressureDropRatioFactor_fraction, gasGamma, from.pressure_Pa, from.density_kg_per_m3, drop / from.pressure_Pa)
}
const lifePoints = ['plateau', 'early', 'late'] as const
/** The factor of a liquid outlet at the point, or, where its valves are shut there, at the first life point where they aren't
 * (1 where they never open). `drop_Pa`, `density_kg_per_m3`: at the outlet in the steady state. */
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const outletOf = (valveTags: ReadonlyArray<string>, inLine: ReadonlyArray<string>, liquid?: { readonly streamId: string; readonly point: SeparationPoint; readonly drop_Pa: number; readonly density_kg_per_m3: number }): Outlet => {
  const valves = valveTags.map(controlValveOf)
  if (liquid === undefined) return { valves, inLine, calibration: 1 }
  for (const fieldLifePoint of [liquid.point.fieldLifePoint, ...lifePoints]) {
    const C = valves.reduce((sum, v) => sum + v.flowCoefficientMax_m2 * inherentCharacteristic(v.characteristic, equipmentAt(v.tag, 'valveOpening_fraction', { fieldLifePoint }) ?? 0), 0)
    const kg_per_s = streamAt(liquid.streamId, { fieldLifePoint })?.massFlow_kg_per_s ?? 0
    if (C > 0 && kg_per_s > 0) return { valves, inLine, calibration: kg_per_s / (C * Math.sqrt(liquid.drop_Pa * liquid.density_kg_per_m3)) }
  }
  return { valves, inLine, calibration: 1 }
}

/** A relief valve by the vessel it protects: one row of the page, with the area of both valves where there are two. */
export interface ReliefValve { readonly tag: string; readonly orificeArea_m2: number; readonly reseatPressure_Pa: number }
// spec: systems/relief-and-flare/relief-and-blowdown.md#selected-values
export const reliefValveOf = (vessel: string): ReliefValve => one(op01SReliefBlowdown.get('psvs') as ReadonlyArray<ReliefValve & { readonly protectedVolumeId: string }>, v => v.protectedVolumeId === vessel, `the relief valve of ${vessel}`)
/** The page gives a discharge coefficient for its blowdown orifices only; the relief valves take the same. */
const discharge = () => op01SReliefBlowdown.get('blowdownOrifices')[0]!.dischargeCoefficient_fraction
/** kg/s through an open relief valve: gas at the speed of sound in the throat, liquid by the drop to the atmosphere. */
// spec: systems/relief-and-flare/relief-and-blowdown.md#equations-and-validity
export const reliefFlow = (valve: ReliefValve, from: Nozzle, g: number): number => {
  const area = discharge() * valve.orificeArea_m2, { gas } = from.draw
  const sonic = area * Math.sqrt(g * from.pressure_Pa * from.density_kg_per_m3 * (2 / (g + 1)) ** ((g + 1) / (g - 1))) // xbuild:literal critical flow of an ideal gas
  return gas * sonic + (1 - gas) * area * Math.sqrt(2 * Math.max(from.pressure_Pa - standardAtmosphere_Pa, 0) * from.density_kg_per_m3)
}
