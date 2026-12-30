// Silvia's separation as parts to join, and the one place where a part is chosen (`SeparationChoice`). The three
// separators, the coalescer with its pumps, and the edges: wells, hub inlet, compressors, flare, produced water, oil.
import { op01SCoalescerStabilisation } from '../../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SFlare } from '../../../blocks/op01-s-flare.ts'
import { op01SLpSeparator } from '../../../blocks/op01-s-lp-separator.ts'
import { vesselGeometry, type ShellGeometry } from '../../equipment/vessel.ts'
import type { PropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { gasWallOf, holeOf, startGasOf, toFlare as blowdownTo, trappedGas, trappedSections, type Blowdown } from './blowdown.ts'
import { compression, edgePart, source } from './boundaries.ts'
import { coalescer, type PumpedValve } from './coalescer.ts'
import { detailedMp } from './detailed-mp.ts'
import { controlValveOf, outletFlow, outletOf, reliefFlow, reliefValvesOf, standardAtmosphere_Pa, type ControlValve, type Outlet } from './flow-laws.ts'
import type { PhaseValues, SilviaPart, StreamConnection } from './part.ts'
import { equipmentAt, streamAt, type SeparationReference } from './reference.ts'
import { simpleVessel, totalOf, type VesselNozzle, type VesselSpec } from './simple-vessel.ts'

/** Which version of a part stands in the separation. The slug catcher has one version, the detailed one. `blowdown`: the
 * sections empty through their holes (blowdown.ts); absent, an open blowdown valve passes nothing. */
export interface SeparationChoice { readonly mpSeparator: 'simple' | 'detailed'; readonly blowdown?: 'simple' | undefined }
/** A section with a blowdown valve and the volume its pressure is read in. `trapped`: gas that ESD shuts in outside the
 * separators; what stands there before its valve opens isn't calculated. */
export interface BlowdownSection { readonly valveTag: string; readonly volumeId: string; readonly trapped: boolean }
const relief = { '20VA001': reliefValvesOf('20VA001'), '20VA002': reliefValvesOf('20VA002'), '20VA003': reliefValvesOf('20VA003') } as const
/** The relief valves of the separators: two on `20VA002` and on `20VA003`, the second at a higher setting. */
// spec: systems/relief-and-flare/relief-and-blowdown.md#selected-values
export const reliefValves = (['20VA001', '20VA002', '20VA003'] as const).flatMap(vessel => relief[vessel].map(valve => ({ vessel, ...valve })))
export const machines = ['23KA001', '23KA002', '23KA003', '27KA001'] as const
export const pumps = ['20PA001A', '20PA001B'] as const

/** The largest back pressure at a flare control valve's outlet over the page's cases, held at every flow. */
const flareBackPressure_Pa = (valve: string): number => {
  const rows = op01SFlare.get('separatorFlareValveBackPressures').filter(r => r.valveRef.endsWith(`[tag=${valve}]`)).map(r => r.backPressure_Pa)
  if (rows.length === 0) throw new Error(`unsupported: op01-s-flare#separatorFlareValveBackPressures has no row for ${valve}`)
  return Math.max(...rows)
}
const joins = (id: string, from: string, to: string, sets: 'from' | 'to' = 'from'): StreamConnection => ({ id, from, to, sets })

/** The parts at the reference. `wells` and `hub`: the flows that come in from outside, kg/s, as they stand when asked.
 * `demand_fraction`: the reference's demand to the machines. `openings`: each level and flow control valve's where the steady
 * flow passes it, by its linear characteristic; two valves side by side open one after the other. */
// spec: systems/separation/train-overview.md#topology-and-interfaces
export const separationParts = (reference: SeparationReference, choice: SeparationChoice, table: PropertyTableS2, given: { readonly wells: () => PhaseValues; readonly hub: () => PhaseValues; readonly demand_fraction: number }): { readonly parts: ReadonlyArray<SilviaPart>; readonly openings: ReadonlyMap<string, number>; readonly sections: ReadonlyArray<BlowdownSection> } => {
  const openings = new Map<string, number>()
  if (choice.blowdown !== undefined && choice.mpSeparator !== 'simple') throw new Error('unsupported: a blowdown of the detailed 20VA002; the simple one has it')
  const trapped = choice.blowdown === undefined ? [] : trappedSections(table), sections: BlowdownSection[] = trapped.map(s => ({ valveTag: s.valveTag, volumeId: s.sectionId, trapped: true }))
  /** What empties a separator's own gas through its blowdown valve. */
  const emptied = (sectionId: string, partId: '20VA001' | '20VA002' | '20VA003', volumeId: string, valveTag: string, shell: ShellGeometry): Blowdown | undefined => {
    if (choice.blowdown === undefined) return undefined
    const { pressure_Pa, temperature_K, density_kg_per_m3, levels } = reference.vessels[partId]
    sections.push({ valveTag, volumeId, trapped: false })
    return { valveTag, connection: blowdownTo(partId, sectionId), hole: holeOf(valveTag), gas: startGasOf(table, `OP01.S.${partId}`, pressure_Pa, temperature_K, density_kg_per_m3.gas), wall: gasWallOf(partId, shell, levels.liquidLevel_m!, false) }
  }
  const { vessels, streams, splits, point } = reference, kg = (id: string) => totalOf(streams[id]!)
  const [hp, mp, lp, dry] = [vessels['20VA001'], vessels['20VA002'], vessels['20VA003'], vessels['20VA004']]
  const opened = (outlet: Outlet, kg_per_s: number, drop_Pa: number, density: number) => {
    let left = kg_per_s / (outlet.calibration * Math.sqrt(drop_Pa * density))
    for (const v of outlet.valves) { linear(v); const h = Math.min(left / v.flowCoefficientMax_m2, 1); openings.set(v.tag, h); left -= h * v.flowCoefficientMax_m2 }
  }
  /** A liquid outlet with its valves inside the giving vessel. */
  const liquid = (connection: StreamConnection, at: 'oil' | 'water', streamId: string, from: typeof hp, to_Pa: number, valves: ReadonlyArray<string>, inLine: ReadonlyArray<string>): VesselNozzle => {
    const outlet = outletOf(valves, inLine, { streamId, point, drop_Pa: from.pressure_Pa - to_Pa, density_kg_per_m3: from.density_kg_per_m3[at] })
    opened(outlet, kg(connection.id), from.pressure_Pa - to_Pa, from.density_kg_per_m3[at])
    return { connection, at, flow: (own, there, read) => outletFlow(outlet, own, there.pressure_Pa, from.gasGamma, read), reads: [...valves, ...inLine].map(tag => `travel.${tag}`) }
  }
  /** The two ways to the flare: the pressure controller's valve, against the page's back pressure, and the relief valves. */
  const toFlare = (vessel: keyof typeof relief, short: string, from: typeof hp, valve: string): VesselNozzle[] => {
    const outlet = outletOf([valve], []), psvs = relief[vessel], back_Pa = flareBackPressure_Pa(valve)
    return [
      { connection: joins(`${short}-flare`, vessel, 'flare'), at: 'gas', flow: (own, _, read) => outletFlow(outlet, own, back_Pa, from.gasGamma, read), reads: [`travel.${valve}`] },
      { connection: joins(`${short}-relief`, vessel, 'flare'), at: 'gas', flow: (own, _, read) => psvs.reduce((sum, psv) => sum + (read(`travel.${psv.tag}`) === 0 ? 0 : reliefFlow(psv, own, from.gasGamma)), 0), reads: psvs.map(psv => `travel.${psv.tag}`) },
    ]
  }
  const c = {
    wells: joins('wells', 'wells', '20VA001'), hub: joins('hub-condensate', 'hub-inlet', '20VA002'),
    hpGas: joins('hp-gas', '20VA001', 'compression', 'to'), mpGas: joins('mp-gas', '20VA002', 'compression', 'to'), lpGas: joins('lp-gas', '20VA003', 'compression', 'to'),
    hpOil: joins('hp-oil', '20VA001', '20VA002'), mpOil: joins('mp-oil', '20VA002', '20VA003'), lpLiquid: joins('lp-liquid', '20VA003', '20VA004', 'to'), recycle: joins('recycle', '20VA004', '20VA003'),
    hpWater: joins('hp-water', '20VA001', 'produced-water'), mpWater: joins('mp-water', '20VA002', 'produced-water'), dryWater: joins('coalescer-water', '20VA004', 'produced-water'), oil: joins('stabilised-oil', '20VA004', 'oil-export'),
    mpReturn: joins('mp-return', 'compression', '20VA002'), lpReturn2: joins('lp-return-2', 'compression', '20VA003'), lpReturn3: joins('lp-return-3', 'compression', '20VA003'),
  }
  const inlet = (connection: StreamConnection, split?: PhaseValues): VesselNozzle => ({ connection, at: 'inlet', split })
  const gas = (connection: StreamConnection): VesselNozzle => ({ connection, at: 'gas' })
  const highPressure: VesselSpec = { partId: '20VA001', volumeId: '20VA001', shell: vesselGeometry('20VA001'), state: hp, blowdown: emptied('seg-hp', '20VA001', '20VA001', '20XV1005', vesselGeometry('20VA001')), nozzles: [inlet(c.wells), gas(c.hpGas), ...toFlare('20VA001', 'hp', hp, '20PV1001'),
    liquid(c.hpOil, 'oil', '20VA001-oil', hp, mp.pressure_Pa, ['20LV1001'], ['20XV1001']), liquid(c.hpWater, 'water', '20VA001-water', hp, standardAtmosphere_Pa, ['20LV1002A', '20LV1002B'], ['20XV1002'])] }
  const mediumPressure: VesselSpec = { partId: '20VA002', volumeId: 'OP01.S.20VA002', shell: vesselGeometry('OP01.S.20VA002'), state: mp, blowdown: emptied('seg-mp', '20VA002', 'OP01.S.20VA002', '20XV2005', vesselGeometry('OP01.S.20VA002')), nozzles: [inlet(c.hpOil, splits['20VA002']), inlet(c.hub, splits['20VA002']), inlet(c.mpReturn, splits['20VA002']), gas(c.mpGas), ...toFlare('20VA002', 'mp', mp, '20PV2001'),
    liquid(c.mpOil, 'oil', '20VA002-oil', mp, lp.pressure_Pa, ['20LV2001'], ['20XV2001']), liquid(c.mpWater, 'water', '20VA002-water', mp, standardAtmosphere_Pa, ['20LV2002'], ['20XV2002'])] }
  const lowPressure: VesselSpec = { partId: '20VA003', volumeId: '20VA003', shell: shellOf(op01SLpSeparator.get('vesselTag'), op01SLpSeparator), state: lp, blowdown: emptied('seg-lp', '20VA003', '20VA003', '20XV3005', shellOf(op01SLpSeparator.get('vesselTag'), op01SLpSeparator)), nozzles: [inlet(c.mpOil, splits['20VA003']), inlet(c.lpReturn2, splits['20VA003']), inlet(c.lpReturn3, splits['20VA003']), inlet(c.recycle), gas(c.lpGas), ...toFlare('20VA003', 'lp', lp, '20PV3001'), { connection: c.lpLiquid, at: 'oil' }] }
  const pumped = (tag: string, inLine: string, streamId: string): PumpedValve => {
    const at = [point.fieldLifePoint, 'plateau', 'early', 'late'].find(p => (equipmentAt(tag, 'valveOpening_fraction', { fieldLifePoint: p }) ?? 0) > 0)!, own = { fieldLifePoint: at }
    linear(controlValveOf(tag)); openings.set(tag, equipmentAt(tag, 'valveOpening_fraction', own)! * kg(streamId === '20VA004-oil' ? 'stabilised-oil' : 'recycle') / streamAt(streamId, own)!.massFlow_kg_per_s)
    return { valve: controlValveOf(tag), inLine, opening_fraction: equipmentAt(tag, 'valveOpening_fraction', own)!, flow_m3_per_s: streamAt(streamId, own)!.massFlow_kg_per_s / dry.density_kg_per_m3.oil }
  }
  const block = op01SCoalescerStabilisation
  const draw = (connection: StreamConnection, runs: ReadonlyArray<string>, demandTag: string, inLine: string, from: typeof hp) => ({ connection, machines: runs, demandTag, demand_fraction: given.demand_fraction, inLine, flow_kg_per_s: kg(connection.id), pressure_Pa: from.pressure_Pa })
  const waterOutlet = outletOf(['20LV4001A', '20LV4001B'], ['20XV4001'], { streamId: '20VA004-water', point, drop_Pa: dry.pressure_Pa - standardAtmosphere_Pa, density_kg_per_m3: dry.density_kg_per_m3.water })
  opened(waterOutlet, kg('coalescer-water'), dry.pressure_Pa - standardAtmosphere_Pa, dry.density_kg_per_m3.water)
  return { openings, sections, parts: [
    source(c.wells, given.wells, hp.temperature_K, ['20XV1003']), source(c.hub, given.hub, mp.temperature_K, []),
    simpleVessel(highPressure), choice.mpSeparator === 'simple' ? simpleVessel(mediumPressure) : detailedMp(mediumPressure, reference, table), simpleVessel(lowPressure),
    coalescer({
      partId: '20VA004', shell: shellOf(block.get('coalescerTag'), block), state: dry, split: splits['20VA004'], liquid: c.lpLiquid, recycle: c.recycle, oil: c.oil, water: c.dryWater,
      pumps, startFlow_m3_per_s: reference.pumpFlow_m3_per_s, ratedFlow_m3_per_s: block.get('boosterPumps')[0]!.ratedFlow_m3_per_s, suctionValve: '20XV3001', oilValve: pumped('20LV3001', '20XV4002', '20VA004-oil'), recycleValve: pumped('20FV4001', '20XV4003', '20FV4001-recycle'),
      waterOutlet,
    }),
    // Low-pressure gas goes through the first two machines without a volume between them, so it needs both.
    compression('compression', [draw(c.hpGas, ['27KA001'], '27PIC1001', '20XV1004', hp), draw(c.mpGas, ['23KA003'], '23PIC3001', '20XV2004', mp), draw(c.lpGas, ['23KA001', '23KA002'], '23PIC1001', '20XV3004', lp)], [
      { connection: c.mpReturn, machine: '27KA001', with: ['hp-gas', 'mp-gas', 'lp-gas'], inLine: '20XV2003', flow: streams['mp-return']!, temperature_K: mp.temperature_K },
      { connection: c.lpReturn2, machine: '23KA001', with: ['lp-gas'], inLine: '20XV3003', flow: streams['lp-return-2']!, temperature_K: lp.temperature_K },
      { connection: c.lpReturn3, machine: '23KA002', with: ['lp-gas'], inLine: '20XV3002', flow: streams['lp-return-3']!, temperature_K: lp.temperature_K },
    ]),
    ...trapped.map(trappedGas),
    edgePart({ partId: 'flare', connections: [...['hp', 'mp', 'lp'].flatMap((short, k) => ['flare', 'relief'].map(way => joins(`${short}-${way}`, `20VA00${k + 1}`, 'flare'))), ...[highPressure, mediumPressure, lowPressure].flatMap(v => (v.blowdown === undefined ? [] : [v.blowdown.connection])), ...trapped.map(s => blowdownTo(s.sectionId, s.sectionId))], flowTag: 'flow.flare' }),
    edgePart({ partId: 'produced-water', connections: [c.hpWater, c.mpWater, c.dryWater] }), edgePart({ partId: 'oil-export', connections: [c.oil] }),
  ] }
}
const linear = ({ tag, characteristic }: ControlValve): void => { if (characteristic !== 'linear') throw new Error(`unsupported: the start opening of ${tag}, whose characteristic is ${characteristic}`) }
/** The shell of a vessel without a weir, from its block. */
const shellOf = (vesselTag: string, block: typeof op01SLpSeparator | typeof op01SCoalescerStabilisation): ShellGeometry => {
  const get = (key: string) => (block.get as (key: string) => unknown)(key)
  return { vesselTag, internalDiameter_m: get('internalDiameter_m') as number, tangentLength_m: get('tangentLength_m') as number, headType: get('headType') as string }
}
