// F2 inventories at their boundary: the y layout (N, U, bay; faces; valves), the OE-01/OE-02 derivative as the sum of
// signed flows (hand case), a phase draw at its composition and molar enthalpy, and start → view round trips on the S2
// face (a pipe cell at line-arrival; 20VA005 with liquid volumes; 20VA002 with its oil bay) at rf1.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { loadPropertyTableS2, s2PropertyFace } from '../properties/table-s2/adapter.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryKind } from './f2-types.ts'
import { drawPhase, f2InventoryStart, f2InventoryView, type VesselLiquidVolumes } from './inventory-f2.ts'

const components = op01FluidBasis.get('components') as ReadonlyArray<string>
const nc = components.length
const inv = (volumeId: string, kind: F2InventoryKind, volume_m3 = 1) => ({ volumeId, kind, nc, volume_m3 })

describe('f2StateLayout', () => {
  test.each([
    ['manifold, cell, weir vessel; one face; a positioner valve and a choke', [inv('M', 'manifold'), inv('C', 'pipe-cell'), inv('W', 'weir-vessel')], ['f1'], [{ valveTag: 'LV', positioner: true }, { valveTag: 'HV', positioner: false }], [0, 23, 46], [70], [71, 73], 74],
    ['a vessel without a weir has no bay', [inv('V', 'vessel')], [], [], [0], [], [], 23],
  ] as const)('%s', (_, inventories, faces, valves, offsets, faceOffsets, valveOffsets, size) => {
    const layout = f2StateLayout(inventories, faces, valves)
    expect(layout.inventories.map(i => i.offset)).toEqual([...offsets])
    expect(layout.faces.map(f => f.offset)).toEqual([...faceOffsets])
    expect(layout.valves.map(v => v.offset)).toEqual([...valveOffsets])
    expect(layout.size).toBe(size)
  })
  test('an id laid out twice is refused', () => { expect(() => f2StateLayout([inv('A', 'manifold'), inv('A', 'pipe-cell')], [], [])).toThrow('unsupported') })
})

describe('f2InventoryDerivative (OE-01, OE-02, rigid V)', () => {
  const flow = (k: number, h: number) => ({ component_mol_per_s: Float64Array.from(components, (_, i) => (i === k ? 1 : 0)), enthalpy_W: h })
  test('dN and dU are the sums of the signed flows; the bay takes its own rate', () => {
    const [layout] = f2StateLayout([inv('W', 'weir-vessel')], [], []).inventories
    const dy = new Float64Array(nc + 2).fill(Number.NaN)
    f2InventoryDerivative(layout!, [flow(2, 500), { ...flow(2, -200), component_mol_per_s: flow(2, 0).component_mol_per_s.map(x => -0.25 * x) }, flow(3, 10)], dy, 0.5)
    expect([dy[2], dy[3], dy[0], dy[nc], dy[nc + 1]]).toEqual([0.75, 1, 0, 310, 0.5])
  })
  test.each([['weir vessel without a bay rate', 'weir-vessel', undefined], ['pipe cell with one', 'pipe-cell', 1]] as const)('%s is refused', (_, kind, bay) => {
    const [layout] = f2StateLayout([inv('X', kind)], [], []).inventories
    expect(() => f2InventoryDerivative(layout!, [], new Float64Array(nc + 2), bay)).toThrow('unsupported')
  })
})

describe('F2 inventory start and view on the S2 face at rf1', () => {
  const table = loadPropertyTableS2()
  const stream = (id: string) => (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).find(s => s.streamId === id && s.pointId === 'rf1')!
  const flash = { tolerance: 1e-11, maxIterations: 30 }
  const identity = (l: VesselLiquidVolumes) => ({ level: l.oil_m3, interfaceLevel: l.aqueous_m3, ...(l.oilBay_m3 === undefined ? {} : { oilBayLevel: l.oilBay_m3 }) })

  test.each([
    ['a pipe cell at line-arrival', 'OP01.C.rf1-multiphase-pipeline', 'pipe-cell', 'line-arrival', 2, undefined],
    ['20VA005 with 30 m3 oil and 10 m3 aqueous', 'OP01.S.20VA005', 'vessel', 'line-arrival', 150, { oil_m3: 30, aqueous_m3: 10 }],
    ['20VA002 with its oil bay', 'OP01.S.20VA002', 'weir-vessel', '20VA002-oil', 60, { oil_m3: 12, aqueous_m3: 6, oilBay_m3: 4 }],
  ] as const)('%s: start then view returns (p, T) and the liquid volumes', (_, volumeId, kind, streamId, V, liquids) => {
    const s = stream(streamId)
    const face = s2PropertyFace(table, components, volumeId)
    const [layout] = f2StateLayout([inv(volumeId, kind, V)], [], []).inventories
    const y = new Float64Array(nc + 2)
    // 20VA002-oil is a single liquid: give it the vessel's three phases by a gas share (the start needs each phase).
    const z = streamId === '20VA002-oil' ? s.moleFraction_mol_per_mol.map((x, i) => x + (components[i] === 'methane' ? 0.3 : 0) + (components[i] === 'water' ? 0.3 : 0)) : s.moleFraction_mol_per_mol
    f2InventoryStart(layout!, face, { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: z, ...(liquids === undefined ? {} : { liquids }) }, y)
    const view = f2InventoryView(layout!, y, face, { pressure_Pa: 0.95 * s.pressure_Pa, temperature_K: s.temperature_K + 2 }, flash, liquids === undefined ? undefined : identity)
    expect(view.state.pressure_Pa / s.pressure_Pa - 1).toBeCloseTo(0, 7)
    expect(view.state.temperature_K - s.temperature_K).toBeCloseTo(0, 5)
    if (liquids !== undefined) expect(view.levels_m).toEqual(expect.objectContaining({ level: expect.closeTo(liquids.oil_m3, 5), interfaceLevel: expect.closeTo(liquids.aqueous_m3, 5) }))
    const gas = drawPhase(view.state, 'gas', 2)
    expect(gas.component_mol_per_s.reduce((a, b) => a + b, 0)).toBeCloseTo(-2, 12)
    expect(gas.enthalpy_W / -2).toBeCloseTo(view.state.phases.find(p => p.phase === 'gas')!.molarEnthalpy_J_per_mol, 6)
  })

  test('liquids above V raise gas-space-lost (E-7)', () => {
    const s = stream('line-arrival')
    const [layout] = f2StateLayout([inv('OP01.S.20VA005', 'vessel', 10)], [], []).inventories
    let raised: unknown
    try { f2InventoryStart(layout!, s2PropertyFace(table, components, 'OP01.S.20VA005'), { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: s.moleFraction_mol_per_mol, liquids: { oil_m3: 8, aqueous_m3: 4 } }, new Float64Array(nc + 1)) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('gas-space-lost')
  })
})
