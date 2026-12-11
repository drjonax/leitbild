// Boundary tests of kernel/properties: the per-state K-value set from the property table, the outlets a node's phases
// leave by, the online split, molar masses. Synthetic families are test doubles; the last block reads the real table.
import { describe, expect, test } from 'bun:test'
import { familyOfVolume, loadPropertyTable, type TableFamily } from './table-reader.ts'
import { trainInputsAt } from '../network/inputs.ts'
import { ValidityEvent } from './k-set.ts'
import { tableKSet } from './k-table.ts'
import { molarFlowOf, molarMasses, molarMassesAtPin } from './molar-mass.ts'
import { nodeKSet, outletPhases, splitToOutlets, type OutletStream } from './node-split.ts'
import { splitOnline } from './split.ts'

// Test double: a 3 × 3 face over components a, b, c; the component set adds the ion X+ (index 3).
const grid = { pressure_Pa: [1e5, 1e6, 1e7], temperature_K: [300, 400, 500] }
const components = ['a', 'b', 'c', 'X+']
const nodes = <T>(at: (i: number, j: number) => T) => [0, 1, 2].map(i => [0, 1, 2].map(j => at(i, j)))
const cells = (value = 0) => [0, 1].map(() => [value, value])
// ln K linear in (ln p, T): bilinear interpolation reproduces it exactly anywhere in the face.
const linear = (offsets: number[]) => (i: number, j: number) => offsets.map(o => o + 0.3 * Math.log(grid.pressure_Pa[i]!) - 0.01 * grid.temperature_K[j]!)
const lnOil = [2, 0, -3]
const lnAq = [-6, -5, 1]
const family = (patch: Partial<{ held: number[][]; validityEvent: number[][]; stableAbsent: number[][]; freezing: number[][]; extrapolated: TableFamily['lnKExtrapolated'] }> = {}): TableFamily => ({
  familyId: 'f', components: ['a', 'b', 'c'], moleFraction_mol_per_mol: [0.5, 0.3, 0.2],
  nodes: {
    lnK: { oil: nodes(linear(lnOil)), aqueous: nodes(linear(lnAq)) },
    lnKVsOil: { aqueous: nodes((i, j) => linear(lnAq)(i, j).map((v, c) => v - linear(lnOil)(i, j)[c]!)) },
    stableAbsent: patch.stableAbsent ?? nodes(() => 0), belowFreezingAqueous: patch.freezing ?? nodes(() => 0), validityEvent: nodes(() => 0),
  },
  lnKExtrapolated: patch.extrapolated ?? [],
  cells: { held: patch.held ?? cells(), forcedHold: cells(), extrapolated: cells(), validityEvent: patch.validityEvent ?? cells(), validityEventReason: { '1,0': 'split: unbounded' } },
})
const p = 3e6
const T = 450
const expected = (offsets: number[]) => offsets.map(o => Math.exp(o + 0.3 * Math.log(p) - 0.01 * T))
const raises = (run: () => unknown): string => {
  try { run() } catch (error) { return error instanceof ValidityEvent ? `validity ${error.reasonId}` : (error as Error).message }
  return 'no error'
}

describe('per-state K-value set on a family face', () => {
  test('ln K is bilinear in (ln p, T) against the gas; the ion has no K and is carried by the aqueous phase', () => {
    const kset = tableKSet(family(), grid, components, p, T)
    expect([kset.phases, kset.cell, kset.reference, kset.ions, [...kset.carried]]).toEqual([['gas', 'oil', 'aqueous'], [1, 1], 0, [3], [[3, 2]]])
    expect([...kset.K[0]!]).toEqual([1, 1, 1, 0])
    expected(lnOil).forEach((value, c) => expect(kset.K[1]![c]! / value).toBeCloseTo(1, 12))
    expected(lnAq).forEach((value, c) => expect(kset.K[2]![c]! / value).toBeCloseTo(1, 12))
    expect(kset.K[2]![3]).toBe(0)
  })
  test('a held gas leaves the split and the oil is the reference, with ln(x_aq / x_oil)', () => {
    const kset = tableKSet(family({ held: [[0, 0], [0, 1]] }), grid, components, p, T)
    expect(kset.phases).toEqual(['oil', 'aqueous'])
    expected(lnAq).forEach((value, c) => expect(kset.K[1]![c]! / (value / expected(lnOil)[c]!)).toBeCloseTo(1, 12))
  })
  test('at a flagged corner of a mixed cell ln K comes from lnKExtrapolated', () => {
    const stableAbsent = nodes((i, j) => (i === 2 && j === 2 ? 2 : 0))
    const extrapolated = [{ node: [2, 2, 'f'] as const, phase: 'oil' as const, reference: 'gas' as const, lnK: [9, 9, 9] }]
    const kset = tableKSet(family({ stableAbsent, extrapolated }), grid, components, p, T)
    const u = Math.log(p / 1e6) / Math.log(10)
    const w = (T - 400) / 100
    const at = (i: number, j: number) => linear(lnOil)(i, j)[0]!
    const lnK = (1 - u) * (1 - w) * at(1, 1) + u * (1 - w) * at(2, 1) + (1 - u) * w * at(1, 2) + u * w * 9
    expect(Math.log(kset.K[1]![0]!)).toBeCloseTo(lnK, 12)
    expect(raises(() => tableKSet(family({ stableAbsent }), grid, components, p, T))).toBe('unsupported: no extrapolated ln K of oil at node [2, 2, f]')
  })
  test.each([
    ['pressure below the grid', 9e4, T, 'validity outside-table'],
    ['temperature above the grid', p, 501, 'validity outside-table'],
    ['a pressure that is not a number', Number.NaN, T, 'validity outside-table'],
    ['a validity-event cell', 2e5, T, 'validity validity-event-cell'],
    ['a cell with a belowFreezingAqueous corner (freezing thresholds in no block)', 2e5, 350, 'unsupported: cell [0, 0, f] has a belowFreezingAqueous corner and the freezing rule\'s thresholds are in no block'],
  ] as const)('raised, never clamped: %s', (_, pressure, temperature, message) => {
    const f = family({ validityEvent: [[0, 1], [0, 0]], freezing: nodes((i, j) => (i === 0 && j === 0 ? 4 : 0)) })
    expect(raises(() => tableKSet(f, grid, components, pressure, temperature))).toBe(message)
  })
  test('the validity event carries the table\'s reason', () => {
    expect(() => tableKSet(family({ validityEvent: [[0, 0], [1, 0]] }), grid, components, 2e6, 350)).toThrow('cell [1,0, f]: split: unbounded')
  })
  test('a state on the top node lies in the last cell', () => {
    expect(tableKSet(family(), grid, components, 1e7, 500).cell).toEqual([1, 1])
  })
})

const outlet = (streamId: string, vf: number, oil: number, aq: number, pressure_Pa = p): OutletStream => ({ streamId, pressure_Pa, temperature_K: T, vapourFraction_mol_per_mol: vf, oilMassFlow_kg_per_s: oil, aqueousMassFlow_kg_per_s: aq })

describe('the outlets a split node\'s phases leave by', () => {
  test.each([
    ['three outlets', [outlet('g', 1, 0, 0), outlet('o', 0, 1, 0), outlet('w', 0, 0, 1)], [['gas'], ['oil'], ['aqueous']]],
    ['a mixed liquid outlet takes oil and aqueous', [outlet('g', 1, 0, 0), outlet('l', 0, 1, 0)], [['gas'], ['oil', 'aqueous']]],
    ['an empty water outlet takes the liquid the oil outlet leaves', [outlet('o', 0, 1, 0), outlet('w', 0, 0, 0)], [['oil'], ['aqueous']]],
    ['two outlets carrying oil are refused', [outlet('o', 0, 1, 0), outlet('w', 0, 1, 0)], 'unsupported: liquid outlets o, w do not take oil and aqueous one each'],
  ] as const)('%s', (_, outlets, phases) => {
    if (typeof phases === 'string') expect(() => outletPhases(outlets)).toThrow(phases)
    else expect(outletPhases(outlets)).toEqual(phases as never)
  })
  test('outlets that disagree on (p, T) are refused', () => {
    expect(() => nodeKSet(family(), grid, components, [outlet('g', 1, 0, 0), outlet('l', 0, 1, 0, 2e6)])).toThrow('outlets g and l disagree on (p, T)')
  })
  test('the phases are summed into their outlets: moles are conserved and the ion leaves by the liquid outlet', () => {
    const node = nodeKSet(family(), grid, components, [outlet('g', 1, 0, 0), outlet('l', 0, 1, 0)])
    const feed = Float64Array.from([0.3, 0.4, 0.3, 0.01])
    const split = splitToOutlets(feed, node)
    feed.forEach((value, c) => expect(split.moles[0]![c]! + split.moles[1]![c]!).toBeCloseTo(value, 12))
    expect([split.moles[0]![3], split.moles[1]![3]]).toEqual([0, 0.01])
    expect(split.amounts[0]! > 0 && split.amounts[1]! > 0).toBe(true)
  })
  test('a phase the split finds present that no outlet takes is refused', () => {
    const node = nodeKSet(family(), grid, components, [outlet('o', 0, 1, 0), outlet('w', 0, 0, 1)])
    expect(() => splitToOutlets(Float64Array.from([0, 1, 0, 0]), node)).toThrow('the split finds gas present in cell [1, 1, f] and no outlet takes it')
  })
  test('an ion in the feed of a cell whose aqueous phase is held is refused', () => {
    const node = nodeKSet(family({ held: [[0, 0], [0, 4]] }), grid, components, [outlet('g', 1, 0, 0), outlet('l', 0, 1, 0)])
    expect(() => splitToOutlets(Float64Array.from([1, 1, 1, 0.1]), node)).toThrow('component 3 has no K-value and the aqueous phase is held')
  })
})

describe('online split (hand case)', () => {
  // Two phases in equilibrium over three components plus one carried ion (index 3); K = x_liquid / x_gas.
  const gas = [0.8, 0.15, 0.05, 0]
  const liquid = [0.1, 0.3, 0.6, 0]
  const kset = { outletIds: ['g', 'l'], reference: 0, K: [Float64Array.from([1, 1, 1, 0]), Float64Array.from(liquid, (x, i) => (gas[i]! > 0 ? x / gas[i]! : 0))], carried: new Map([[3, 1]]) }
  test.each([[0.7, 0.3], [0.2, 0.8], [0.5, 0.5]] as const)('a feed of %d gas and %d liquid splits back into them', (a, b) => {
    const split = splitOnline(Float64Array.from([...gas.slice(0, 3).map((x, i) => a * x + b * liquid[i]!), 0.1]), kset)
    expect(split.amounts[0]!).toBeCloseTo(a, 9)
    expect(split.amounts[1]!).toBeCloseTo(b + 0.1, 9)
  })
})

describe('the S1 table at the pin', () => {
  const table = loadPropertyTable()
  const inputs = trainInputsAt('wells-inlet', 'plateau')
  test('at a node of a clean cell the set is the node\'s ln K; the component set\'s extra components are the ions', () => {
    const f = familyOfVolume(table, '20VA001')
    const [i, j] = [5, 14]
    const kset = tableKSet(f, table.layout.grid, inputs.components, table.layout.grid.pressure_Pa[i]!, table.layout.grid.temperature_K[j]!)
    expect([f.familyId, kset.phases, kset.ions.map(c => inputs.components[c])]).toEqual(['well-fluid', ['gas', 'oil', 'aqueous'], ['Na+', 'Cl-']])
    f.components.forEach((name, t) => expect(Math.log(kset.K[1]![inputs.components.indexOf(name)]!)).toBeCloseTo(f.nodes.lnK.oil[i]![j]![t]!, 12))
  })
  test('20VA001 at its hot reference splits its hot-reference feed with every outlet present and the salt in the water', () => {
    const outlets = inputs.streams.filter(s => s.tag === '20VA001' && s.streamId !== 'wells-inlet')
    const node = nodeKSet(familyOfVolume(table, '20VA001'), table.layout.grid, inputs.components, outlets)
    const feed = new Float64Array(inputs.components.length)
    for (const s of outlets) s.moleFraction_mol_per_mol.forEach((x, c) => { feed[c]! += x * molarFlowOf(s.massFlow_kg_per_s, s.moleFraction_mol_per_mol, inputs.molarMass_kg_per_mol) })
    const split = splitToOutlets(feed, node)
    expect(node.outletPhases).toEqual([['gas'], ['oil'], ['aqueous']])
    expect([...split.amounts].every(amount => amount > 0)).toBe(true)
    expect(split.moles[2]![inputs.components.indexOf('Na+')]).toBe(feed[inputs.components.indexOf('Na+')]!)
  })
})

describe('molar masses', () => {
  // Hand case: two defined components and one pseudo-component; 0.5 mol of each defined one weighs 0.016 kg.
  const defined = [{ name: 'a', molarMass_kg_per_mol: 0.002 }, { name: 'b', molarMass_kg_per_mol: 0.03 }]
  const pseudo = [{ name: 'P1', molarMass_kg_per_mol: 0.1 }]
  test.each([
    ['index order over defined and pseudo', ['P1', 'a', 'b'], [0.1, 0.002, 0.03]],
    ['an unmatched component raises', ['a', 'c'], 'component c has 0'],
    ['a component listed twice raises', ['a'], 'component a has 2'],
  ] as const)('%s', (_, names, expected) => {
    const twice = expected === 'component a has 2' ? [...defined, defined[0]!] : defined
    if (typeof expected === 'string') expect(() => molarMasses(names, twice, pseudo)).toThrow(expected)
    else expect([...molarMasses(names, twice, pseudo)]).toEqual([...expected])
  })
  test('a mass flow becomes a molar flow carrying exactly that mass', () => {
    const M = molarMasses(['a', 'b', 'P1'], defined, pseudo)
    expect(molarFlowOf(10, [0.5, 0.5, 0], M)).toBeCloseTo(625, 9)
  })
  test('the pin gives every component of op01-fluid-basis a molar mass', () => {
    const M = molarMassesAtPin()
    expect(M.length).toBe(22)
    expect(M[2]).toBe(0.016043)
    expect(M[9]).toBe(0.0974972)
  })
})
