// The simple blowdown: each section is one gas volume that empties through its hole to the flare, against the page's
// largest back pressure. A shell has one wall temperature, and its steel warms the gas by natural convection. The gas
// keeps the compressibility, heat capacity and viscosity it starts with. A section without a shell (a pipe) keeps its
// gas temperature: the pages' blocks have no steel for it. A separator's own gas empties in the separator's part
// (simple-vessel.ts, which takes `Blowdown`); the gas that ESD traps elsewhere is a part of its own, `trappedGas`.
import { op01DesignBasisS5 } from '../../../blocks/op01-design-basis-s5.ts'
import { op01SCompression } from '../../../blocks/op01-s-compression.ts'
import { op01SEsdSegments } from '../../../blocks/op01-s-esd-segments.ts'
import { op01SEsdSegmentsS5 } from '../../../blocks/op01-s-esd-segments-s5.ts'
import { op01SFlare } from '../../../blocks/op01-s-flare.ts'
import { op01SReliefBlowdown } from '../../../blocks/op01-s-relief-blowdown.ts'
import { op01SReliefS5 } from '../../../blocks/op01-s-relief-s5.ts'
import { op01SScrubbersCoolers } from '../../../blocks/op01-s-scrubbers-coolers.ts'
import { one } from '../../../blocks/reader.ts'
import { standardGravity_m_per_s2, type ShellGeometry } from '../../equipment/vessel.ts'
import type { PropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { unsupported } from '../../unsupported.ts'
import { referenceValue } from '../subsystem-f2-silvia-held.ts'
import { faceOf } from '../subsystem-f2.ts'
import { notCalculated, savedNumber, savedValues, type Nozzle, type SavedValue, type SilviaPart, type StreamConnection } from './part.ts'

/** The hole behind a blowdown valve. `effectiveArea_m2`: its area times its discharge coefficient. */
export interface Hole { readonly effectiveArea_m2: number; readonly back_Pa: number }
/** kg/s through the hole: an ideal gas's nozzle on the gas's own density, at the speed of sound or below it. */
// spec: systems/relief-and-flare/relief-and-blowdown.md#equipment-and-sizing-basis
export const holeFlow = ({ effectiveArea_m2, back_Pa }: Hole, pressure_Pa: number, density_kg_per_m3: number, g: number): number => {
  if (pressure_Pa <= back_Pa) return 0
  const r = Math.max(back_Pa / pressure_Pa, (2 / (g + 1)) ** (g / (g - 1)))
  return effectiveArea_m2 * Math.sqrt(2 * g / (g - 1) * pressure_Pa * density_kg_per_m3 * (r ** (2 / g) - r ** ((g + 1) / g)))
}

/** The gas at the start of a blowdown: what the calculation keeps of it. */
export interface StartGas { readonly pressure_Pa: number; readonly temperature_K: number; readonly density_kg_per_m3: number; readonly gamma: number; readonly heatCapacity_J_per_kg_K: number; readonly viscosity_Pa_s: number; readonly conductivity_W_per_m_K: number }
/** The steel that the gas touches, at one temperature. `length_m`: the convection's, across a lying shell or up a standing one. */
export interface GasWall { readonly area_m2: number; readonly heatCapacity_J_per_K: number; readonly length_m: number; readonly vertical: boolean }
/** What a separator's part needs to empty its own gas: the valve, the hole, and the gas with its wall. */
export interface Blowdown { readonly valveTag: string; readonly connection: StreamConnection; readonly hole: Hole; readonly gas: StartGas; readonly wall: GasWall }

/** W/(m2 K) from wall to gas, by Churchill and Chu for natural convection. */
// spec: model/thermal.md#tw-4-inner-film-coefficient-gas-wetted-wall
export const filmCoefficient = (gas: StartGas, { length_m, vertical }: GasWall, density_kg_per_m3: number, gas_K: number, wall_K: number): number => {
  const { heatCapacity_J_per_kg_K: cp, viscosity_Pa_s: mu, conductivity_W_per_m_K: k } = gas, Pr = cp * mu / k
  const Ra = standardGravity_m_per_s2 * Math.abs(wall_K - gas_K) / gas_K * length_m ** 3 * density_kg_per_m3 ** 2 * cp / (mu * k) // xbuild:literal Rayleigh's length cubed
  const [least, of] = vertical ? [0.825, 0.492] : [0.6, 0.559] // xbuild:literal Churchill and Chu's plate and cylinder
  return (least + 0.387 * Ra ** (1 / 6) / (1 + (of / Pr) ** (9 / 16)) ** (8 / 27)) ** 2 * k / length_m // xbuild:literal Churchill and Chu
}
/** The gas constant of the section's gas with its compressibility, J/(kg K): p = density × this × T. */
const gasConstant = (gas: StartGas): number => gas.pressure_Pa / (gas.density_kg_per_m3 * gas.temperature_K)
/** dT/dt of gas and wall, K/s. `in_K`: what flows in comes at that temperature. `room_m3_per_s`: how fast the room grows. */
// spec: model/thermal.md#tw-1-fluid-side-energy-balance-with-wall-heat
export const temperatureRates = (gas: StartGas, wall: GasWall, at: { readonly gas_kg: number; readonly density_kg_per_m3: number; readonly gas_K: number; readonly wall_K: number }, flow: { readonly in_kg_per_s: number; readonly in_K: number; readonly out_kg_per_s: number; readonly room_m3_per_s: number }): readonly [gas: number, wall: number] => {
  const R = gasConstant(gas), cp = gas.heatCapacity_J_per_kg_K, cv = cp - R
  const heat_W = filmCoefficient(gas, wall, at.density_kg_per_m3, at.gas_K, at.wall_K) * wall.area_m2 * (at.wall_K - at.gas_K)
  const work_W = R * at.gas_K * (flow.out_kg_per_s + at.density_kg_per_m3 * flow.room_m3_per_s)
  return [(heat_W - work_W + flow.in_kg_per_s * (cp * flow.in_K - cv * at.gas_K)) / (at.gas_kg * cv), -heat_W / wall.heatCapacity_J_per_K]
}

/** The gas of a volume at a state, from the property table. Its conductivity isn't there: by Eucken's formula for a gas of
 * large molecules, from the heat capacity and the viscosity. `density_kg_per_m3`: the page's own, where it gives one. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const startGasOf = (table: PropertyTableS2, volumeId: string, pressure_Pa: number, temperature_K: number, density_kg_per_m3?: number): StartGas => {
  const face = faceOf(table, volumeId), of = (field: Parameters<typeof face.propertyAt>[1]) => face.propertyAt('gas', field, pressure_Pa, temperature_K)
  const viscosity_Pa_s = of('viscosity_Pa_s'), heatCapacity_J_per_kg_K = face.heatCapacityAt('gas', pressure_Pa, temperature_K).cp_J_per_kg_K
  return {
    pressure_Pa, temperature_K, density_kg_per_m3: density_kg_per_m3 ?? of('density_kg_per_m3'), gamma: face.gasGammaAt(pressure_Pa, temperature_K).gamma, heatCapacity_J_per_kg_K, viscosity_Pa_s,
    conductivity_W_per_m_K: viscosity_Pa_s * (heatCapacity_J_per_kg_K + 5 / 4 * face.gasConstant_J_per_mol_K / of('molarMass_kg_per_mol')), // xbuild:literal Eucken's formula as modified
  }
}

/** Steel, J/(kg K): the class "carbon and low-alloy steel" of the page's own table, which stands in its text and in no block. */
const steelHeatCapacity = 450 // xbuild:literal model/thermal.md, TW-3, material data
/** The outside of a 2:1 head with its diameter `D`, m2: half an ellipsoid of revolution a quarter of D deep. */
const headArea = (D: number): number => { const e = Math.sqrt(3) / 2; return Math.PI * D ** 2 / 4 * (1 + (1 - e ** 2) / e * Math.atanh(e)) } // xbuild:literal the ellipsoid's surface
/** The part of a shell over `level_m` that the gas touches, with its share of the steel by area. */
// spec: model/thermal.md#tw-3-wall-conduction-through-the-thickness
// spec: basis/design-basis.md#selected-values
export const gasWallOf = (volumeId: string, { internalDiameter_m: D, tangentLength_m: L }: Pick<ShellGeometry, 'internalDiameter_m' | 'tangentLength_m'>, level_m: number, vertical: boolean): GasWall => {
  const row = one(op01DesignBasisS5.get('ratedEnvelopes') as unknown as ReadonlyArray<{ readonly volumeId: string; readonly shellMass_kg?: number; readonly shellMaterial?: string }>, r => r.volumeId === volumeId, `the shell of ${volumeId}`)
  if (row.shellMass_kg === undefined || !/^SA-(516|203)\b/.test(row.shellMaterial ?? '')) unsupported('no case', `the steel of ${volumeId}: ${row.shellMaterial}, ${row.shellMass_kg} kg`)
  const all = Math.PI * D * L + 2 * headArea(D), half = Math.acos(Math.min(Math.max(2 * level_m / D - 1, -1), 1)), depth = D / 4 // xbuild:literal the head's depth
  const area_m2 = vertical ? Math.PI * D * (L + depth - level_m) + headArea(D) : D * half * L + 2 * headArea(D) * (half - Math.sin(half) * Math.cos(half)) / Math.PI
  return { area_m2, heatCapacity_J_per_K: row.shellMass_kg! * steelHeatCapacity * area_m2 / all, length_m: vertical ? L + 2 * depth - level_m : D, vertical }
}

interface SectionRow { readonly sectionId: string; readonly blowdownValveTag: string; readonly pressureVolumeIds: ReadonlyArray<string>; readonly gasVolume_m3: number; readonly gasInventory_kg: number; readonly startPressureRef: string; readonly startTemperatureRef?: string; readonly startTemperature_K?: number }
interface SegmentRow { readonly segmentId: string; readonly blowdownSections?: ReadonlyArray<SectionRow> }
interface HoleRow { readonly valveTag: string; readonly orificeArea_m2: number; readonly dischargeCoefficient_fraction: number }
const segments = (): ReadonlyArray<SegmentRow> => [...op01SEsdSegments.get('segments'), ...op01SEsdSegmentsS5.get('segments')] as unknown as ReadonlyArray<SegmentRow>
/** The hole of a blowdown valve. Back pressure: the highest at any device in the page's own case of the section's area
 * (RC-06's segments), else in its case with every blowdown valve open; held at every flow, as at the flare valves. */
// spec: systems/relief-and-flare/relief-and-blowdown.md#selected-values
// spec: systems/relief-and-flare/flare-system.md#selected-values
export const holeOf = (valveTag: string): Hole => {
  const row = one([...op01SReliefBlowdown.get('blowdownOrifices'), ...op01SReliefS5.get('inletBlowdown')] as unknown as ReadonlyArray<HoleRow>, o => o.valveTag === valveTag, `the hole of ${valveTag}`)
  const own = segments().find(s => s.blowdownSections?.some(b => b.blowdownValveTag === valveTag))!, rc06 = (op01SEsdSegments.get('rc06Segments') as ReadonlyArray<string>).includes(own.segmentId)
  return { effectiveArea_m2: row.orificeArea_m2 * row.dischargeCoefficient_fraction, back_Pa: op01SFlare.get(rc06 ? 'headerBackPressureAtRc06_Pa' : 'headerBackPressureAtEsdNodeFailure_Pa') }
}

/** Gas that ESD traps outside the separators, with a blowdown valve of its own. No `wall`: the gas keeps its temperature. */
export interface TrappedGas { readonly sectionId: string; readonly valveTag: string; readonly volume_m3: number; readonly gas: StartGas; readonly hole: Hole; readonly wall?: GasWall | undefined }
const separators = new Set(['seg-hp', 'seg-mp', 'seg-lp'])
/** Every section with a blowdown valve but the separators' and the slug catcher's, which stands in the field's solver. A
 * stopped machine's section starts at the page's settle-out state, the others at their stack's operating pressure. */
// spec: safety/esd-and-blowdown.md#segments-of-the-s1-train
export const trappedSections = (table: PropertyTableS2): ReadonlyArray<TrappedGas> => segments().flatMap(s => s.blowdownSections ?? []).filter(s => !separators.has(s.sectionId) && s.sectionId !== 'seg-inlet').map(row => {
  const loop = op01SCompression.get('settleOutSections').find(l => l.sectionId === row.sectionId)
  const scrubber = loop === undefined ? undefined : one(op01SScrubbersCoolers.get('scrubbers'), v => loop.volumes.some(at => at.volumeId === v.tag), `the scrubber of ${row.sectionId}`)
  // The export line's gas is the last scrubber's: the table has no family of its own for it.
  const family = row.pressureVolumeIds.map(id => `OP01.S.${id}`).find(id => table.volumeFamilies.some(f => f.volumeId === id)) ?? 'OP01.S.27VG001'
  const gas = startGasOf(table, family, referenceValue(row.startPressureRef), row.startTemperature_K ?? referenceValue(row.startTemperatureRef!), row.gasInventory_kg / row.gasVolume_m3)
  return { sectionId: row.sectionId, valveTag: row.blowdownValveTag, volume_m3: row.gasVolume_m3, gas, hole: holeOf(row.blowdownValveTag), ...(scrubber === undefined ? {} : { wall: gasWallOf(scrubber.tag, { internalDiameter_m: scrubber.internalDiameter_m, tangentLength_m: scrubber.height_m }, scrubber.levelNormal_m, true) }) }
})

/** A saved value, or `otherwise` where the version that saved it didn't calculate it. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const savedOr = (saved: ReadonlyArray<SavedValue>, tag: string, otherwise: number): number => {
  const found = saved.find(v => v.variableId === tag)
  return found === undefined || found.value === notCalculated ? otherwise : savedNumber(saved, tag)
}
/** The connection of a section's blowdown valve to the flare. */
// spec: safety/esd-and-blowdown.md#blowdown-valves
export const toFlare = (from: string, sectionId: string): StreamConnection => ({ id: `${sectionId}-blowdown`, from, to: 'flare', sets: 'from' })

// spec: safety/esd-and-blowdown.md#blowdown-valves
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const trappedGas = ({ sectionId, valveTag, volume_m3, gas, hole, wall }: TrappedGas): SilviaPart => {
  const connection = toFlare(sectionId, sectionId), [mass, pressure, flow, temperature, wallTemperature] = [`gasMass.${sectionId}`, `pressure.${sectionId}`, `flow.${valveTag}`, `temperature.${sectionId}`, `wallTemperature.${sectionId}`]
  const { temperature_K: start_K } = gas, R = gasConstant(gas), start = (gas_kg: number, gas_K = start_K, wall_K = start_K) => Float64Array.from(wall === undefined ? [gas_kg] : [gas_kg, gas_K, wall_K])
  let y = start(gas.density_kg_per_m3 * volume_m3), passed = 0
  const gas_K = (at: Float64Array) => (wall === undefined ? start_K : at[1]!), pressure_Pa = (at: Float64Array) => at[0]! / volume_m3 * R * gas_K(at)
  const tags = { reads: [`travel.${valveTag}`], gives: [mass, pressure, flow, ...(wall === undefined ? [] : [temperature, wallTemperature])], notCalculated: wall === undefined ? [temperature, wallTemperature] : [] }
  const value = (at: Float64Array, tag: string): number => (tag === mass ? at[0]! : tag === pressure ? pressure_Pa(at) : tag === flow ? passed : tag === temperature ? at[1]! : at[2]!)
  return {
    partId: sectionId, connections: [connection], tags, massTags: [mass], size: y.length, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: (at): Record<string, Nozzle> => ({ [connection.id]: { pressure_Pa: pressure_Pa(at), temperature_K: gas_K(at), draw: { gas: 1, oil: 0, water: 0 }, density_kg_per_m3: at[0]! / volume_m3, moleFraction_mol_per_mol: notCalculated } }),
    streams: (ends, read) => {
      const from = ends[`${connection.id}.from`]!
      return { [connection.id]: { flow_kg_per_s: { gas: read(`travel.${valveTag}`) * holeFlow(hole, from.pressure_Pa, from.density_kg_per_m3, gas.gamma), oil: 0, water: 0 }, temperature_K: from.temperature_K, moleFraction_mol_per_mol: notCalculated } }
    },
    derivative: (streams, dy, at) => {
      passed = streams[connection.id]!.flow_kg_per_s.gas
      dy[0] = -passed
      if (wall !== undefined) dy.set(temperatureRates(gas, wall, { gas_kg: at[0]!, density_kg_per_m3: at[0]! / volume_m3, gas_K: at[1]!, wall_K: at[2]! }, { in_kg_per_s: 0, in_K: start_K, out_kg_per_s: passed, room_m3_per_s: 0 }), 1)
    },
    value, save: () => savedValues(tags, tag => value(y, tag)),
    load: saved => { y = start(savedNumber(saved, mass), savedOr(saved, temperature, start_K), savedOr(saved, wallTemperature, start_K)); passed = savedOr(saved, flow, 0) },
  }
}
