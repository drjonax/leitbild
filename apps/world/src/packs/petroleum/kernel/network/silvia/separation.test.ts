// The separation as joined simple parts. Two kinds of test: the parts alone at travels given by the test, a check of the
// model and no case (gas from the high-pressure separator into the next is not one: the pages forbid it), and Silvia
// alone at her own life points with her logic, against the hot reference and the pages' figures.
import { describe, expect, test } from 'bun:test'
import { op01DesignBasis } from '../../../blocks/op01-design-basis.ts'
import { op01SFlare } from '../../../blocks/op01-s-flare.ts'
import { op01SReliefBlowdown } from '../../../blocks/op01-s-relief-blowdown.ts'
import { ceRowOf } from '../../logic/ce.ts'
import { tripPairOf } from '../../logic/trip-pairs.ts'
import { drainValveRefusal, secondOilValveRefusal } from '../../logic/permissives.ts'
import { op01CeS6b } from '../../../blocks/op01-ce-s6b.ts'
import { f2AlarmRecords } from '../../logic/alarm-list.ts'
import { loadPropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { withWarnings } from '../../properties/validity.ts'
import { rc03SurgeOn, silviaAlone } from '../../../tools/separation-run.ts'
import { referenceValue } from '../subsystem-f2-silvia-held.ts'
import { joinParts, type LoadJump } from './part.ts'
import { separationReference } from './reference.ts'
import { reliefValves, separationParts } from './separation.ts'
import { totalOf } from './simple-vessel.ts'

const table = loadPropertyTableS2(), plateau = separationReference({ fieldLifePoint: 'plateau' }, table), rf1 = separationReference({ fieldLifePoint: 'late', pointId: 'rf1' }, table)
const hp = 'pressure.20VA001', mp = 'pressure.OP01.S.20VA002', step_s = 0.1
const setOf = (vessel: string) => referenceValue(`op01-design-basis#pressureStacks[volumeId=${vessel}].psvSetPressure_Pa`)
/** The parts at the reference with travels held at its openings but for `given`; relief valves work, nothing else acts. */
const rig = (given: Readonly<Record<string, number>>, reference = plateau, mpSeparator: 'simple' | 'detailed' = 'simple') => {
  const relieving = new Set<string>()
  const read = (id: string): number => given[id] ?? (id === 'status.20PA001B' ? 0 : id.startsWith('status.') ? 1 : /PSV/.test(id) ? Number(relieving.has(id.slice('travel.'.length))) : /XV/.test(id) ? 1 : /PIC/.test(id) ? 0.5 : built.openings.get(id.slice('travel.'.length)) ?? 0)
  const built = separationParts(reference, { mpSeparator }, table, { wells: () => reference.streams.wells!, hub: () => reference.streams['hub-condensate']!, demand_fraction: 0.5 })
  const joined = joinParts(built.parts, { has: () => true, read }), n = joined.size, start_kg = joined.mass_kg(), warned = new Set<string>()
  const slope = (y: Float64Array) => { const dy = new Float64Array(n); joined.derivative(y, dy); return dy }
  const run = (duration_s: number, each?: (t_s: number) => void) => {
    for (let k = 1; k <= Math.round(duration_s / step_s); k++) {
      for (const w of withWarnings(() => {
        const y = joined.state(), at = (d: Float64Array, h: number) => y.map((v, i) => v + h * d[i]!), k1 = slope(y), k2 = slope(at(k1, step_s / 2)), k3 = slope(at(k2, step_s / 2)), k4 = slope(at(k3, step_s))
        joined.setState(y.map((v, i) => v + step_s / 6 * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!)))
        for (const v of reliefValves) { const p = joined.read(v.vessel === '20VA002' ? mp : `pressure.${v.vessel}`); if (p >= v.set_Pa) relieving.add(v.tag); else if (p <= v.reseatPressure_Pa) relieving.delete(v.tag) }
      }).warnings) warned.add(`${w.reasonId} ${w.volumeId}`)
      each?.(k * step_s)
    }
  }
  const held = () => Object.values(joined.save()).flat().filter(v => /Mass\.(OP01\.S\.)?20VA/.test(v.variableId)).reduce((sum, v) => sum + Number(v.value), 0), held_kg = held()
  return { joined, run, relieving, warned, flow: (id: string) => withWarnings(() => joined.streams()[id]!).value.flow_kg_per_s, massError: () => Math.abs(joined.mass_kg() - start_kg) / held_kg }
}

describe('the parts alone (a check of the model, not a case)', () => {
  /** The high-pressure separator with an empty oil bay at its normal pressure, its level valve wide open. */
  const emptyBay = () => {
    const plant = rig({ 'travel.20XV1003': 0, 'travel.20LV1001': 1, 'travel.20XV1004': 0, 'travel.20XV2004': 0, 'travel.20LV2001': 0 }), { joined } = plant
    const set = (values: Readonly<Record<string, number>>) => joined.load(Object.fromEntries(Object.entries(joined.save()).map(([id, saved]) => [id, saved.map(v => (values[v.variableId] === undefined ? v : { ...v, value: values[v.variableId]! }))])), () => {})
    set({ 'oilBayMass.20VA001': 0, 'oilMass.20VA001': joined.read('oilMass.20VA001') * 0.95 }) // under the weir's crest
    set({ 'gasMass.20VA001': joined.read('gasMass.20VA001') * plateau.vessels['20VA001'].pressure_Pa / joined.read(hp) })
    return { plant, set }
  }
  test('an empty layer at an open level valve lets gas through into the next vessel, whose pressure rises until its relief valve opens', () => {
    const { plant } = emptyBay(), start_kg = plant.joined.mass_kg(), high = referenceValue('op01-design-basis#pressureStacks[volumeId=20VA002].tripHighPressure_Pa')
    expect(plant.flow('hp-oil')).toMatchObject({ oil: 0, water: 0 })
    let relieved = 0, trip_s = 0, fell = plant.joined.read(hp)
    plant.run(60, t_s => { if (trip_s === 0 && plant.joined.read(mp) >= high) trip_s = t_s; relieved = Math.max(relieved, plant.flow('mp-relief').gas); fell = Math.min(fell, plant.joined.read(hp)) })
    expect(trip_s).toBeGreaterThan(0); expect(fell).toBeLessThan(plateau.vessels['20VA001'].pressure_Pa)
    expect(Math.abs(plant.joined.mass_kg() - start_kg) / start_kg).toBeLessThan(1e-7)
  })
  test('the gas through the empty layer is near what the page sizes the relief valve of 20VA002 for', () => {
    const { plant, set } = emptyBay(), stack = op01DesignBasis.get('pressureStacks').find(s => s.volumeId === '20VA002')!
    set({ 'gasMass.OP01.S.20VA002': plant.joined.read('gasMass.OP01.S.20VA002') * stack.accumulatedPressure_Pa / plant.joined.read(mp) })
    const page = op01SReliefBlowdown.get('psvs').find(v => v.tag === '20PSV2001')!.requiredReliefRate_kg_per_s
    expect(Math.abs(plant.flow('hp-oil').gas / page - 1)).toBeLessThan(0.15)
  })
  test('a relief valve opens at its set pressure, lets the inflow out, and shuts at its reseat pressure', () => {
    const plant = rig({ 'travel.20XV1004': 0 })
    const opened: number[] = [], shut: number[] = []
    let most = 0, was = false, relief = 0
    plant.run(120, () => { const is = plant.relieving.has('20PSV1001'), p = plant.joined.read(hp); if (is && !was) opened.push(p); if (!is && was) shut.push(p); was = is; most = Math.max(most, p); relief = Math.max(relief, plant.flow('hp-relief').gas) })
    expect(opened.length).toBeGreaterThan(0)
    expect(opened[0]!).toBeGreaterThanOrEqual(setOf('20VA001'))
    expect(shut[0]!).toBeLessThanOrEqual(reliefValves[0]!.reseatPressure_Pa)
    expect(relief).toBeGreaterThan(plateau.streams['hp-gas']!.gas)
    expect(plant.massError()).toBeLessThan(1e-7)
  })
  test('20VA002 and 20VA003 have two relief valves each, and the large one opens at the higher setting only', () => {
    const area = (tag: string) => op01SReliefBlowdown.get('psvs').find(v => v.tag === tag)!.orificeArea_m2
    for (const [vessel, tag] of [['20VA002', '20PSV2001'], ['20VA003', '20PSV3001']] as const) {
      const pair = reliefValves.filter(v => v.vessel === vessel), [small, large] = pair
      expect(pair.length).toBe(2); expect(small!.tag).toBe(tag); expect(small!.set_Pa).toBe(setOf(vessel))
      expect(large!.set_Pa).toBeGreaterThan(small!.set_Pa); expect(large!.orificeArea_m2).toBeGreaterThan(small!.orificeArea_m2)
      expect(large!.reseatPressure_Pa).toBeGreaterThan(small!.reseatPressure_Pa); expect(large!.reseatPressure_Pa).toBeLessThan(small!.set_Pa)
      expect(Math.abs((small!.orificeArea_m2 + large!.orificeArea_m2) / area(tag) - 1)).toBeLessThan(1e-3)
    }
    const [small, large] = reliefValves.filter(v => v.vessel === '20VA002'), flow = (...open: string[]) => rig(Object.fromEntries(open.map(tag => [`travel.${tag}`, 1]))).flow('mp-relief').gas
    const one = flow(small!.tag), both = flow(small!.tag, large!.tag)
    expect(flow()).toBe(0); expect(one).toBeGreaterThan(0); expect(both).toBeGreaterThan(3 * one)
  })
  test('a flare valve passes nothing to its line at the page\'s back pressure, and its full flow well above it', () => {
    for (const [short, vessel, valve] of [['hp', '20VA001', '20PV1001'], ['mp', 'OP01.S.20VA002', '20PV2001'], ['lp', '20VA003', '20PV3001']] as const) {
      const back_Pa = Math.max(...op01SFlare.get('separatorFlareValveBackPressures').filter(r => r.valveRef.includes(valve)).map(r => r.backPressure_Pa))
      const flowAt = (pressure_Pa: number) => { const { joined, flow } = rig({ [`travel.${valve}`]: 1 }); joined.load(Object.fromEntries(Object.entries(joined.save()).map(([id, saved]) => [id, saved.map(v => (v.variableId === `gasMass.${vessel}` ? { ...v, value: v.value as number * pressure_Pa / joined.read(`pressure.${vessel}`) } : v))])), () => {}); return flow(`${short}-flare`).gas }
      expect(flowAt(back_Pa * 0.99)).toBe(0); expect(flowAt(back_Pa * 1.01)).toBeGreaterThan(0)
    }
  })
  test('a full vessel says so and sends liquid out by its gas outlets', () => {
    const plant = rig({ 'travel.20XV1001': 0 })
    let oil = 0
    plant.run(600, () => { oil = Math.max(oil, plant.flow('hp-gas').oil, plant.flow('hp-relief').oil) })
    expect(plant.warned).toContain('gas-space-lost 20VA001')
    expect(oil).toBeGreaterThan(0)
    expect(plant.massError()).toBeLessThan(1e-7)
  })
})

describe('Silvia alone, with her logic', () => {
  const read = (silvia: ReturnType<typeof silviaAlone>, id: string) => silvia.platform.values.read(id)
  test('she stays at the hot reference for ten minutes at each of her life points, without an alarm', () => {
    for (const point of ['plateau', 'early', 'late']) {
      const silvia = silviaAlone(point), of = () => new Map([...silvia.platform.truth().values.map(v => [v.variableId, v.value] as const), ...Object.entries(silvia.platform.separation.parts.streams()).map(([id, s]) => [id, totalOf(s.flow_kg_per_s)] as const)])
      const start = of()
      silvia.run(600, t_s => { if (Math.abs(t_s % 60) < step_s / 2) for (const [id, now] of of()) expect(Math.abs(now - start.get(id)!)).toBeLessThanOrEqual(0.01 * Math.abs(start.get(id)!)) })
      expect(silvia.alarms).toEqual([]); expect(silvia.warnings).toEqual([]); expect(silvia.massError()).toBeLessThan(1e-7)
    }
  })
  test("RC-03's surge gives the reference's peaks in the oil bay and at the interface, and no alarm", () => {
    const silvia = silviaAlone('plateau'), surge = rc03SurgeOn(silvia.platform.separation.reference)
    silvia.platform.separation.surge(surge.at)
    let bay = 0, interface_m = 0
    silvia.run(600, () => { bay = Math.max(bay, read(silvia, 'oilBayLevel.20VA001')); interface_m = Math.max(interface_m, read(silvia, 'interfaceLevel.20VA001')) })
    expect(Math.abs(bay - 1.684)).toBeLessThan(0.0304); expect(Math.abs(interface_m - 1.061)).toBeLessThan(0.01) // model/reference-cases.md RC-03, with its tolerances
    expect(silvia.alarms).toEqual([]); expect(silvia.massError()).toBeLessThan(1e-7)
  })
  test("RC-05's event: the gas outlet shut and the flare valve stuck, the pressure alarm, then the trip that shuts the separation in below the relief valve", () => {
    const silvia = silviaAlone('plateau')
    silvia.run(10)
    expect(silvia.platform.fault!({ tag: '20XV1004', fault: 'no-signal' }).ok).toBe(true); expect(silvia.platform.fault!({ tag: '20PV1001', fault: 'stuck' }).ok).toBe(true)
    let most = 0
    silvia.run(120, () => { most = Math.max(most, read(silvia, hp)) })
    const at = (id: string) => silvia.alarms.find(a => a.alarmId === `OP01.S.ALM.${id}` && a.active)!.at_s
    expect(at('20VA001-PAH')).toBeLessThan(at('20VA001-PAHH')); expect(at('20VA001-PAHH')).toBe(at('PSD'))
    expect(most).toBeLessThan(setOf('20VA001'))
    const { shutdowns, valves, drives } = silvia.platform.truth()
    expect(shutdowns!.filter(s => s.tag.includes('.LB.')).map(s => [s.tag.replace('OP01.S.LB.', ''), s.firstOut])).toEqual(['PSD', 'USD-23KA001', 'USD-23KA002', 'USD-23KA003', 'USD-27KA001', 'USD-20VA002', 'USD-20VA003', 'USD-20PA001'].map(tag => [tag, ['20VA001-PAHH']]))
    for (const tag of ['20XV1001', '20XV1002', '20XV1003', '20XV2001', '20XV2002', '20XV2003', '20XV3001', '20XV3002', '20XV3003', '20XV4001', '20XV4002', '20XV4003']) expect(valves!.find(v => v.tag === tag)!.travel_fraction).toBe(0)
    for (const tag of ['20XV2004', '20XV3004']) expect(valves!.find(v => v.tag === tag)!.travel_fraction).toBe(1) // ESD valves
    expect(drives!.filter(d => !/20HA/.test(d.tag)).some(d => d.running)).toBe(false)
    expect(silvia.platform.write('20PA001A', { kind: 'drive', running: true })).toMatchObject({ ok: false, reasonId: 'held-by-shutdown' })
    expect(silvia.massError()).toBeLessThan(1e-7)
  })
  test('one pressure reading frozen while the plant moves (RC-12): the control follows its own transmitter, and the frozen one stands', () => {
    const silvia = silviaAlone('plateau')
    silvia.run(60)
    expect(silvia.platform.fault!({ tag: '20PT1002', fault: 'frozen' }).ok).toBe(true)
    silvia.run(660)
    expect(silvia.platform.write('20PIC1001', { kind: 'set-point', value: 4_022_000 }).ok).toBe(true)
    silvia.run(900)
    expect(Math.abs(read(silvia, hp) - 4_022_000)).toBeLessThan(100)
    expect(silvia.alarms).toEqual([])
  })
  test('with one pressure reading frozen (RC-12) the other still trips; one that is lost is voted out with its alarm; the two far apart say so', () => {
    const pair = tripPairOf('20VA001-PAHH')!, high = referenceValue('op01-design-basis#pressureStacks[volumeId=20VA001].tripHighPressure_Pa')
    for (const [fault, alarm] of [['frozen', 'trip-readings-apart'], ['unavailable', 'trip-reading-out']] as const) {
      const silvia = silviaAlone('plateau'); silvia.run(10)
      for (const command of [{ tag: pair.firstTag, fault }, { tag: '20XV1004', fault: 'no-signal' }, { tag: '20PV1001', fault: 'stuck' }] as const) expect(silvia.platform.fault!(command).ok).toBe(true)
      let tripped_s = 0
      silvia.run(60, t_s => { if (tripped_s === 0 && silvia.platform.truth().shutdowns!.length > 0) { tripped_s = t_s; expect(read(silvia, hp)).toBeGreaterThanOrEqual(high) } })
      const at = (id: string) => silvia.alarms.find(a => a.alarmId === `OP01.S.ALM.${id}` && a.active)?.at_s
      expect(tripped_s).toBeGreaterThan(0); expect([at('PSD'), at('20VA001-PAHH')]).toEqual([tripped_s, tripped_s])
      const told_s = at(`20VA001-pressure.${alarm}`)!
      if (fault === 'unavailable') expect(told_s).toBeCloseTo(10 + step_s, 6) // at once
      else { expect(told_s).toBeGreaterThan(tripped_s); expect(told_s).toBeLessThan(tripped_s + pair.deviationDelay_s) } // apart from a little before the trip, for the page's time
    }
  })
  test('a tripped machine takes nothing, and its separator goes to the flare below the trip limit', () => {
    const silvia = silviaAlone('plateau')
    silvia.run(1)
    expect(silvia.platform.write('27KA001', { kind: 'drive', running: false }).ok).toBe(true)
    let most = 0
    silvia.run(300, () => { most = Math.max(most, read(silvia, hp)) })
    const flows = silvia.platform.separation.parts.streams()
    expect(totalOf(flows['hp-gas']!.flow_kg_per_s)).toBe(0)
    expect(flows['hp-flare']!.flow_kg_per_s.gas / plateau.streams['hp-gas']!.gas).toBeCloseTo(1, 2)
    expect(most).toBeLessThan(referenceValue('op01-design-basis#pressureStacks[volumeId=20VA001].tripHighPressure_Pa'))
    expect(silvia.platform.write('27KA001', { kind: 'drive', running: true })).toMatchObject({ ok: false, reasonId: 'not-built' })
  })
  test('ESD shuts the second oil valves and a PSD does not; one shut by itself stops its line', () => {
    const second = ['OP01.S.20XV1006', 'OP01.S.20XV2006'], psd = silviaAlone('plateau'), esd = silviaAlone('plateau'), alone = silviaAlone('plateau')
    const at = (silvia: typeof psd, tag: string) => silvia.platform.truth().valves!.find(v => v.tag === tag)!
    for (const [silvia, cause] of [[psd, 'PSD-manual-silvia-cr'], [esd, 'ESD-manual-silvia-cr']] as const) { silvia.run(1); expect(silvia.platform.write(ceRowOf(cause).initiatorTag, { kind: 'press' }).ok).toBe(true); silvia.run(10) }
    expect(second.map(tag => at(psd, tag).travel_fraction)).toEqual([1, 1]); expect(second.map(tag => at(esd, tag).travel_fraction)).toEqual([0, 0])
    expect(at(esd, second[0]!).heldBy).toEqual(['OP01.S.LB.ESD'])
    alone.run(1); alone.platform.write(second[0]!, { kind: 'valve', position: 'closed' }); alone.run(10)
    expect(totalOf(alone.platform.separation.parts.streams()['hp-oil']!.flow_kg_per_s)).toBe(0); expect(read(alone, 'travel.20XV1001')).toBe(1)
    expect(alone.platform.write(second[0]!, { kind: 'valve', position: 'open' }).ok).toBe(true)
    alone.run(30); expect(totalOf(alone.platform.separation.parts.streams()['hp-oil']!.flow_kg_per_s)).toBeGreaterThan(0); expect(alone.alarms).toEqual([])
  })
  test('the pumps stop: no oil goes on, and the level loop holds its valve shut', () => {
    const silvia = silviaAlone('plateau')
    silvia.run(1); silvia.platform.write('20PA001A', { kind: 'drive', running: false }); silvia.run(30)
    expect(totalOf(silvia.platform.separation.parts.streams()['lp-liquid']!.flow_kg_per_s)).toBe(0)
    expect(read(silvia, 'travel.20LV3001')).toBe(0)
    expect(silvia.alarms.map(a => a.alarmId)).toContain('OP01.S.ALM.20PA001-FAL')
    silvia.platform.write('20PA001B', { kind: 'drive', running: true }); silvia.run(40)
    expect(read(silvia, 'volumeFlow.20PA001B')).toBeGreaterThan(0)
  })
})

describe('one part for another', () => {
  test('the simple 20VA002 takes the detailed one’s saved state: nothing else changes, and the jump is told', () => {
    const detailed = rig({}, rf1, 'detailed'), simple = rig({}, rf1), jumps: LoadJump[] = []
    detailed.run(60)
    const saved = detailed.joined.save()
    simple.joined.load(saved, jump => jumps.push(jump))
    const after = simple.joined.save()
    for (const id of Object.keys(saved)) if (id !== '20VA002') expect(after[id]).toEqual(saved[id]!)
    for (const kind of ['gasMass', 'oilMass', 'waterMass', 'oilBayMass']) expect(simple.joined.read(`${kind}.OP01.S.20VA002`)).toBe(detailed.joined.read(`${kind}.OP01.S.20VA002`))
    expect(jumps.length).toBeGreaterThan(0); expect(jumps.every(j => j.partId === '20VA002')).toBe(true)
    expect(() => simple.joined.read('temperature.OP01.S.20VA002')).toThrow('not calculated')
    const back: LoadJump[] = [], again = rig({}, rf1, 'detailed')
    again.joined.load(after, jump => back.push(jump)); again.run(10)
    expect(again.massError()).toBeLessThan(1e-3) // of the rig's own start; the run's balance is the next line's
  })
  test("Silvia goes on from another's saved state with the simple part, on her logic", () => {
    const detailed = silviaAlone('late', { mpSeparator: 'detailed' }), simple = silviaAlone('late')
    detailed.run(120); simple.platform.steady.loadState!(structuredClone(detailed.platform.steady.saveState!()) as never)
    expect(simple.platform.steady.loadJumps!().some(j => j.variableId === mp)).toBe(true)
    const same = silviaAlone('late', { mpSeparator: 'detailed' })
    same.platform.steady.loadState!(structuredClone(detailed.platform.steady.saveState!()) as never)
    expect(same.platform.steady.loadJumps!()).toEqual([])
  })
})

test('the oil valves\' and the drain valve\'s permissives', () => {
  const release = op01CeS6b.get('openConditions').find(r => r.valveTag === 'OP01.S.20XV2006')!.releaseAbove_si
  expect([release, release + 0.001].map(bay => secondOilValveRefusal('OP01.S.20XV2006', vessel => (vessel === '20VA002' ? bay : NaN)))).toEqual(['OP01.S.20LT2010', undefined])
  expect([drainValveRefusal('OP01.S.43XV0001'), drainValveRefusal('20XV1001')]).toEqual(['OP01.S.43LT0001', undefined])
})
test('the alarm list has the separation’s own alarms only where the parts stand', () => {
  const ids = (separation: boolean) => f2AlarmRecords('silvia', separation).map(a => a.alarmId.replace('OP01.S.ALM.', ''))
  for (const id of ['20VA001-PAH', '20VA001-PAHH', '20VA002-PAHH', '20VA003-LAL', '20VA004-interface-LAL', '20PA001-FAL']) { expect(ids(true)).toContain(id); expect(ids(false)).not.toContain(id) }
  expect(ids(true)).not.toContain('20PA001-suction-PALL') // the suction pressure isn't calculated
})
