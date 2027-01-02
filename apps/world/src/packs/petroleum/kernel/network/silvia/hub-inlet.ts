// The slug catcher 20VA005 as Silvia's one volume inside the field's solver, beside the separation as joined parts: the
// detailed vessel and the valves of subsystem-f2-silvia.ts, with two differences. Its condensate goes to the parts, not
// to a volume in the solver: the mass that has left through 20LV5001 is a state of the solver, so that each scan hands
// over exactly what left. And when the condensate runs empty, gas follows it through 20LV5001.
import { op01SHubInlet } from '../../../blocks/op01-s-hub-inlet.ts'
import { one } from '../../../blocks/reader.ts'
import { chokeTravelDerivative, iecGasFlow, inherentCharacteristic, travelAtScan } from '../../equipment/choke.ts'
import { heaterAt, heaterOf, heaterOutlet } from '../../equipment/heater.ts'
import { seriesShare, type FailAction } from '../../equipment/on-off-valve.ts'
import { slugCatcherGeometry, slugCatcherLevels } from '../../equipment/slug-catcher.ts'
import { directionOnlyLabel, directionOnlySetting, directionOnlyUpdate, gasLinkFlow, heldDropLiquid, heldDropLiquidFlow, type DirectionOnlyState, type GasLink } from '../../equipment/valve.ts'
import { compartmentVolume } from '../../equipment/vessel.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../../inventory/f2-types.ts'
import { drawLayer, drawPhase, f2InventoryStart, f2InventoryView } from '../../inventory/inventory-f2.ts'
import { inVolume } from '../../properties/validity.ts'
import { unsupported } from '../../unsupported.ts'
import { heldStateAt } from '../subsystem-f2-silvia-held.ts'
import type { PlatformElements } from '../subsystem-f2-safety.ts'
import { components, faceOf, fieldStream, gasGamma, massOf, negate, openingRoot, travelStops, travelValve, type F2Context, type F2Steady } from '../subsystem-f2.ts'
import { equipmentAt } from './reference.ts'

type Row = Readonly<Record<string, unknown>>
/** 20PV5001, 20LV5001 and 20LV5002, each with the loop that sets it. */
export const hubValves = ['OP01.S.20PV5001', 'OP01.S.20LV5001', 'OP01.S.20LV5002'] as const
const [pv, lv1, lv2] = hubValves
const slug = 'OP01.S.20VA005'
const streams = { [pv]: '20VA005-gas', [lv1]: '20VA005-condensate', [lv2]: '20VA005-aqueous' } as const
/** The duty opening of a linear valve sized at 1.25 times its duty (as in subsystem-f2-silvia.ts, `referenceOpening`). */
const referenceOpening = 1 / 1.25 // xbuild:literal derived h_ref = 1/1.25 (owner D2-26, CR-44 item 6)
const row = (tag: string): Row => one(op01SHubInlet.get('valves') as ReadonlyArray<Row>, r => r.tag === tag, `valve row ${tag}`)
// spec: model/valves-and-actuators.md#fail-position
export const hubValveFailAction = (tag: string): FailAction => row(tag).failAction as FailAction

export interface HubInletContext { readonly field: F2Context; readonly fieldLifePoint: string; readonly inletPortId: string; readonly elements: PlatformElements; readonly driven: (tag: string) => number; readonly separator_Pa: () => number }
type Outflows = { readonly gas: InventoryFlow; readonly condensate: InventoryFlow; readonly blowBy: InventoryFlow; readonly water: InventoryFlow }

// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const createHubInlet = ({ field: { table, pointId, flash, scales }, fieldLifePoint, inletPortId, elements, driven, separator_Pa }: HubInletContext) => {
  const nc = components().length, shell = slugCatcherGeometry(slug), face = faceOf(table, slug), heater = heaterOf('OP01.S.20HA5001', pointId)
  const layout = f2StateLayout([{ volumeId: slug, kind: 'vessel', nc, volume_m3: compartmentVolume(shell, 'shell', shell.internalDiameter_m).volume_m3 }], [], hubValves.map(valveTag => ({ valveTag, positioner: false })))
  const inventory = layout.inventories[0]!, travels = hubValves.map(tag => travelValve(tag, row(tag))), travelAt = layout.valves.map(v => v.offset), liquidOut = layout.size, gasOut = layout.size + 1, size = layout.size + 2 // xbuild:literal the two masses handed over
  const [xvOil, xvWater, xvGas, xvGasFar] = ['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5007', 'OP01.S.20XV5009'] as const
  const export_Pa = heldStateAt('27VG001', pointId, fieldLifePoint).pressure_Pa
  const link: GasLink = { linkId: '20PV5001-link', elements: [pv, 'OP01.S.20NRV5001'], downstream: 'f0-held', check: { valveTag: 'OP01.S.20NRV5001', label: directionOnlyLabel, setting: directionOnlySetting } }
  const s2 = fieldStream(streams[lv2], pointId), water_m3_per_s = s2.massFlow_kg_per_s / face.propertyAt('aqueous', 'density_kg_per_m3', s2.pressure_Pa, s2.temperature_K)
  let y: Float64Array = new Float64Array(size), view: F2InventoryView | undefined, guess = { pressure_Pa: NaN, temperature_K: NaN }, check: DirectionOnlyState = { open: true, switches: 0, reverseBlocked: false }
  let steady = false, last: Outflows | undefined, shut: ReadonlyArray<boolean> = [], handed = { liquid_kg: 0, gas_kg: 0 }
  const evaluate = (yy: Float64Array) => {
    y = yy
    view = f2InventoryView(inventory, yy, face, guess, flash, liquids => { const l = slugCatcherLevels(shell, liquids); return { level: l.level_m, interfaceLevel: l.interfaceLevel_m } })
    guess = { pressure_Pa: view.state.pressure_Pa, temperature_K: view.state.temperature_K }
  }
  const travel = (tag: string) => { const k = hubValves.indexOf(tag as typeof pv); return shut[k] === true ? 0 : y[travelAt[k]!]! }
  const open = (tag: string) => inherentCharacteristic(String(row(tag).characteristic), travel(tag)), area = (tag: string) => Number(row(tag).flowCoefficientMax_m2) * open(tag)
  const none = (): InventoryFlow => ({ component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
  const outflows = (): Outflows => {
    const v = view!, p = v.state.pressure_Pa, gasPhase = v.state.phases.find(x => x.phase === 'gas')
    const gas = elements.closed(xvGas) || elements.closed(xvGasFar) ? none() : inVolume(slug, () => drawPhase(v.state, 'gas', gasPhase === undefined ? 0 : gasLinkFlow(link, travel(pv), { state: v.state, face }, export_Pa, check) / gasPhase.molarMass_kg_per_mol))
    const drop = Math.max(p - separator_Pa(), 0), oilShare = seriesShare(area(lv1), elements.coefficient_m2(xvOil)), closed = elements.closed(xvOil) || drop === 0
    const condensate = closed ? none() : drawLayer(v, 'oil', travel(lv1), density => heldDropLiquidFlow(heldDropLiquid(lv1, drop), travel(lv1), density) * oilShare)
    // What the liquid doesn't fill of the open valve, gas does.
    const empty = closed || gasPhase === undefined ? 0 : 1 - (condensate.drawnShare ?? 1), C = area(lv1) * oilShare
    const blowBy = empty === 0 || C === 0 ? none() : inVolume(slug, () => drawPhase(v.state, 'gas', empty * iecGasFlow(C, Number(row(lv1).pressureDropRatioFactor_fraction), face.gasGammaAt(p, v.state.temperature_K).gamma, p, gasPhase!.massDensity_kg_per_m3, drop / p) / gasPhase!.molarMass_kg_per_mol))
    const water = elements.closed(xvWater) ? none() : drawLayer(v, 'aqueous', travel(lv2), () => water_m3_per_s * open(lv2) / referenceOpening * seriesShare(area(lv2), elements.coefficient_m2(xvWater)))
    return { gas, condensate, blowBy, water }
  }
  /** Every substance's mass in a flow out, kg/s: the parts count all of it. */
  const kg = (flow: InventoryFlow) => massOf(negate(flow))
  return {
    volumeId: slug, size, inventories: layout.inventories, heaterTag: heater.heaterTag, travel, evaluate,
    state: () => y, setState: (yy: Float64Array) => { y = Float64Array.from(yy); shut = travelAt.map(o => yy[o] === 0) },
    view: () => view,
    read: (kind: string): number | undefined => (kind === 'pressure' ? view!.state.pressure_Pa : kind === 'level' ? view!.levels_m!.level : kind === 'interfaceLevel' ? view!.levels_m!.interfaceLevel : undefined),
    derivative: (yy: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => {
      if (yy !== y) evaluate(yy)
      const o = last = outflows()
      f2InventoryDerivative(inventory, [inflows.get(inletPortId) ?? unsupported('no case', `the inflow at ${inletPortId}`), o.gas, o.condensate, o.blowBy, o.water], dy)
      travels.forEach((t, k) => { dy[travelAt[k]!] = chokeTravelDerivative(t, driven(hubValves[k]!), yy[travelAt[k]!]!) })
      // In the steady solve the two counts are held at zero: they have no steady state.
      dy[liquidOut] = steady ? -yy[liquidOut]! : kg(o.condensate); dy[gasOut] = steady ? -yy[gasOut]! : kg(o.blowBy)
    },
    /** What has left through 20LV5001 since the last call, kg. */
    handOver: () => { const now = { liquid_kg: y[liquidOut]!, gas_kg: y[gasOut]! }, out = { liquid_kg: now.liquid_kg - handed.liquid_kg, gas_kg: now.gas_kg - handed.gas_kg }; handed = now; return out },
    outflows: () => last!,
    crossing: (): F2Steady['crossing'] => () => ({ flows: [last!.gas, last!.condensate, last!.blowBy, last!.water], heat_W: 0 }),
    heatedOutlet: (heaterTrip: Parameters<typeof heaterAt>[1], t_s: number) => heaterOutlet(heaterAt(heater, heaterTrip, t_s), negate(last!.condensate), last!.condensate.drawnShare),
    residualColumns: Array.from({ length: nc + 1 }, (_, i) => i),
    start: (point: string, yy: Float64Array) => {
      const s = fieldStream(streams[pv], point), level = (key: string) => equipmentAt('20VA005', key, { fieldLifePoint, pointId: point }) ?? unsupported('a deepen- unit (E-14: a layer absent at the start)', `the ${key} of ${slug} at ${point}`)
      const below = (h: number) => compartmentVolume(shell, 'shell', h).volume_m3, water = below(level('interfaceLevel_m'))
      f2InventoryStart(inventory, face, { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: fieldStream('line-arrival', point).moleFraction_mol_per_mol, liquids: { aqueous_m3: water, oil_m3: below(level('liquidLevel_m')) - water } }, yy)
      guess = { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K }
      evaluate(yy)
      return hubValves.map((tag, k) => {
        const flow = (h: number) => { yy[travelAt[k]!] = h; const o = outflows(); return kg(tag === pv ? o.gas : tag === lv1 ? o.condensate : o.water) - fieldStream(streams[tag], point).massFlow_kg_per_s }
        return (yy[travelAt[k]!] = openingRoot(flow, tag))
      })
    },
    started: () => { handed = { liquid_kg: y[liquidOut]!, gas_kg: y[gasOut]! }; last = outflows() },
    setSteady: (on: boolean) => { steady = on },
    rest: (yy: Float64Array, scanPeriod_s: number) => travels.forEach((t, k) => { yy[travelAt[k]!] = travelAtScan(t, driven(hubValves[k]!), yy[travelAt[k]!]!, scanPeriod_s) }),
    endStops: (yy: Float64Array) => travelStops(hubValves, travelAt, yy),
    rowOwner: (r: number) => (r < nc ? `${slug}.N[${r}]` : r === nc ? `${slug}.U` : r >= liquidOut ? `${lv1}.mass` : `${hubValves[travelAt.indexOf(r)]}.h`),
    scale: () => Float64Array.from({ length: size }, (_, i) => (travelAt.includes(i) ? 1 / travels[travelAt.indexOf(i)]!.strokeTime_s : i === nc ? scales.heatCapacity_W_per_K : scales.inflow_mol_per_s)),
    blocks: [[0, travelAt[0]!, 0, size], [liquidOut, size, 0, size], ...travelAt.map(o => [o, o + 1, o, o + 1] as const)] as F2Steady['blocks'],
    ends: { [inletPortId]: [[0, travelAt[0]!]] } as F2Steady['ends'],
    phaseState: (): ReturnType<F2Steady['phaseState']> => (view === undefined ? [] : [{ volumeId: slug, phases: view.state.phases.map(p => p.phase), gasVolumeFraction: view.state.gasVolumeFraction, dry: !view.state.held.phases.some(p => p.phase === 'aqueous'), lineCell: false, temperature_K: view.state.temperature_K }]),
    accepted: () => { check = directionOnlyUpdate(link.check!, check, view!.state.pressure_Pa, export_Pa); last = outflows() },
    gammaStates: () => [gasGamma('20PV5001 inlet', face, view!.state)],
    keep: () => { const saved = { y: Float64Array.from(y), view, guess, check, steady, last, shut, handed }; return () => { ({ view, guess, check, steady, last, shut, handed } = saved); y = Float64Array.from(saved.y) } },
    saveState: () => ({ guess, check, handed }),
    loadState: (s: { readonly guess: typeof guess; readonly check: typeof check; readonly handed: typeof handed }) => { ({ guess, check, handed } = s); evaluate(y); guess = s.guess },
  }
}
export type HubInlet = ReturnType<typeof createHubInlet>
