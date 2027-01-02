// The booster pumps and the coalescer 20VA004 in one part: the vessel is always full of liquid, so what the pumps send in is
// what leaves it, and the two can't be told apart. A pump is a flow with a stop: it gives what the valves behind it take,
// at most its rated flow. The state is the mass of oil and of water, in a volume that never changes; so the interface
// moves and the pressure isn't calculated.
import { compartmentLevel, compartmentVolume, type ShellGeometry } from '../../equipment/vessel.ts'
import { inherentCharacteristic } from '../../equipment/choke.ts'
import { lineOpen, outletFlow, type ControlValve, type Outlet } from './flow-laws.ts'
import { notCalculated, savedNumber, savedValues, type Nozzle, type SilviaPart, type StreamConnection } from './part.ts'
import type { Split, VesselState } from './reference.ts'
import { givenStream } from './boundaries.ts'

const ending_fraction = 0.01 // xbuild:literal numerical, as in simple-vessel.ts
/** A valve behind the pumps: it passes `flow_m3_per_s` at `opening_fraction`, and in proportion to its characteristic else. */
export interface PumpedValve { readonly valve: ControlValve; readonly inLine: string; readonly flow_m3_per_s: number; readonly opening_fraction: number }
export interface CoalescerSpec {
  readonly partId: string
  readonly shell: ShellGeometry
  readonly state: VesselState
  readonly split: Split
  readonly liquid: StreamConnection; readonly recycle: StreamConnection; readonly oil: StreamConnection; readonly water: StreamConnection
  readonly pumps: ReadonlyArray<string>; /** The first runs at the start, at `startFlow_m3_per_s`. */ readonly startFlow_m3_per_s: number; readonly ratedFlow_m3_per_s: number; readonly suctionValve: string
  readonly oilValve: PumpedValve; readonly recycleValve: PumpedValve; readonly waterOutlet: Outlet
}
const passed = ({ valve, inLine, flow_m3_per_s, opening_fraction }: PumpedValve, read: (tag: string) => number): number =>
  flow_m3_per_s * inherentCharacteristic(valve.characteristic, read(`travel.${valve.tag}`)) / inherentCharacteristic(valve.characteristic, opening_fraction) * lineOpen([inLine], read)

// spec: systems/separation/train-overview.md#topology-and-interfaces
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const coalescer = (spec: CoalescerSpec): SilviaPart => {
  const { partId, shell, state: { pressure_Pa, temperature_K, density_kg_per_m3: density, levels }, split, pumps } = spec
  const all_m3 = compartmentVolume(shell, 'shell', shell.internalDiameter_m).volume_m3, start_m3 = compartmentVolume(shell, 'shell', levels.interfaceLevel_m!).volume_m3
  let y = Float64Array.of((all_m3 - start_m3) * density.oil, start_m3 * density.water), pumped_m3_per_s = pumps.map((_, k) => (k === 0 ? spec.startFlow_m3_per_s : 0))
  const flows = pumps.map(tag => `volumeFlow.${tag}`), [oilMass, waterMass, interfaceLevel] = [`oilMass.${partId}`, `waterMass.${partId}`, `interfaceLevel.${partId}`]
  const tags = {
    reads: [...pumps.map(tag => `status.${tag}`), ...[spec.suctionValve, ...[spec.oilValve, spec.recycleValve].flatMap(v => [v.valve.tag, v.inLine]), ...spec.waterOutlet.valves.map(v => v.tag), ...spec.waterOutlet.inLine].map(tag => `travel.${tag}`)],
    gives: [oilMass, waterMass, interfaceLevel, ...flows], notCalculated: [`pressure.${partId}`, `temperature.${partId}`],
  }
  const nozzleOf = (draw: Nozzle['draw'], density_kg_per_m3: number): Nozzle => ({ pressure_Pa, temperature_K, draw, density_kg_per_m3, moleFraction_mol_per_mol: notCalculated })
  const value = (at: Float64Array, tag: string): number => (tag === oilMass ? at[0]! : tag === waterMass ? at[1]! : tag === interfaceLevel ? compartmentLevel(shell, 'shell', at[1]! / density.water) : pumped_m3_per_s[flows.indexOf(tag)]!)
  return {
    partId, connections: [spec.liquid, spec.recycle, spec.oil, spec.water], tags, massTags: [oilMass, waterMass], size: y.length, state: () => y, setState: next => { y = Float64Array.from(next) },
    // Under the oil that fills it the water outlet takes oil once the water is gone; the oil outlet at the top takes oil.
    nozzles: at => {
      const w = Math.min(Math.max(at[1]!, 0) / density.water / (ending_fraction * all_m3), 1), mixed = w * density.water + (1 - w) * density.oil, oil = nozzleOf({ gas: 0, oil: 1, water: 0 }, density.oil)
      return { [spec.liquid.id]: oil, [spec.recycle.id]: oil, [spec.oil.id]: oil, [spec.water.id]: nozzleOf({ gas: 0, water: w * density.water / mixed, oil: (1 - w) * density.oil / mixed }, mixed) }
    },
    streams: (ends, read) => {
      const suction = ends[`${spec.liquid.id}.from`]!, water = ends[`${spec.water.id}.from`]!, running = pumps.filter(tag => read(`status.${tag}`) === 1)
      const liquid = suction.draw.oil + suction.draw.water, [xo, xw] = liquid === 0 ? [1, 0] : [suction.draw.oil / liquid, suction.draw.water / liquid]
      const m3_per_kg = xo / density.oil + xw / density.water, inside = (xo * (split.oil + split.gas)) / density.oil + (xo * split.water + xw) / density.water // m3 a kilogram takes, before and after the split
      const wants = [passed(spec.oilValve, read), passed(spec.recycleValve, read), outletFlow(spec.waterOutlet, water, ends[`${spec.water.id}.to`]!.pressure_Pa, Number.NaN, read) / water.density_kg_per_m3] as const
      // Only liquid goes into the pumps: they give less as the layer above them ends, and nothing once it has.
      const wanted = wants.reduce((a, b) => a + b, 0), share = wanted === 0 ? 0 : lineOpen([spec.suctionValve], read) * Math.min(liquid * suction.density_kg_per_m3 * m3_per_kg, 1) * Math.min(running.length * spec.ratedFlow_m3_per_s / wanted, 1)
      const [oil_m3, recycle_m3, water_m3] = wants.map(v => v * share) as [number, number, number], into = (oil_m3 + water_m3) / inside, back = recycle_m3 / m3_per_kg
      pumped_m3_per_s = pumps.map(tag => (running.includes(tag) ? (into + back) * m3_per_kg / running.length : 0))
      const of = (kg_per_s: number) => givenStream({ gas: 0, oil: xo * kg_per_s, water: xw * kg_per_s }, temperature_K), out = water_m3 * water.density_kg_per_m3
      return { [spec.liquid.id]: of(into + back), [spec.recycle.id]: of(back), [spec.oil.id]: givenStream({ gas: 0, oil: oil_m3 * density.oil, water: 0 }, temperature_K), [spec.water.id]: givenStream({ gas: 0, oil: water.draw.oil * out, water: water.draw.water * out }, temperature_K) }
    },
    derivative: (streams, dy) => {
      const [into, back, oil, water] = [spec.liquid, spec.recycle, spec.oil, spec.water].map(c => streams[c.id]!.flow_kg_per_s) as [Nozzle['draw'], Nozzle['draw'], Nozzle['draw'], Nozzle['draw']], fresh = into.oil - back.oil
      dy[0] = fresh * (split.oil + split.gas) - oil.oil - water.oil
      dy[1] = into.water - back.water + fresh * split.water - oil.water - water.water
    },
    value, save: () => savedValues(tags, tag => value(y, tag)),
    load: saved => { y = Float64Array.of(savedNumber(saved, oilMass), savedNumber(saved, waterMass)); pumped_m3_per_s = flows.map(tag => savedNumber(saved, tag)) },
  }
}
