// The simple blowdown: the hole's law, one section alone, the separators emptying, a stuck and a half-open valve, a state
// saved in the middle, and the part behind its interface. Checks of the model; none says that a case is passed.
import { describe, expect, test } from 'bun:test'
import { op01SReliefBlowdown } from '../../../blocks/op01-s-relief-blowdown.ts'
import { emptySections } from '../../../tools/blowdown-run.ts'
import { silviaAlone } from '../../../tools/separation-run.ts'
import { loadPropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { ceRowOf } from '../../logic/ce.ts'
import { holeFlow, trappedGas, trappedSections, type TrappedGas } from './blowdown.ts'
import { joinParts, notCalculated, savedNumber, savedValues, type SilviaPart } from './part.ts'
import { edgePart } from './boundaries.ts'
import { separationReference } from './reference.ts'
import { separationParts } from './separation.ts'

const table = loadPropertyTableS2(), sections = trappedSections(table), step_s = 0.1
const loop = sections.find(s => s.sectionId === 'export-loop')!, pipe = sections.find(s => s.sectionId === 'export-discharge')!
type Joined = ReturnType<typeof joinParts>
/** RK4 as the platform steps its parts. */
const run = (joined: Joined, duration_s: number) => {
  const slope = (y: Float64Array) => { const dy = new Float64Array(joined.size); joined.derivative(y, dy); return dy }
  for (let k = 0; k < Math.round(duration_s / step_s); k++) {
    const y = joined.state(), at = (d: Float64Array, h: number) => y.map((v, i) => v + h * d[i]!), k1 = slope(y), k2 = slope(at(k1, step_s / 2)), k3 = slope(at(k2, step_s / 2)), k4 = slope(at(k3, step_s))
    joined.setState(y.map((v, i) => v + step_s / 6 * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!)))
  }
  return joined
}
/** One section with its valve at `travel` and the flare. */
const alone = (section: TrappedGas, travel: number, part: SilviaPart = trappedGas(section)) => joinParts([part, edgePart({ partId: 'flare', connections: part.connections, flowTag: 'flow.flare' })], { has: () => true, read: () => travel })

describe('the hole', () => {
  const hole = { effectiveArea_m2: 1e-4, back_Pa: 1e5 }, g = 1.3, rho = (p: number) => p / 1e5, critical = (2 / (g + 1)) ** (g / (g - 1))
  test('above the critical ratio the flow is the sonic one, and the back pressure doesn\'t matter', () => {
    const p = 1e6, sonic = hole.effectiveArea_m2 * Math.sqrt(g * p * rho(p) * (2 / (g + 1)) ** ((g + 1) / (g - 1)))
    expect(holeFlow(hole, p, rho(p), g)).toBeCloseTo(sonic, 12)
    expect(holeFlow({ ...hole, back_Pa: 2e5 }, p, rho(p), g)).toBe(holeFlow(hole, p, rho(p), g))
  })
  test('below it the flow depends on the back pressure, meets the sonic one at the limit, and ends at equal pressures', () => {
    const limit = hole.back_Pa / critical, at = (p: number) => holeFlow(hole, p, rho(p), g)
    expect(at(limit * (1 - 1e-9)) / at(limit * (1 + 1e-9))).toBeCloseTo(1, 6)
    expect(holeFlow({ ...hole, back_Pa: 1.1e5 }, 1.3e5, rho(1.3e5), g)).toBeLessThan(at(1.3e5))
    expect(at(1.0001e5)).toBeGreaterThan(0); expect(at(1e5)).toBe(0); expect(at(0.9e5)).toBe(0) // nothing comes back from the flare
  })
})

describe('a section alone', () => {
  test('its gas goes to the flare to the last kilogram booked, and its pressure ends at the back pressure', () => {
    for (const section of sections) {
      const joined = alone(section, 1), start_kg = joined.mass_kg(), p0 = joined.read(`pressure.${section.sectionId}`)
      expect(p0 / section.gas.pressure_Pa).toBeCloseTo(1, 9)
      run(joined, 7200)
      expect(Math.abs(joined.mass_kg() - start_kg) / start_kg).toBeLessThan(1e-9)
      expect(joined.read(`pressure.${section.sectionId}`) / section.hole.back_Pa).toBeCloseTo(1, 2)
    }
  })
  test('gas cools below its shell and the shell cools after it; a pipe\'s temperatures read "not calculated"', () => {
    const joined = run(alone(loop, 1), 300), gas = joined.read('temperature.export-loop'), wall = joined.read('wallTemperature.export-loop')
    expect(gas).toBeLessThan(wall); expect(wall).toBeLessThan(loop.gas.temperature_K)
    expect(alone(pipe, 1).save()['export-discharge']!.filter(v => v.value === notCalculated).map(v => v.variableId)).toEqual(['temperature.export-discharge', 'wallTemperature.export-discharge'])
  })
  test('stuck shut nothing changes; half open half the flow, and slower', () => {
    const shut = alone(loop, 0), before = [...shut.state()]
    expect([...run(shut, 60).state()]).toEqual(before); expect(shut.read('flow.27XV1004')).toBe(0)
    const flowAt = (travel: number) => { const j = alone(loop, travel); j.derivative(j.state(), new Float64Array(j.size)); return j.read('flow.27XV1004') }
    expect(flowAt(0.5) / flowAt(1)).toBeCloseTo(0.5, 12)
    expect(run(alone(loop, 0.5), 300).read('pressure.export-loop')).toBeGreaterThan(run(alone(loop, 1), 300).read('pressure.export-loop'))
  })
  test('another version of the part, which keeps its state in another way, takes its place and reads its saved state', () => {
    const { sectionId: id, valveTag, volume_m3, gas, hole } = pipe, R = gas.pressure_Pa / gas.density_kg_per_m3, first = trappedGas(pipe)
    const second = (): SilviaPart => { // keeps the pressure, not the mass
      let y = Float64Array.of(gas.pressure_Pa), passed = 0
      const value = (at: Float64Array, tag: string) => (tag === `gasMass.${id}` ? at[0]! / R * volume_m3 : tag === `pressure.${id}` ? at[0]! : passed)
      return {
        ...first, state: () => y, setState: next => { y = Float64Array.from(next) }, value, save: () => savedValues(first.tags, tag => value(y, tag)),
        nozzles: at => Object.fromEntries(Object.entries(first.nozzles(Float64Array.of(at[0]! / R * volume_m3))).map(([k, n]) => [k, { ...n, pressure_Pa: at[0]! }])),
        streams: (ends, read) => first.streams(ends, read),
        derivative: (streams, dy) => { passed = holeOfStream(streams); dy[0] = -passed * R / volume_m3 },
        load: saved => { y = Float64Array.of(savedNumber(saved, `gasMass.${id}`) * R / volume_m3); passed = savedNumber(saved, `flow.${valveTag}`) },
      }
    }
    const holeOfStream = (streams: Parameters<SilviaPart['derivative']>[0]) => streams[`${id}-blowdown`]!.flow_kg_per_s.gas
    expect(hole.effectiveArea_m2).toBeGreaterThan(0)
    const a = run(alone(pipe, 1), 120), b = run(alone(pipe, 1, second()), 60), c = alone(pipe, 1, second())
    c.load(JSON.parse(JSON.stringify(run(alone(pipe, 1), 60).save())), jump => { throw new Error(jump.variableId) })
    run(b, 60); run(c, 60)
    for (const joined of [b, c]) for (const tag of [`pressure.${id}`, `gasMass.${id}`, 'flow.flare']) expect(joined.read(tag) / a.read(tag)).toBeCloseTo(1, 6)
    expect(Object.values(b.save()).flat().map(v => [v.variableId, v.unit])).toEqual(Object.values(a.save()).flat().map(v => [v.variableId, v.unit]))
  })
})

describe('every section, shut in, from the page\'s start', () => {
  test('peak flows are within a tenth of the receipt\'s, and the area\'s sums too; no time is held against the page', () => {
    const runs = emptySections(60), rows = op01SReliefBlowdown.get('segmentResults'), holes = op01SReliefBlowdown.get('blowdownOrifices')
    let here = 0, page = 0
    for (const r of rows) { const valve = holes.find(o => o.sectionId === r.sectionId)!.valveTag, own = runs.find(x => x.valveTag === valve); if (own === undefined) continue; here += own.peak_kg_per_s; page += r.peakReleaseRate_kg_per_s; expect(Math.abs(own.peak_kg_per_s / r.peakReleaseRate_kg_per_s - 1)).toBeLessThan(0.1) }
    expect(Math.abs(here / page - 1)).toBeLessThan(0.05); expect(runs.length).toBe(13); expect(runs[0]!.massError).toBeLessThan(1e-12)
  })
})

describe('Silvia alone, with her logic', () => {
  const on = { mpSeparator: 'simple', blowdown: 'simple' } as const, esd = ceRowOf('ESD-manual-silvia-cr').initiatorTag
  const start = () => silviaAlone('plateau', on)
  type Silvia = ReturnType<typeof start>
  const read = (silvia: Silvia, id: string) => silvia.platform.values.read(id), valve = (silvia: Silvia, tag: string) => silvia.platform.truth().valves!.find(v => v.tag === tag)!
  /** The areas' blowdown valves are opened by the instructor's own order here: a test of the model, no case. */
  const openByHand = (silvia: Silvia, tag: string) => silvia.platform.write(tag, { kind: 'valve', position: 'open' })
  test('before any blowdown she runs as without it, and shows none of its values', () => {
    const with_ = start(), without = silviaAlone('plateau')
    for (const s of [with_, without]) { s.run(10); s.platform.fault!({ tag: '20XV1004', fault: 'no-signal' }); s.run(60) }
    expect(with_.platform.truth()).toEqual(without.platform.truth()); expect(with_.alarms).toEqual(without.alarms)
  })
  test('a blowdown valve opened by hand empties its separator: the flow and the volume stand at the valve, the pressure falls, mass is kept', () => {
    const silvia = start(); silvia.run(1)
    expect(openByHand(silvia, '20XV1005').ok).toBe(true)
    silvia.run(60); const p60 = read(silvia, 'pressure.20VA001'); silvia.run(300)
    expect(valve(silvia, '20XV1005')).toMatchObject({ travel_fraction: 1, empties: '20VA001' }); expect(valve(silvia, '20XV1005').flow).toBeUndefined()
    expect(valve(silvia, '20XV1005').flow_kg_per_s).toBeGreaterThan(0); expect(read(silvia, 'pressure.20VA001')).toBeLessThan(p60)
    expect(silvia.platform.truth().values.map(v => v.variableId)).toEqual(expect.arrayContaining(['temperature.20VA001', 'wallTemperature.20VA001', 'flow.20XV1005']))
    expect(silvia.massError()).toBeLessThan(1e-9)
  })
  test('stuck shut: the order is given, the valve stands, and the pressure stays up', () => {
    const silvia = start(); silvia.run(1); expect(silvia.platform.fault!({ tag: '20XV1005', fault: 'stuck' }).ok).toBe(true)
    openByHand(silvia, '20XV1005'); silvia.run(120)
    expect(valve(silvia, '20XV1005')).toMatchObject({ travel_fraction: 0 }); expect(read(silvia, 'flow.20XV1005')).toBe(0); expect(read(silvia, 'pressure.20VA001')).toBeGreaterThan(3.9e6)
  })
  test('saved in the middle of a blowdown, the run goes on bit for bit', () => {
    const a = start(); a.run(1); a.platform.write(esd, { kind: 'press' }); openByHand(a, '20XV1005'); openByHand(a, '27XV1004'); a.run(10)
    const saved = structuredClone(a.platform.steady.saveState!()) as never, b = start()
    b.run(10); b.platform.steady.loadState!(saved)
    expect(b.platform.truth()).toEqual(a.platform.truth())
    a.run(120); b.run(120)
    expect(b.platform.separation.parts.save()).toEqual(a.platform.separation.parts.save()); expect(b.platform.truth()).toEqual(a.platform.truth())
  })
  test('the detailed 20VA002 has no blowdown, and says so', () => {
    expect(() => separationParts(separationReference({ fieldLifePoint: 'plateau' }, table), { mpSeparator: 'detailed', blowdown: 'simple' }, table, { wells: () => ({ gas: 0, oil: 0, water: 0 }), hub: () => ({ gas: 0, oil: 0, water: 0 }), demand_fraction: 1 })).toThrow('unsupported')
  })
})
