// Boundary tests of kernel/properties: frozen K-set, online split, molar masses.
import { describe, expect, test } from 'bun:test'
import { frozenKSet } from './k-set.ts'
import { molarFlowOf, molarMasses, molarMassesAtPin } from './molar-mass.ts'
import { splitOnline } from './split.ts'

// Hand case: two phases over three components plus one carried ion (index 3), compositions chosen by the test.
const gas = { outletId: 'g', gas: true, moleFraction: [0.8, 0.15, 0.05, 0] }
const liquid = { outletId: 'l', gas: false, moleFraction: [0.1, 0.3, 0.5, 0.1] }

describe('frozen K-set and online split', () => {
  test('a feed mixed from the reference phases splits back into them', () => {
    const kset = frozenKSet([gas, liquid])
    expect([...kset.carried]).toEqual([[3, 1]])
    for (const [a, b] of [[0.7, 0.3], [0.2, 0.8], [0.5, 0.5]] as const) {
      const feed = Float64Array.from(gas.moleFraction, (x, i) => a * x + b * liquid.moleFraction[i]!)
      const split = splitOnline(feed, kset)
      expect(split.amounts[0]!).toBeCloseTo(a, 9)
      expect(split.amounts[1]!).toBeCloseTo(b, 9)
    }
  })
  test('a feed outside the two-phase region leaves by one phase only', () => {
    const split = splitOnline(Float64Array.from([1, 0, 0, 0]), frozenKSet([gas, liquid]))
    expect(split.amounts[1]!).toBeLessThanOrEqual(0)
    expect([...split.moles[0]!]).toEqual([1, 0, 0, 0])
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
  ] as const)('%s', (_, components, expected) => {
    const twice = expected === 'component a has 2' ? [...defined, defined[0]!] : defined
    if (typeof expected === 'string') expect(() => molarMasses(components, twice, pseudo)).toThrow(expected)
    else expect([...molarMasses(components, twice, pseudo)]).toEqual([...expected])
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
