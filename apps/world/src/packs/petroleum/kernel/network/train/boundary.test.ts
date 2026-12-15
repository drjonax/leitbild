// The F0 train with boundary nodes at its boundary: a two-node train double on the S2 faces at rf1 (27VG001 held at
// its rf1 state, 20VA002 an F2 inventory). Hand checks: every mole of the entries leaves by the train's boundaries or
// crosses back (OE-01 per node); the energy closes by construction with the held-T heat; the crossings carry the
// D2-08/D2-12 nodes and directions; the field feed is not a crossing.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../../blocks/op01-field-hot-reference.ts'
import { loadPropertyTableS2, s2PropertyFace } from '../../properties/table-s2/adapter.ts'
import { stateAtPT } from '../../properties/uv.ts'
import { ValidityEvent } from '../../properties/validity.ts'
import { lumpedHeldHeat, solveF0WithBoundaries, type TrainEntry } from './boundary.ts'
import stopFixture from './rc53-stop-entries.test.json'
import { extendedSweeps, extrapolateDominantMode, sweepExtension as extendSweeps } from './extrapolate.ts'
import { assembleTrain, gasRoute, type SplitNode, type Train } from './topology.ts'
import { loadPropertyTable } from '../../properties/table-reader.ts'
import { trainInputsAt } from '../inputs.ts'
import { faceOf, fieldStream, molesOf, streamFaceOf } from '../subsystem-f2.ts'
import { heldStateAt, silviaFeedAt } from '../subsystem-f2-silvia-held.ts'

const components = op01FluidBasis.get('components') as ReadonlyArray<string>
const table = loadPropertyTableS2()
const face = (volumeId: string) => s2PropertyFace(table, components, volumeId)
const stream = (id: string) => (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).find(s => s.streamId === id && s.pointId === 'rf1')!
const gas = stream('27VG001-gas'), liquid = stream('27VG001-liquid'), mp = stream('20VA002-gas')
const held = { pressure_Pa: gas.pressure_Pa, temperature_K: gas.temperature_K }
const scrubber = { id: '27VG001', system: 'gas-compression', volumeId: '27VG001', outlets: [{ streamId: '27VG001-gas', gas: true, to: { kind: 'boundary', id: 'export' } }, { streamId: '27VG001-liquid', gas: false, to: { kind: 'node', id: '20VA002' } }], outletPhases: [['gas'], ['oil', 'aqueous']] } as unknown as SplitNode
const mpNode = { id: '20VA002', system: 'separation', volumeId: '20VA002', outlets: [], outletPhases: [] } as unknown as SplitNode
const train: Train = { components, fieldLifePoint: 'rf1', entry: { streamId: 'silvia-feed', moleFraction: gas.moleFraction_mol_per_mol, to: '27VG001' }, nodes: [scrubber, mpNode], edges: [] }
const entry = (streamId: string, to: string, z: ReadonlyArray<number>, rate: number, at: { pressure_Pa: number; temperature_K: number }, f: string): TrainEntry => {
  const n = Float64Array.from(z, x => x * rate)
  return { streamId, to, component_mol_per_s: n, enthalpy_W: stateAtPT(face(f), n, at.pressure_Pa, at.temperature_K, false).H_J }
}
const entries = [
  entry('silvia-feed', '27VG001', liquid.moleFraction_mol_per_mol.map((x, i) => 0.5 * x + 0.5 * gas.moleFraction_mol_per_mol[i]!), 100, held, 'OP01.S.27VG001'),
  entry('20PV5001-gas', '27VG001', gas.moleFraction_mol_per_mol, 400, held, 'OP01.S.27VG001'),
  entry('20VA002-water', 'produced-water', mp.moleFraction_mol_per_mol, 5, mp, 'OP01.S.20VA002'),
]

describe('solveF0WithBoundaries', () => {
  const solution = solveF0WithBoundaries(train, entries, ['OP01.S.20VA002', 'OP01.S.27VG001'], face, () => held)
  const sum = (flows: ReadonlyArray<{ component_mol_per_s: Float64Array }>, i: number) => flows.reduce((s, f) => s + f.component_mol_per_s[i]!, 0)
  const back = solution.crossings.filter(c => c.direction === 'f0-to-f2').map(c => c.flow)
  const out = solution.boundaryOutflows.map(o => o.flow)

  test('components balance: entries = boundary outflows + crossings back to F2', () => {
    components.forEach((_, i) => expect(sum(out, i) + sum(back, i) - sum(entries, i)).toBeCloseTo(0, 7))
    expect(sum(back, components.indexOf('methane'))).toBeGreaterThan(0)
  })

  test('energy closes by construction with the held-T heat (machine work and cooler duty absent at F0, lumped)', () => {
    const H = (flows: ReadonlyArray<{ enthalpy_W: number }>) => flows.reduce((s, f) => s + f.enthalpy_W, 0)
    const heat = solution.heldTemperatureHeat_W.reduce((s, q) => s + q.W, 0)
    expect((H(out) + H(back) - H(entries) - heat) / Math.abs(H(entries))).toBeCloseTo(0, 9)
    expect(solution.heldTemperatureHeat_W.map(q => q.nodeId)).toEqual([lumpedHeldHeat])
    // D2-29: the per-node log is kept and, with every node evaluated, sums to the lumped term.
    expect(solution.heldTemperatureLog.map(q => q.nodeId)).toEqual(['27VG001'])
    expect(solution.heldTemperatureLog.reduce((s, q) => s + ('W' in q ? q.W : Number.NaN), 0) / heat).toBeCloseTo(1, 9)
    expect([solution.workAndDuty, 'machineWork_W' in solution, 'coolerDuty_W' in solution]).toEqual(['lumped (D2-29)', false, false]) // SE-05: absent, never 0
  })

  test.each([
    ['20PV5001-gas', 'OP01.S.27VG001', 'f2-to-f0'],
    ['20VA002-water', 'OP01.S.20VA002', 'f2-to-f0'],
    ['27VG001-liquid', 'OP01.S.20VA002', 'f0-to-f2'],
  ])('crossing %s at %s, %s', (streamId, volumeId, direction) => {
    expect(solution.crossings.find(c => c.streamId === streamId)).toEqual(expect.objectContaining({ volumeId, direction }))
  })

  test('the field feed is not a crossing; without 20VA002 as a boundary its (outlet-less) node refuses the split', () => {
    expect(solution.crossings.some(c => c.streamId === 'silvia-feed')).toBe(false)
    expect(() => solveF0WithBoundaries(train, entries.slice(0, 1), ['OP01.S.27VG001'], face, () => held)).toThrow('unsupported')
  })
})

describe('D2-29: an internal F0 stream that cannot be evaluated', () => {
  // 27VG001's liquid now feeds a second split node (23VG003 double) whose outlets leave the field; the liquid's face
  // raises a validity-event cell. Its two nodes are marked in the log, the lumped term and the boundary flows stand.
  const next = { id: '23VG003', system: 'gas-compression', volumeId: '23VG003', outlets: [{ streamId: '23VG003-gas', gas: true, to: { kind: 'boundary', id: 'flare' } }, { streamId: '23VG003-liquid', gas: false, to: { kind: 'boundary', id: 'drain' } }], outletPhases: [['gas'], ['oil', 'aqueous']] } as unknown as SplitNode
  const deep: Train = { ...train, nodes: [{ ...scrubber, outlets: [scrubber.outlets[0]!, { ...scrubber.outlets[1]!, to: { kind: 'node', id: '23VG003' } }] } as SplitNode, next, mpNode] }
  const broken = (volumeId: string, streamId?: string) => (streamId !== '27VG001-liquid' ? face(volumeId) : { ...face(volumeId), ksetAt: () => { throw new ValidityEvent('validity-event-cell', 'cell [7,11, test]') } })
  const solution = solveF0WithBoundaries(deep, entries, ['OP01.S.20VA002', 'OP01.S.27VG001'], broken, () => held)
  test('marked, not dropped, not raised', () => {
    expect(solution.heldTemperatureLog.map(q => [q.nodeId, 'status' in q ? q.status : 'W', 'streamId' in q ? q.streamId : ''])).toEqual([['27VG001', 'validity event, not evaluated', '27VG001-liquid'], ['23VG003', 'validity event, not evaluated', '27VG001-liquid']])
    expect(solution.heldTemperatureHeat_W.map(q => q.nodeId)).toEqual([lumpedHeldHeat])
    expect(Number.isFinite(solution.heldTemperatureHeat_W[0]!.W)).toBe(true)
  })
  test('a boundary stream that cannot be evaluated still raises', () => {
    const bad = (volumeId: string, streamId?: string) => (streamId !== '27VG001-gas' ? face(volumeId) : { ...face(volumeId), ksetAt: () => { throw new ValidityEvent('validity-event-cell', 'cell [0,0, test]') } })
    expect(() => solveF0WithBoundaries(train, entries, ['OP01.S.20VA002', 'OP01.S.27VG001'], bad, () => held)).toThrow('validity-event-cell')
  })
})

// fix-rc53-f0: the dominant-mode extrapolation past the sweep bound. On a scalar contraction x ← r·x + c one
// extrapolation lands on the fixed point c/(1 − r); a step that would empty a component flow is shortened to it.
describe('extrapolateDominantMode', () => {
  test('a geometric sweep: one extrapolation reaches the fixed point', () => {
    const r = 0.984, c = 3, before = new Map([['s', Float64Array.of(10)]]), streams = new Map([['s', Float64Array.of(r * 10 + c)]])
    expect(extrapolateDominantMode(streams, before, r)).toBeCloseTo(r / (1 - r), 9)
    expect(streams.get('s')![0]).toBeCloseTo(c / (1 - r), 9)
  })
  test('a step that would take a flow below 0 is shortened to empty it, never past', () => {
    const before = new Map([['s', Float64Array.of(2, 1)]]), streams = new Map([['s', Float64Array.of(1, 1.5)]])
    expect(extrapolateDominantMode(streams, before, 0.9)).toBe(1)
    expect(Array.from(streams.get('s')!)).toEqual([0, 2])
  })
  test('the extension is the bound once more', () => expect(extendedSweeps(704)).toBe(1408))
})

// fix-rc53-f0: Silvia's F0 train at rf1 with the MP gas entry at 0 (D2-66 floating) and 20VA002's oil at a tenth of the
// hot reference (20LV2001 throttling): the LP/MP condensate loop contracts at about 0.99 per sweep, beyond the bound of
// 4 per node and component (704); the second RC-53 run stopped there at 162.25 s. Within the extension it settles,
// and every mole of the entries leaves by the train's boundaries or crosses back.
describe('Silvia F0 with the MP gas closed (RC-53 floating)', () => {
  const pointId = 'rf1', feed = { streamId: 'wells-inlet', fieldLifePoint: 'late' }
  const s1 = trainInputsAt(feed.streamId, feed.fieldLifePoint, loadPropertyTable()), recycles = new Set(s1.recycleValveTags)
  const s2 = (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; massFlow_kg_per_s: number; moleFraction_mol_per_mol: number[] }>).filter(s => s.pointId === pointId)
  const silvia = assembleTrain({ ...s1, streams: s1.streams.map(s => { const at = recycles.has(s.tag) ? s2.find(x => x.streamId === s.streamId) : undefined; return at === undefined ? s : { ...s, massFlow_kg_per_s: at.massFlow_kg_per_s, moleFraction_mol_per_mol: at.moleFraction_mol_per_mol } }) })
  const held = (node: string) => heldStateAt(node, pointId, feed.fieldLifePoint)
  const faces = (volumeId: string, streamId?: string) => (streamId === undefined ? faceOf(table, volumeId) : streamFaceOf(table, volumeId, streamId))
  const silviaFeed = silviaFeedAt(feed, pointId, table)
  const at = (id: string, to: string, k: number, volumeId = 'OP01.S.20VA002'): TrainEntry => {
    const s = fieldStream(id, pointId), n = molesOf(s.massFlow_kg_per_s * k, s.moleFraction_mol_per_mol)
    return { streamId: id, to, component_mol_per_s: n, enthalpy_W: k === 0 ? 0 : stateAtPT(faceOf(table, volumeId), n, s.pressure_Pa, s.temperature_K, false).H_J }
  }
  const entriesAt = (gas: number, oil: number): TrainEntry[] => [{ streamId: feed.streamId, to: silvia.entry.to, component_mol_per_s: silviaFeed.moles, enthalpy_W: silviaFeed.state.H_J },
    { ...at('20VA005-gas', '27VG001', 1, 'OP01.S.20VA005'), streamId: '20PV5001-gas' }, at('20VA002-gas', gasRoute(s1, 'mp-gas').id, gas), at('20VA002-oil', '20VA003', oil), at('20VA002-water', 'mp-water', 1)]
  const boundaries = ['OP01.S.20VA002', 'OP01.S.27VG001'] as const
  // Review C1 (seams/f0-extrapolate.md): the extrapolated solve and plain sweeps without a bound reach the same fixed point.
  // Entries at the second run's stop (162.25 s), as dumped there (rc53-stop-entries.test.json): 20VA002 gas 0, oil 427.0,
  // water 0.09, 20PV5001 132.5, wells 5189 mol/s (hot-reference compositions settle in 131 sweeps, not a fixture of it). The bound on |Δ| is the solve's own: both
  // stop at most at the stall floor √ε·scale, which leaves at most floor·r/(1 − r) at the contraction r the plain
  // sweeps measure, so the two differ by at most twice that.
  test('C1: at the RC-53 stop entries the extrapolated fixed point is the plain one', () => {
    const stop: TrainEntry[] = stopFixture.entries.map(e => ({ ...e, component_mol_per_s: Float64Array.from(e.component_mol_per_s) }))
    const sweeps = { extended: 0, plain: 0 }, rates: number[] = []
    const counted = (maxSweeps: number, streams: Map<string, Float64Array>) => { const x = extendSweeps(maxSweeps, streams); return { ...x, start: (n: number) => { sweeps.extended = n; x.start(n) } } }
    const plain: typeof extendSweeps = () => ({ bound: Infinity, start: n => { sweeps.plain = n }, mayStall: () => true, after: r => { rates.push(r); return false } })
    const [a, b] = [solveF0WithBoundaries(silvia, stop, boundaries, faces, held, counted), solveF0WithBoundaries(silvia, stop, boundaries, faces, held, plain)]
    const flows = (s: typeof a) => [...s.boundaryOutflows.map(o => o.flow), ...s.crossings.map(c => c.flow)].flatMap(f => Array.from(f.component_mol_per_s))
    const delta = Math.max(...flows(a).map((v, i) => Math.abs(v - flows(b)[i]!)))
    const scale = stop.reduce((s, e) => s + e.component_mol_per_s.reduce((x, y) => x + y, 0), 0), r = rates[sweeps.extended]! // the plain contraction where the extended solve stopped
    const bound = 2 * Math.sqrt(Number.EPSILON) * scale * r / (1 - r)
    expect(sweeps.extended).toBeGreaterThanOrEqual(704)
    expect(sweeps.plain).toBeGreaterThan(sweeps.extended)
    expect(delta).toBeLessThanOrEqual(bound)
  })
  test.each([[0, 0.1], [0, 1], [1, 1]])('MP gas × %d, oil × %d: settles and balances', (gas, oil) => {
    const e = entriesAt(gas, oil), solution = solveF0WithBoundaries(silvia, e, boundaries, faces, held)
    const sum = (flows: ReadonlyArray<{ component_mol_per_s: Float64Array }>, i: number) => flows.reduce((s, f) => s + f.component_mol_per_s[i]!, 0)
    const out = [...solution.boundaryOutflows.map(o => o.flow), ...solution.crossings.filter(c => c.direction === 'f0-to-f2').map(c => c.flow)]
    // to the sweep's noise floor, √ε of the entries' total (its stall exit)
    const total = e.reduce((s, f) => s + f.component_mol_per_s.reduce((a, b) => a + b, 0), 0)
    components.forEach((_, i) => expect(Math.abs(sum(out, i) - sum(e, i)) / total).toBeLessThan(Math.sqrt(Number.EPSILON)))
  })
})
