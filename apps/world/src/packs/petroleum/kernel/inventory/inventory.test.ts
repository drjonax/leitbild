// Boundary test of kernel/inventory: the F1 y layout, 20VA001's start from the hot-reference levels, its view (split,
// molar volumes, levels) and the OE-01/OE-07 derivative, on the S1 table at the pin. Mass balance hand case: what the
// derivative removes is the draws' moles at the phase compositions, and what the bay gains is the weir less the oil.
import { describe, expect, test } from 'bun:test'
import { f1StateLayout, inventoryDerivative, inventoryStart, inventoryView, type Draw, type InventoryLayout } from './inventory.ts'
import { vesselGeometry } from '../equipment/vessel.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { tableKSet } from '../properties/k-table.ts'
import { familyOfVolume, loadPropertyTable } from '../properties/table-reader.ts'
import { ValidityEvent } from '../properties/validity.ts'
import type { VolumeFace } from '../properties/node-split.ts'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'

describe('the F1 y layout', () => {
  test.each([
    ['one weir vessel and three valves', [{ volumeId: '20VA001', partition: true }], ['20LV1001', '20LV1002A', '20LV1002B'], [0], [23, 25, 27], 29],
    ['a vessel without a weir has no bay state', [{ volumeId: 'V', partition: false }, { volumeId: 'W', partition: true }], ['X'], [0, 22], [45], 47],
  ] as const)('%s', (_, inventories, valves, offsets, valveOffsets, size) => {
    const layout = f1StateLayout(inventories, 22, valves)
    expect(layout.inventories.map(i => i.offset)).toEqual([...offsets])
    expect(layout.valves.map(v => v.offset)).toEqual([...valveOffsets])
    expect(layout.size).toBe(size)
  })
})

const table = loadPropertyTable()
const components = op01FluidBasis.get('components') as ReadonlyArray<string>
const family = familyOfVolume(table, '20VA001')
const held = { pressure_Pa: 4e6, temperature_K: 353.15 }
const ksetAt = (p: number, T: number) => tableKSet(family, table.layout.grid, components, p, T)
const face: VolumeFace = { volumeId: '20VA001', family, ksetAt, kset: ksetAt(held.pressure_Pa, held.temperature_K) }
const geometry = vesselGeometry('20VA001')
const layout: InventoryLayout = f1StateLayout([{ volumeId: '20VA001', partition: true }], components.length, []).inventories[0]!
const equipment = op01HotReference.get('equipment').find(e => e.tag === '20VA001' && e.fieldLifePoint === 'plateau')! as unknown as { liquidLevel_m: number; interfaceLevel_m: number; oilBayLevel_m: number }
const feed = op01HotReference.get('streams').find(s => s.streamId === 'wells-inlet' && s.fieldLifePoint === 'plateau')!.moleFraction_mol_per_mol
const levels = { level: equipment.liquidLevel_m, interfaceLevel: equipment.interfaceLevel_m, oilBayLevel: equipment.oilBayLevel_m }
const y = new Float64Array(layout.nc + 1)
inventoryStart(layout, face, table.layout.grid, geometry, { ...held, levels_m: levels, feed_mol_per_mol: feed }, y)
const view = inventoryView(layout, y, face, table.layout.grid, geometry, held)
const M = molarMassesAtPin()
const mass = (n: ArrayLike<number>) => Array.from(n).reduce((sum, value, i) => sum + value * M[i]!, 0)
const phaseDensity = (phase: 'oil' | 'aqueous') => {
  const n = view.split.moles[view.split.phases.indexOf(phase)]!
  return mass(n) / n.reduce((s, v) => s + v, 0) / view.molarVolume_m3_per_mol[phase]
}

describe('20VA001 inventory at plateau', () => {
  test('the start returns the hot-reference levels through the view (no gas holdup at held p)', () => {
    // The view re-splits N: the levels come back within the split's convergence, not to rounding.
    expect(view.levels_m.level).toBeCloseTo(levels.level, 8)
    expect(view.levels_m.interfaceLevel).toBeCloseTo(levels.interfaceLevel, 8)
    expect(view.levels_m.oilBayLevel).toBeCloseTo(levels.oilBayLevel, 8)
    expect(view.weirFlow_m3_per_s).toBeGreaterThan(0)
  })

  // Hand case: inflow of 1 mol/s of methane (index 2) and draws q_o, q_a. Then d(mass)/dt = 1·M_CH4 − ρ_o q_o − ρ_a q_a,
  // Σ dN = 1 − q_o/v̄_o − q_a/v̄_a, dN_bay = (q_weir − q_o)/v̄_o.
  const methane = components.indexOf('methane')
  test.each([
    ['no inflow and no draws: only the weir fills the bay', 0, 0, 0],
    ['inflow with an oil draw', 1, 0.1, 0],
    ['inflow with oil and water draws', 1, 0.1, 0.001],
    ['water draw only', 0, 0, 0.002],
  ] as const)('%s', (_, inflowMol, oil, water) => {
    const inflow = new Float64Array(layout.nc)
    inflow[methane] = inflowMol
    const draws: Draw[] = [{ phase: 'oil', flow_m3_per_s: oil }, { phase: 'aqueous', flow_m3_per_s: water }]
    const dy = new Float64Array(layout.nc + 1)
    inventoryDerivative(layout, view, inflow, draws, dy)
    const dN = dy.subarray(0, layout.nc)
    expect(mass(dN)).toBeCloseTo(inflowMol * M[methane]! - phaseDensity('oil') * oil - phaseDensity('aqueous') * water, 9)
    expect(dN.reduce((s, v) => s + v, 0)).toBeCloseTo(inflowMol - oil / view.molarVolume_m3_per_mol.oil - water / view.molarVolume_m3_per_mol.aqueous, 7)
    expect(dy[layout.nc]!).toBeCloseTo((view.weirFlow_m3_per_s - oil) / view.molarVolume_m3_per_mol.oil, 9)
  })

  test('refusals: reverse draw, a vessel without a weir, an oil bay drawn past empty (E-6)', () => {
    const dy = new Float64Array(layout.nc + 1)
    expect(() => inventoryDerivative(layout, view, new Float64Array(layout.nc), [{ phase: 'oil', flow_m3_per_s: -1 }], dy)).toThrow('unsupported')
    expect(() => inventoryView({ ...layout, partition: false }, y, face, table.layout.grid, geometry, held)).toThrow('unsupported')
    const dry = Float64Array.from(y)
    dry[layout.nc] = -1e-9 // drawn past empty: the oil outlet's layer is lost
    let reason = 'none'
    try { inventoryView(layout, dry, face, table.layout.grid, geometry, held) } catch (error) { reason = error instanceof ValidityEvent ? `${error.reasonId} at ${error.volumeId}` : String(error) }
    expect(reason).toBe('layer-lost at 20VA001')
  })
})
