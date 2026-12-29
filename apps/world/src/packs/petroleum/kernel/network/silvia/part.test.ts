// Boundary test of kernel/network/silvia/part: parts meet only at the interface, so one can be changed for another (the
// owner's rule SL-227). Two tanks of made-up size and their boundaries; the second tank is built twice, with unlike inner states.
import { describe, expect, test } from 'bun:test'
import { joinParts, notCalculated, savedNumber, savedValues, type LoadJump, type Nozzle, type SilviaPart, type StreamConnection } from './part.ts'

const water = (kg_per_s: number) => ({ flow_kg_per_s: { gas: 0, oil: 0, water: kg_per_s }, temperature_K: 300, moleFraction_mol_per_mol: notCalculated } as const)
const liquid = (pressure_Pa: number): Nozzle => ({ pressure_Pa, temperature_K: 300, draw: { gas: 0, oil: 0, water: 1 }, density_kg_per_m3: 1000, moleFraction_mol_per_mol: notCalculated })
const area_m2 = 2, floor_Pa = 1e5, g = 9.8

/** A boundary: its mass is what it has received less what it gave. `given`: a feed it sets. */
const boundary = (partId: string, connections: ReadonlyArray<StreamConnection>, given_kg_per_s?: number): SilviaPart => {
  let y = new Float64Array(1)
  const tag = `waterMass.${partId}`
  const tags = { reads: [], gives: [tag], notCalculated: [] }
  return {
    partId, connections, tags, massTags: [tag], size: 1, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: () => Object.fromEntries(connections.map(c => [c.id, liquid(floor_Pa)])),
    streams: () => (given_kg_per_s === undefined ? {} : Object.fromEntries(connections.map(c => [c.id, water(given_kg_per_s)]))),
    derivative: (streams, dy) => { dy[0] = connections.reduce((sum, c) => sum + (c.to === partId ? 1 : -1) * streams[c.id]!.flow_kg_per_s.water, 0) },
    value: at => at[0]!, save: () => savedValues(tags, () => y[0]!), load: saved => { y = Float64Array.of(savedNumber(saved, tag)) },
  }
}
/** A tank draining through a valve into the next. `inner` turns its water mass into the state it keeps, and back. */
const tank = (partId: string, connections: ReadonlyArray<StreamConnection>, inner: { readonly of: (kg: number) => number; readonly kg: (inner: number) => number; readonly slope: number }, start_kg: number, own_m2 = area_m2): SilviaPart => {
  let y = Float64Array.of(inner.of(start_kg))
  const [mass, level, wall] = [`waterMass.${partId}`, `level.${partId}`, `wallTemperature.${partId}`]
  const levelOf = (at: Float64Array) => inner.kg(at[0]!) / 1000 / own_m2
  const out = connections.find(c => c.from === partId)!
  const tags = { reads: [`travel.${out.id}`], gives: [mass, level], notCalculated: [wall] }
  const value = (at: Float64Array, tag: string) => (tag === mass ? inner.kg(at[0]!) : levelOf(at))
  return {
    partId, connections, tags, massTags: [mass], size: 1, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: at => Object.fromEntries(connections.map(c => [c.id, liquid(floor_Pa + 1000 * g * levelOf(at))])),
    streams: (ends, read) => {
      const [from, to] = [ends[`${out.id}.from`]!, ends[`${out.id}.to`]!]
      return { [out.id]: water(read(`travel.${out.id}`) * Math.sqrt(Math.max(from.pressure_Pa - to.pressure_Pa, 0))) }
    },
    derivative: (streams, dy) => { dy[0] = inner.slope * connections.reduce((sum, c) => sum + (c.to === partId ? 1 : -1) * streams[c.id]!.flow_kg_per_s.water, 0) },
    value, save: () => savedValues(tags, tag => value(y, tag)), load: saved => { y = Float64Array.of(inner.of(savedNumber(saved, mass))) },
  }
}
const inMass = { of: (kg: number) => kg, kg: (inner: number) => inner, slope: 1 }
const shifted = { of: (kg: number) => kg * 3 + 7, kg: (inner: number) => (inner - 7) / 3, slope: 3 } // another inner state, same water

const feed: StreamConnection = { id: 'feed', from: 'source', to: 'A', sets: 'from' }
const between: StreamConnection = { id: 'between', from: 'A', to: 'B', sets: 'from' }
const drain: StreamConnection = { id: 'drain', from: 'B', to: 'sink', sets: 'from' }
const travels: Record<string, number> = { 'travel.between': 0.2, 'travel.drain': 0.3 }
const signal = { has: (tag: string) => tag in travels, read: (tag: string) => travels[tag]! }
const partsWith = (B: SilviaPart) => [boundary('source', [feed], 10), tank('A', [feed, between], inMass, 4000), B, boundary('sink', [drain])]
const first = () => tank('B', [between, drain], inMass, 500)
const second = () => tank('B', [between, drain], shifted, 500)

const run = (joined: ReturnType<typeof joinParts>, seconds: number) => {
  for (let k = 0; k < seconds * 10; k++) {
    const y = joined.state(), dy = new Float64Array(joined.size)
    joined.derivative(y, dy)
    joined.setState(y.map((v, i) => v + 0.1 * dy[i]!))
  }
  return joined
}
const tagsOf = (joined: ReturnType<typeof joinParts>) => Object.values(joined.save()).flat()

describe('a part is changed for another with the same interface', () => {
  test('nothing else changes: same tags, same values, same mass', () => {
    const [a, b] = [run(joinParts(partsWith(first()), signal), 60), run(joinParts(partsWith(second()), signal), 60)]
    expect(tagsOf(b).map(v => [v.variableId, v.unit])).toEqual(tagsOf(a).map(v => [v.variableId, v.unit]))
    tagsOf(a).forEach((v, k) => { if (v.value !== notCalculated) expect(tagsOf(b)[k]!.value as number).toBeCloseTo(v.value, 6) })
    expect(a.state()).not.toEqual(b.state())
    expect(Math.abs(b.mass_kg() - 4500)).toBeLessThan(1e-9 * 4500)
  })
  test('a state saved with the one is read by the other, and the run goes on alike', () => {
    const a = run(joinParts(partsWith(first()), signal), 30), b = joinParts(partsWith(second()), signal)
    b.load(JSON.parse(JSON.stringify(a.save())), jump => { throw new Error(jump.variableId) })
    run(a, 30); run(b, 30)
    for (const tag of ['level.A', 'level.B', 'waterMass.sink']) expect(b.read(tag)).toBeCloseTo(a.read(tag), 6)
  })
})

describe('a jump on loading is written to the log', () => {
  const saved = run(joinParts(partsWith(first()), signal), 30).save()
  const loadInto = (B: SilviaPart) => { const joined = joinParts(partsWith(B), signal), jumps: LoadJump[] = []; joined.load(saved, jump => { jumps.push(jump) }); return { joined, jumps } }
  test('a version with another floor area: the same mass, another level, one line in the log', () => {
    const { joined, jumps } = loadInto(tank('B', [between, drain], inMass, 500, 2 * area_m2)), level = saved.B!.find(v => v.variableId === 'level.B')!.value as number
    expect(jumps).toEqual([{ partId: 'B', variableId: 'level.B', unit: 'm', saved: level, loaded: level / 2 }])
    expect(joined.read('waterMass.B')).toBe(saved.B!.find(v => v.variableId === 'waterMass.B')!.value as number)
  })
  test('the same version, and one that only keeps its state otherwise: nothing in the log', () => {
    expect(loadInto(first()).jumps).toEqual([])
    expect(loadInto(second()).jumps).toEqual([])
  })
})

describe('what a part does not calculate', () => {
  const joined = joinParts(partsWith(first()), signal)
  test('is saved as such and never read as a number', () => {
    expect(joined.save().B!.find(v => v.variableId === 'wallTemperature.B')).toEqual({ variableId: 'wallTemperature.B', unit: 'K', value: 'not calculated' })
    expect(() => joined.read('wallTemperature.B')).toThrow('not calculated')
    expect(() => savedNumber(joined.save().B!, 'wallTemperature.B')).toThrow('not calculated')
  })
})

describe('parts that do not fit are refused', () => {
  test('a connection one side lacks, or describes otherwise', () => {
    expect(() => joinParts(partsWith(first()).slice(0, 3), signal)).toThrow('drain')
    expect(() => joinParts(partsWith(tank('B', [between, { ...drain, sets: 'to' }], inMass, 500)), signal)).toThrow('drain')
  })
  test('a signal that nothing gives, and a state that lacks a value or has another unit', () => {
    expect(() => joinParts(partsWith(first()), { ...signal, has: () => false })).toThrow('travel.between')
    const joined = joinParts(partsWith(first()), signal), saved = joined.save()
    expect(() => joined.load({ ...saved, B: [] }, () => {})).toThrow('waterMass.B')
    expect(() => joined.load({ ...saved, B: [{ variableId: 'waterMass.B', unit: 't', value: 1 }] }, () => {})).toThrow('saved in t')
  })
})
