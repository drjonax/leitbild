// Boundary tests of kernel/properties: the per-state K-value set from the property table, the outlets a node's phases
// leave by, the online split, molar masses. Synthetic families are test doubles; the last block reads the real table.
import { describe, expect, test } from 'bun:test'
import { familyOfVolume, loadPropertyTable, TableValueRefused, type TableFamily } from './table-reader.ts'
import { trainInputsAt } from '../network/inputs.ts'
import { tableKSet } from './k-table.ts'
import { molarFlowOf, molarMasses, molarMassesAtPin } from './molar-mass.ts'
import { hotReferenceState, routeOutlets, splitPhases, splitToOutlets, type OutletRoute, type OutletStream } from './node-split.ts'
import { SplitNotConvergedError, splitOnline } from './split.ts'
import { inVolume, ValidityEvent } from './validity.ts'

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
  try { run() } catch (error) { return error instanceof ValidityEvent ? `validity ${error.reasonId}` : String(error) }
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
    expect(raises(() => tableKSet(family({ stableAbsent }), grid, components, p, T))).toBe('validity corner-without-k')
    expect(() => tableKSet(family({ stableAbsent }), grid, components, p, T)).toThrow('no extrapolated ln K of oil at node [2, 2, f]')
  })
  test.each([
    ['pressure below the grid', 9e4, T, 'validity outside-table'],
    ['temperature above the grid', p, 501, 'validity outside-table'],
    ['a pressure that is not a number', Number.NaN, T, 'validity outside-table'],
    ['a validity-event cell', 2e5, T, 'validity validity-event-cell'],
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

const outlet = (streamId: string, gas: number, oil: number, aq: number, pressure_Pa = p): OutletStream => ({ streamId, pressure_Pa, temperature_K: T, gasMassFlow_kg_per_s: gas, oilMassFlow_kg_per_s: oil, aqueousMassFlow_kg_per_s: aq })
const route = (to: string, ...phases: Array<'gas' | 'oil' | 'aqueous'>): OutletRoute<string> => ({ phases, to })
const node = (patch: Parameters<typeof family>[0], outletPhases: ReadonlyArray<ReadonlyArray<'gas' | 'oil' | 'aqueous'>>) => ({ volumeId: 'V1', kset: tableKSet(family(patch), grid, components, p, T), outletPhases })

describe('the outlets a split node\'s phases leave by (its routes, checked against the hot-reference streams)', () => {
  const three = [route('G', 'gas'), route('O', 'oil'), route('W', 'aqueous')]
  test.each([
    ['three outlets, streams in another order than the routes', [outlet('w', 0, 0, 1), outlet('g', 1, 0, 0), outlet('o', 0, 1, 0)], three, ['W', 'G', 'O']],
    ['one liquid route takes oil and aqueous', [outlet('g', 1, 0, 0), outlet('l', 0, 1, 1)], [route('G', 'gas'), route('L', 'oil', 'aqueous')], ['G', 'L']],
    ['an outlet idle at the point takes the route left', [outlet('o', 0, 1, 0), outlet('w', 0, 0, 0)], [route('W', 'aqueous'), route('O', 'oil')], ['O', 'W']],
    ['a stream carrying a phase its route does not take is refused', [outlet('g', 1, 0, 0), outlet('o', 0, 1, 1), outlet('w', 0, 0, 1)], three, 'unsupported: o carries oil and aqueous, which no route of its node takes'],
    ['two streams on one route are refused', [outlet('o', 0, 1, 0), outlet('p', 0, 1, 0)], [route('O', 'oil'), route('W', 'aqueous')], 'unsupported: outlet streams o, p share a route'],
    ['two idle streams are refused', [outlet('o', 0, 0, 0), outlet('w', 0, 0, 0)], [route('O', 'oil'), route('W', 'aqueous')], 'unsupported: 2 idle outlet streams'],
    ['streams and routes that do not pair are refused', [outlet('g', 1, 0, 0)], three, 'unsupported: 1 outlet streams (g) for 3 routes'],
  ] as const)('%s', (_, outlets, routes, expected) => {
    if (typeof expected === 'string') expect(() => routeOutlets(outlets, routes)).toThrow(expected)
    else expect(routeOutlets(outlets, routes).map(item => item.to)).toEqual([...expected])
  })
  test('outlets that disagree on (p, T) are refused', () => {
    expect(() => hotReferenceState([outlet('g', 1, 0, 0), outlet('l', 0, 1, 0, 2e6)])).toThrow('outlets g and l disagree on (p, T)')
  })
  test('the phases are summed into their outlets: moles are conserved and the ion leaves by the liquid outlet', () => {
    const feed = Float64Array.from([0.3, 0.4, 0.3, 0.01])
    const split = splitToOutlets(feed, node({}, [['gas'], ['oil', 'aqueous']]))
    feed.forEach((value, c) => expect(split.moles[0]![c]! + split.moles[1]![c]!).toBeCloseTo(value, 12))
    expect([split.moles[0]![3], split.moles[1]![3]]).toEqual([0, 0.01])
    expect(split.amounts[0]! > 0 && split.amounts[1]! > 0).toBe(true)
  })
  test('splitPhases keeps oil and aqueous apart; splitToOutlets is its sum over the outlet map', () => {
    const feed = Float64Array.from([0.3, 0.4, 0.3, 0.01])
    const { kset } = node({}, [])
    const phases = splitPhases(feed, kset)
    expect(phases.phases).toEqual(['gas', 'oil', 'aqueous'])
    expect(phases.moles[2]![3]).toBe(0.01)
    const outlets = splitToOutlets(feed, node({}, [['gas'], ['oil', 'aqueous']]))
    feed.forEach((_, c) => expect(outlets.moles[1]![c]!).toBeCloseTo(phases.moles[1]![c]! + phases.moles[2]![c]!, 15))
  })
  test('a phase the split finds present that no outlet takes is refused', () => {
    expect(() => splitToOutlets(Float64Array.from([0, 1, 0, 0]), node({}, [['oil'], ['aqueous']]))).toThrow('the split finds gas present in cell [1, 1, f] and no outlet takes it')
  })
  test('an ion in the feed of a cell whose aqueous phase is held is refused', () => {
    expect(() => splitToOutlets(Float64Array.from([1, 1, 1, 0.1]), node({ held: [[0, 0], [0, 4]] }, [['gas'], ['oil', 'aqueous']]))).toThrow('component 3 has no K-value and the aqueous phase is held')
  })
})

describe('the freezing rule (W-15, D-25): below 273.15 K, aqueous β ≥ 0.005, or water ≥ 0.005 in a cell with a belowFreezingAqueous corner', () => {
  // Test double: constant ln K on a face whose first temperature interval straddles 273.15 K; c is water.
  const cold = { pressure_Pa: grid.pressure_Pa, temperature_K: [250, 300, 350] }
  const coldFamily = (tagged: boolean): TableFamily => {
    const base = family({ freezing: nodes((_, j) => (tagged && j === 0 ? 4 : 0)) })
    return { ...base, components: ['a', 'b', 'water'], nodes: { ...base.nodes, lnK: { oil: nodes(() => lnOil), aqueous: nodes(() => lnAq) } } }
  }
  const set = ['a', 'b', 'water', 'X+']
  const wet = Float64Array.from([0.3, 0.4, 0.3, 0.01])
  const damp = Float64Array.from([0.5, 0.49, 0.01, 0])
  const dry = Float64Array.from([0.5, 0.4975, 0.0025, 0])
  const run = (tagged: boolean, temperature: number, feed: Float64Array) => raises(() => splitPhases(feed, tableKSet(coldFamily(tagged), cold, set, p, temperature)))
  test('the test feeds: wet splits an aqueous phase, damp and dry do not', () => {
    const beta = (feed: Float64Array) => { const s = splitPhases(feed, tableKSet(coldFamily(false), cold, set, p, 280)); return s.amounts[2]! / feed.reduce((a, b) => a + b, 0) }
    expect(beta(wet)).toBeGreaterThan(0.005)
    expect(beta(damp)).toBeLessThan(0.005)
    expect(beta(dry)).toBeLessThan(0.005)
  })
  test.each([
    ['inside: below 273.15 K with an aqueous phase from the split', false, 260, wet, 'validity freezing-rule-not-built'],
    ['outside: the same aqueous phase above 273.15 K', false, 280, wet, 'no error'],
    ['outside: below 273.15 K, no aqueous phase, no tagged corner', false, 260, damp, 'no error'],
    ['inside: below 273.15 K, water 0.01 in a cell with a tagged corner', true, 260, damp, 'validity freezing-rule-not-built'],
    ['outside: below 273.15 K, water 0.0025 in a cell with a tagged corner', true, 260, dry, 'no error'],
    ['outside: water 0.01 in a tagged cell above 273.15 K', true, 280, damp, 'no error'],
  ] as const)('%s', (_, tagged, temperature, feed, expected) => {
    expect(run(tagged, temperature, feed)).toBe(expected)
  })
  test('the event names the rule', () => {
    expect(() => splitPhases(wet, tableKSet(coldFamily(false), cold, set, p, 260))).toThrow('freezing rule not built (W-15)')
  })
})

describe('validity events: one family, one reason id each (SE-26)', () => {
  test.each([
    ['split-not-converged', () => { throw new SplitNotConvergedError('no convergence') }],
    ['table-value-refused', () => { throw new TableValueRefused('boundary record s at x', ['a']) }],
    ['outside-table', () => tableKSet(family(), grid, components, 9e4, T)],
  ] as const)('%s is a ValidityEvent with its reason id', (reasonId, run) => {
    const error = (() => { try { run() } catch (caught) { return caught } })()
    expect(error).toBeInstanceOf(ValidityEvent)
    expect((error as ValidityEvent).reasonId).toBe(reasonId)
  })
  test('raised in a volume, an event names it and keeps its class', () => {
    const error = (() => { try { inVolume('20VA003', () => { throw new SplitNotConvergedError('no convergence') }) } catch (caught) { return caught } })()
    expect(error).toBeInstanceOf(SplitNotConvergedError)
    expect([(error as ValidityEvent).volumeId, (error as Error).message]).toEqual(['20VA003', 'validity: split-not-converged at 20VA003: no convergence'])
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
  const inputs = trainInputsAt('wells-inlet', 'plateau', table)
  test('at a node of a clean cell the set is the node\'s ln K; the component set\'s extra components are the ions', () => {
    const f = familyOfVolume(table, '20VA001')
    const [i, j] = [5, 14]
    const kset = tableKSet(f, table.layout.grid, inputs.components, table.layout.grid.pressure_Pa[i]!, table.layout.grid.temperature_K[j]!)
    expect([f.familyId, kset.phases, kset.ions.map(c => inputs.components[c])]).toEqual(['well-fluid', ['gas', 'oil', 'aqueous'], ['Na+', 'Cl-']])
    f.components.forEach((name, t) => expect(Math.log(kset.K[1]![inputs.components.indexOf(name)]!)).toBeCloseTo(f.nodes.lnK.oil[i]![j]![t]!, 12))
  })
  test('20VA001 at its hot reference splits its hot-reference feed with every outlet present and the salt in the water', () => {
    const outlets = inputs.streams.filter(s => s.tag === '20VA001' && s.streamId !== 'wells-inlet')
    const state = hotReferenceState(outlets)
    const kset = tableKSet(familyOfVolume(table, '20VA001'), table.layout.grid, inputs.components, state.pressure_Pa, state.temperature_K)
    const feed = new Float64Array(inputs.components.length)
    for (const s of outlets) s.moleFraction_mol_per_mol.forEach((x, c) => { feed[c]! += x * molarFlowOf(s.massFlow_kg_per_s, s.moleFraction_mol_per_mol, inputs.molarMass_kg_per_mol) })
    const split = splitToOutlets(feed, { volumeId: '20VA001', kset, outletPhases: [['gas'], ['oil'], ['aqueous']] })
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
