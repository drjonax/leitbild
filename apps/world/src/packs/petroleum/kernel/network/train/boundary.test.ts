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
import type { SplitNode, Train } from './topology.ts'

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
