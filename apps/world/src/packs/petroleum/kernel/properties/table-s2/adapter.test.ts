// The S2 face at its boundary: a 2 × 2 synthetic family (hand cases of `#phase-properties-at-runtime`: bilinear in
// (ln p, T), present corners renormalised, c_p = ∂h/∂T, derived γ with its bound, D-31, D-20, the extrapolated corner
// as the plane through three nodes), then the generated table at field-hot-reference states (plan-RC-47 cells).
import { describe, expect, test } from 'bun:test'
import type { PackedRows, ShapedFamilyS2, TablePhaseS2 } from '../../../blocks/reader.ts'
import { op01FluidBasis } from '../../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../../blocks/op01-field-hot-reference.ts'
import { phasePropertiesTableS2Meta } from '../../../blocks/phase-properties-table-s2.ts'
import { splitPhases } from '../node-split.ts'
import { loadPropertyTable } from '../table-reader.ts'
import { ValidityEvent } from '../validity.ts'
import { freezingRule } from '../freezing.ts'
import { op01PropertyMethod } from '../../../blocks/op01-property-method.ts'
import { loadPropertyTableS2, s2PropertyFace, streamFamilyOf, type PropertyTableS2 } from './adapter.ts'

const components = op01FluidBasis.get('components') as ReadonlyArray<string>
const tableComponents = phasePropertiesTableS2Meta.components
const R = loadPropertyTable().layout['gasConstant_J_per_mol_K'] as number
const nc = tableComponents.length

const rows = (width: number, perNode: ReadonlyArray<ReadonlyArray<number> | undefined>): PackedRows => {
  const rowOf = new Int32Array(perNode.length).fill(-1)
  const values: number[] = []
  perNode.forEach((row, n) => { if (row !== undefined) { rowOf[n] = values.length / width; values.push(...row) } })
  return { width, rowOf, values: Float64Array.from(values) }
}
// Nodes n = i * 2 + j: [0] (1e5 Pa, 300 K), [1] (1e5, 310), [2] (1e6, 300), [3] (1e6, 310).
const M = 0.02, Z = 1
const props = (h: ReadonlyArray<number>, rho = 1, m: ReadonlyArray<number> = h.map(() => M)): ReadonlyArray<ReadonlyArray<number>> => h.map((hn, n) => [rho, m[n]!, m[n]! / rho, Z, hn, 0, 1e-5])
const family = (o: { h?: ReadonlyArray<number>; oil?: ReadonlyArray<number>; oilLnK?: ReadonlyArray<ReadonlyArray<number> | undefined>; extrapolated?: ShapedFamilyS2['cells']['extrapolatedCorners']; density?: number; molarMass?: ReadonlyArray<number> } = {}): ShapedFamilyS2 => {
  const h = o.h ?? [0, 2.5 * R / M * 10, 0, 2.5 * R / M * 10]
  const oil = o.oil ?? [1, 1, 1, 1]
  const lnK = o.oilLnK ?? [0, 1, 2, 3].map(n => tableComponents.map(() => -n))
  const p = (phase: TablePhaseS2, flags: ReadonlyArray<number>) => [phase, Int8Array.from(flags)] as const
  return {
    familyId: 'synthetic', base: 'test', z: tableComponents.map(() => 1 / nc),
    presence: Object.fromEntries([p('gas', [1, 1, 1, 1]), p('oil', oil), p('aqueous', [-1, -1, -1, -1])]) as ShapedFamilyS2['presence'],
    beta: { gas: rows(1, []), oil: rows(1, []), aqueous: rows(1, []) },
    props: { gas: rows(7, props(h, o.density, o.molarMass)), oil: rows(7, oil.map(f => (f === 1 ? props([0])[0] : undefined))), aqueous: rows(7, []) },
    lnK: { oil: rows(nc, lnK.map((row, n) => (oil[n]! >= 0 ? row : undefined))), aqueous: rows(nc, []) },
    composition: { gas: rows(nc, []), oil: rows(nc, []), aqueous: rows(nc, []) },
    failedNode: {}, repaired: [], caloricNotes: [],
    cells: { held: [], extrapolatedCorners: o.extrapolated ?? [], validityEvent: [] },
  }
}
const synthetic = (f: ShapedFamilyS2): PropertyTableS2 => ({
  id: 'test', sha256: 'test', components: tableComponents, grid: { pressure_Pa: [1e5, 1e6], temperature_K: [300, 310], aqueousNaClMolality_mol_per_kg: [0] },
  volumeFamilies: [{ volumeId: 'V', familyId: 'synthetic' }], families: [f],
})
const face = (f: ShapedFamilyS2) => s2PropertyFace(synthetic(f), components, 'V')
const pm = Math.sqrt(1e5 * 1e6) // ln-midpoint in pressure

describe('s2PropertyFace on a synthetic 2 × 2 family', () => {
  test.each([
    ['bilinear h at the ln p midpoint, T 305 K', (f: ShapedFamilyS2) => face(f).propertyAt('gas', 'enthalpy_J_per_kg', pm, 305), 2.5 * R / M * 5],
    ['c_p = ∂h/∂T', (f: ShapedFamilyS2) => face(f).heatCapacityAt('gas', pm, 305).cp_J_per_kg_K, 2.5 * R / M],
    ['ideal gas: γ = c_p/(c_p − R/M) = 2.5/1.5', (f: ShapedFamilyS2) => face(f).gasGammaAt(pm, 305).gamma, 2.5 / 1.5],
    ['ln μ interpolation', (f: ShapedFamilyS2) => face(f).propertyAt('gas', 'viscosity_Pa_s', pm, 305), 1e-5],
  ])('%s', (_, read, expected) => { expect(read(family())).toBeCloseTo(expected, 6) })

  test('NUM-03: with the node gas M changing along T, γ is formed per mole on the route (c_p = ∂(h M)/∂T, v = Z R T/p)', () => {
    // M 0.02 → 0.022 between 300 and 310 K; h 0 → h1 per kg. At 305 K: c_p = h' M + h M' per mole; ideal gas: c_v = c_p − R.
    const h1 = 2.5 * R / M * 10, f = family({ molarMass: [0.02, 0.022, 0.02, 0.022] })
    const cp = (h1 / 10) * 0.021 + (h1 / 2) * (0.002 / 10)
    const g = face(f).gasGammaAt(pm, 305)
    expect(g.cp_J_per_mol_K).toBeCloseTo(cp, 6)
    expect(g.gamma).toBeCloseTo(cp / (cp - R), 9)
    expect(g.gammaMassRoute).toBeCloseTo((h1 / 10) * 0.021 / ((h1 / 10) * 0.021 - R), 9) // the earlier mixed basis, reported
  })

  test('an incipient corner drops out of the weights (renormalised over the present ones)', () => {
    const f = family({ h: [0, 10, 20, 30], oil: [1, 1, 1, 1] })
    const g = { ...f, presence: { ...f.presence, gas: Int8Array.from([0, 1, 1, 1]) } }
    // At (1e5, 300) the present corners carry weight 0; at the cell centre: (10 + 20 + 30)/3.
    expect(face(g).propertyAt('gas', 'enthalpy_J_per_kg', pm, 305)).toBeCloseTo(20, 9)
  })

  test.each([
    ['D-31: a null enthalpy at a used corner', family({ h: [0, Number.NaN, 0, 0] }), (f: ShapedFamilyS2) => face(f).propertyAt('gas', 'enthalpy_J_per_kg', pm, 305), 'null-caloric-value'],
    ['D-20: a NaN density', family({ density: Number.NaN }), (f: ShapedFamilyS2) => face(f).propertyAt('gas', 'density_kg_per_m3', pm, 305), 'table-value-refused'],
    ['γ above the bound 4 (c_p = 1.2 R/M gives 6)', family({ h: [0, 1.2 * R / M * 10, 0, 1.2 * R / M * 10] }), (f: ShapedFamilyS2) => face(f).gasGammaAt(pm, 305), 'gamma-out-of-bound'],
    ['c_p < R/M makes c_v negative', family({ h: [0, 0.5 * R / M * 10, 0, 0.5 * R / M * 10] }), (f: ShapedFamilyS2) => face(f).gasGammaAt(pm, 305), 'gamma-out-of-bound'],
    ['outside the grid', family(), (f: ShapedFamilyS2) => face(f).ksetAt(2e6, 305), 'outside-table'],
    ['a flagged corner with no extrapolation entry', family({ oil: [-1, 1, 1, 1] }), (f: ShapedFamilyS2) => face(f).ksetAt(pm, 305), 'corner-without-k'],
  ])('%s raises %s', (_, f, read, reason) => {
    let raised: unknown
    try { read(f) } catch (error) { raised = error }
    expect(raised).toBeInstanceOf(ValidityEvent)
    expect((raised as ValidityEvent).reasonId).toBe(reason as ValidityEvent['reasonId'])
    expect((raised as ValidityEvent).volumeId).toBe('V')
  })

  test('ln K bilinear; a flagged corner takes the plane through its three fromNodes', () => {
    // ln K_oil = -n at node n: the plane through nodes 1, 2, 3 at node 0 is -1 - 2 + 3 = 0, the same as the node.
    const f = family({ oil: [-1, 1, 1, 1], extrapolated: [{ cell: [0, 0], corner: [0, 0], phase: 'oil', fromNodes: [[0, 1], [1, 0], [1, 1]] }] })
    const kset = face(f).ksetAt(pm, 305)
    expect(kset.phases).toEqual(['gas', 'oil'])
    expect(Math.log(kset.K[1]![components.indexOf('methane')]!)).toBeCloseTo(-1.5, 12)
    expect(kset.K[1]![components.indexOf('Na+')]).toBe(0)
    expect(kset.carried.size).toBe(0)
  })
})

describe('the S2 face forms the belowFreezingAqueous tag from the base β (page item 4; CR-33 keys)', () => {
  // Nodes n = i * 2 + j: j = 0 at Tf − 10 K, j = 1 at Tf + 10 K; gas, oil and aqueous present at every node.
  const Tf = freezingRule.temperature_K, present = op01PropertyMethod.get('presencePresentBeta_mol_per_mol') as number
  const tagged = (aqueousBeta: ReadonlyArray<number>) => {
    const f = family()
    const g: ShapedFamilyS2 = {
      ...f,
      presence: { ...f.presence, aqueous: Int8Array.from([1, 1, 1, 1]) },
      beta: { ...f.beta, aqueous: rows(1, aqueousBeta.map(b => [b])) },
      lnK: { ...f.lnK, aqueous: rows(nc, [0, 1, 2, 3].map(() => tableComponents.map(() => -5))) },
    }
    const t: PropertyTableS2 = { ...synthetic(g), grid: { pressure_Pa: [1e5, 1e6], temperature_K: [Tf - 10, Tf + 10], aqueousNaClMolality_mol_per_kg: [0] } }
    return s2PropertyFace(t, components, 'V').ksetAt(pm, Tf - 5).belowFreezingAqueousCorner
  }
  test.each([
    ['a cold node at the presence key is tagged', [present, 0, 0, 0], true],
    ['a cold node just under the presence key is not', [present * (1 - 1e-9), 0, present * (1 - 1e-9), 0], false],
    ['β above the key only at nodes above Tf is not', [0, 0.5, 0, 0.5], false],
  ] as const)('%s', (_, beta, expected) => { expect(tagged(beta)).toBe(expected) })
})

describe('s2PropertyFace on the generated table (plan-RC-47 states at rf1)', () => {
  const table = loadPropertyTableS2()
  const stream = (id: string) => (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; pressure_Pa: number; temperature_K: number; vapourFraction_mol_per_mol: number; moleFraction_mol_per_mol: number[] }>).find(s => s.streamId === id && s.pointId === 'rf1')!

  test('the volume map follows the plan and the family texts (W2-06)', () => {
    expect(table.sha256).toBe(phasePropertiesTableS2Meta.tableSha256)
    const of = (v: string) => table.volumeFamilies.find(e => e.volumeId === v)?.familyId
    expect([of('OP01.CG.production-manifold'), of('OP01.C.rf1-multiphase-pipeline'), of('OP01.S.20VA005'), of('OP01.S.20VA002'), of('OP01.S.27VG001'), of('OP01.S.23VG002')])
      .toEqual(['cg-wellstream', 'cg-wellstream', 'cg-wellstream', 'hub-mixture', 'rf1-export-gas', 'rf1-lp-gas'])
    expect(() => s2PropertyFace(table, components, 'OP01.S.20VA999')).toThrow('unsupported')
  })

  test.each([
    ['cg-wellhead', 'OP01.CG.tree-to-choke', [17, 15]],
    ['cg-manifold-outlet', 'OP01.CG.production-manifold', [11, 7]],
    ['line-arrival', 'OP01.C.rf1-multiphase-pipeline', [10, 5]],
  ] as const)('%s reads a clean three-phase cell and splits at its vapour fraction', (id, volume, cell) => {
    const s = stream(id)
    const f = s2PropertyFace(table, components, volume)
    const kset = f.ksetAt(s.pressure_Pa, s.temperature_K)
    expect(kset.cell).toEqual(cell)
    const split = splitPhases(Float64Array.from(s.moleFraction_mol_per_mol), kset)
    const total = s.moleFraction_mol_per_mol.reduce((a, b) => a + b, 0)
    expect(split.amounts[0]! / total).toBeCloseTo(s.vapourFraction_mol_per_mol, 2)
    expect(f.gasGammaAt(s.pressure_Pa, s.temperature_K).gamma).toBeGreaterThan(1)
  })

  test('a Joule–Thomson end at 4.43 MPa (JT01, 223.14 K, cg-wellstream base) raises aqueous-freezing (page, S2 on the S1.2 basis)', () => {
    const f = s2PropertyFace(table, components, 'OP01.C.rf1-multiphase-pipeline')
    const base = table.families.find(x => x.familyId === 'cg-wellstream')!
    const feed = Float64Array.from(components, name => (tableComponents.indexOf(name) < 0 ? 0 : base.z[tableComponents.indexOf(name)]!))
    const kset = f.ksetAt(4.43e6, 223.14)
    expect(kset.belowFreezingAqueousCorner).toBe(true)
    let raised: unknown
    try { splitPhases(feed, kset) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('aqueous-freezing')
  })

  test('the heater outlet c_p reads hub-mixture cell [7,18] (W2-19)', () => {
    const f = s2PropertyFace(table, components, 'OP01.S.20VA002')
    expect(f.presenceAt(1.47e6, 343).cell).toEqual([7, 18])
    expect(f.heatCapacityAt('oil', 1.47e6, 343).cp_J_per_kg_K).toBeGreaterThan(0)
  })
})

describe('D2-28: outlet stream families from op01-property-method-s2#streamFamilies volumes text', () => {
  const cases: ReadonlyArray<readonly [string, string | undefined]> = [
    ['23VG001-liquid', 'rf1-scrubber-liquid'], ['23VG002-liquid', 'rf1-scrubber-liquid'], ['23VG003-liquid', 'rf1-scrubber-liquid'], ['27VG001-liquid', 'rf1-scrubber-liquid'],
    ['20VA001-water', 'rf1-produced-water'], ['20VA002-water', 'rf1-produced-water'], ['20VA004-water', 'rf1-produced-water'],
    ['20VA005-condensate', 'inlet-condensate'], ['20VA005-aqueous', 'inlet-aqueous'], ['20VA005-gas', 'inlet-gas'],
    ['23VG001-gas', undefined], ['20VA002-gas', undefined], ['20VA002-oil', undefined], ['20VA003-liquid', undefined],
  ]
  test.each(cases)('%s → %s', (streamId, family) => expect(streamFamilyOf(streamId)).toBe(family))
  test('every mapped family is a family of the S2 table', () => {
    const table = loadPropertyTableS2()
    for (const [, family] of cases) if (family !== undefined) expect(table.families.some(f => f.familyId === family)).toBe(true)
  })
})
