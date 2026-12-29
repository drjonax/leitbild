// The lower limit of the phase split (RC-14 row 11): the saved splits of both stops, what is left out stays in the
// balance, the choice held through a step, and the test step.
import { describe, expect, test } from 'bun:test'
import { splitPhases } from './node-split.ts'
import { splitOnline } from './split.ts'
import type { StateKSet } from './k-table.ts'
import { assertAmounts, bringBack, createLeftOutLog, decideTraces, leftOutOf, substanceSteps, traceRule } from './traces.ts'
import { ValidityEvent } from './validity.ts'
import saved from './traces.saved.json'

const sum = (v: ArrayLike<number>) => Array.from(v).reduce((a, b) => a + b, 0)
const ksetOf = (s: Pick<typeof saved.dryCell, 'ref' | 'ids' | 'K'> & { readonly carried: ReadonlyArray<ReadonlyArray<number>> }): StateKSet => ({
  phases: s.ids, outletIds: s.ids, reference: s.ref, K: s.K.map(row => Float64Array.from(row)), carried: new Map(s.carried as Array<[number, number]>), ions: [20, 21],
  temperature_K: 300, cell: [0, 0], familyId: 'saved', belowFreezingAqueousCorner: false, water: 17,
} as unknown as StateKSet)

describe('the splits saved at the two stops', () => {
  for (const s of saved.splits) test(`${s.name}: settles, and every mole stays, sign included`, () => {
    const feed = Float64Array.from(s.feed), kset = ksetOf(s), split = splitPhases(feed, kset)
    expect(split.iterations).toBeLessThan(40)
    for (let i = 0; i < feed.length; i++) expect(Math.abs(sum(split.moles.map(m => m[i]!)) - feed[i]!)).toBeLessThanOrEqual(1e-14 * Math.abs(feed[i]!) + 1e-28)
    expect(Math.abs(sum(split.amounts.filter(a => a > 0)) / sum(feed) - 1)).toBeLessThan(1e-14) // a negative amount marks an absent phase
  })
  // Both stops stalled in the line search at the converged point (split.ts, the rounding of t_i); with that bound the whole
  // feed settles too, and leaving the traces out moves the oil by about 1e-11 mol per mol (rows-trial.md row 11).
  for (const s of saved.splits) test(`${s.name}: the traces left out move no phase by more than 1e-10 of the feed`, () => {
    const feed = Float64Array.from(s.feed), whole = splitOnline(feed, { ...ksetOf(s), carried: new Map() }), split = splitPhases(feed, ksetOf(s))
    for (let j = 0; j < 3; j++) expect(Math.abs(Math.max(whole.amounts[j]!, 0) - Math.max(split.amounts[j]!, 0)) / sum(feed)).toBeLessThan(1e-10)
  })
})

// RC-14 rf1's third stop: the line's last cell has just lost its water phase and holds salt of about 1e-25 of its moles.
describe('salt where there is no water phase (owner, 28 Dec 2026)', () => {
  const kset = ksetOf(saved.dryCell), n = sum(saved.dryCell.feed)
  const withSalt = (na: number, cl: number) => { const feed = Float64Array.from(saved.dryCell.feed); feed[20] = na * n; feed[21] = cl * n; return feed }
  const water = saved.dryCell.ids.indexOf('aqueous'), gas = saved.dryCell.ids.indexOf('gas')
  for (const [name, na, cl] of [['as saved', -3.4e-26, -1.9e-25], ['positive', 3.4e-26, 1.9e-25], ['one of each', 3.4e-26, -1.9e-25], ['just below the limit', 4e-15, 5e-15]] as const) test(`${name}: with the largest phase, sign included`, () => {
    const feed = withSalt(na, cl), split = splitPhases(feed, kset)
    expect(split.amounts[water]!).toBeLessThanOrEqual(0)
    for (const i of [20, 21]) { expect(split.moles[gas]![i]).toBe(feed[i]!); expect(sum(split.moles.map(m => m[i]!))).toBe(feed[i]!) }
  })
  test('above the limit it still refuses, both ions counted together', () => {
    expect(() => splitPhases(withSalt(6e-15, 6e-15), kset)).toThrow('ion with no aqueous phase')
    expect(() => splitPhases(withSalt(1e-9, 1e-9), kset)).toThrow('ion with no aqueous phase')
  })
  test('with a water phase a trace of salt stays in it, and moves no other phase', () => {
    const fresh = withSalt(0, 0), wet = withSalt(1e-16, 1e-16); fresh[17] = 0.02 * n; wet[17] = 0.02 * n
    const split = splitPhases(wet, kset), base = splitPhases(fresh, kset)
    expect(base.amounts[water]!).toBeGreaterThan(0)
    for (const i of [20, 21]) expect(split.moles[water]![i]).toBe(wet[i]!)
    split.amounts.forEach((v, j) => { if (j !== water) expect(v).toBe(base.amounts[j]!) })
  })
  test('the log counts it in the dry volumes only', () => {
    const y = withSalt(3e-26, 0), slice = { key: {}, volumeId: 'cell', at: 0, nc: 22 }, log = createLeftOutLog()
    decideTraces([slice], y); log.add([slice], y); log.add([slice], y, new Set(['other']))
    expect(log.report().substances.filter(s => s.component === 'Na+')).toEqual([])
    log.add([slice], y, new Set(['cell']))
    expect(log.report().substances.find(s => s.component === 'Na+')?.count).toBe(1)
  })
})

describe('the choice at a step', () => {
  const key = {}, slice = { key, volumeId: 'v', at: 1, nc: 22 }
  const y = new Float64Array(24)
  const at = (i: number) => slice.at + i
  y[at(2)] = 100; y[at(16)] = 5e-13; y[at(19)] = -3e-15; y[at(20)] = 1e-20; y[at(15)] = 1e-9
  test('small, zero and negative amounts are out by size; ions never', () => {
    expect(decideTraces([slice], y)).toBe(true)
    const out = leftOutOf(key)!
    expect([out[2], out[15], out[16], out[19], out[18], out[20], out[21]]).toEqual([0, 0, 1, 1, 1, 0, 0])
    expect(decideTraces([slice], y)).toBe(false)
    expect(leftOutOf(key)).toBe(out)
  })
  test('between the limit and ten limits it waits for the next step; above, the step is repeated with it in', () => {
    const next = Float64Array.from(y); next[at(16)] = 5e-12
    expect(bringBack([slice], next)).toBe(0)
    next[at(16)] = 5e-11
    expect(bringBack([slice], next)).toBe(1)
    expect(leftOutOf(key)![16]).toBe(0)
    decideTraces([slice], y)
  })
  test('a share below minus the limit stops with an event at its volume', () => {
    assertAmounts([slice], y)
    const bad = Float64Array.from(y); bad[at(19)] = -2e-12
    let raised: unknown
    try { assertAmounts([slice], bad) } catch (error) { raised = error }
    expect(raised).toBeInstanceOf(ValidityEvent)
    expect(raised).toMatchObject({ reasonId: 'negative-amount', volumeId: 'v' })
  })
  test('the test step: a tenth of the own content at most, never below a tenth of the limit; a left-out one keeps the base', () => {
    const step = substanceSteps([slice], y, () => 1e-6), n = 100 + 1e-9
    expect(step(at(2))).toBe(1e-6)
    expect(step(at(15))).toBeCloseTo(1e-10, 20)
    expect(step(at(16))).toBe(1e-6)
    expect(step(0)).toBe(1e-6)
    const later = Float64Array.from(y); later[at(15)] = 0
    expect(substanceSteps([slice], later, () => 1e-6)(at(15)) / (0.1 * traceRule().limit * n)).toBeCloseTo(1, 6)
  })
  test('the log: non-zero amounts only, the largest share with its sign', () => {
    const log = createLeftOutLog(); log.add([slice], y); log.add([slice], y)
    const report = log.report()
    expect(report.substances.map(s => [s.component, s.count])).toEqual([['PC8_PC', 2], ['TEG', 2]])
    expect(report.substances[1]!.largestShare).toBeLessThan(0)
  })
})

describe('a phase that has almost run out (RC-14 rf1, the stop at 286.75 s)', () => {
  const c = saved.dryingCell, kset = ksetOf(c), out = Uint8Array.from(c.leftOut), gas = c.ids.indexOf('gas'), oil = c.ids.indexOf('oil')
  // The oil by itself: with the water phase absent, β_oil is the root of Σ z (K − 1) / (1 + β (K − 1)), found by halving.
  const byHalving = (feed: ReadonlyArray<number>) => {
    const inSplit = feed.map((n, i) => (out[i] === 1 || i >= 20 ? 0 : n)), total = sum(inSplit)
    const at = (b: number) => sum(inSplit.map((n, i) => { const k = c.K[oil]![i]! / c.K[gas]![i]! - 1; return n > 0 ? n / total * k / (1 + b * k) : 0 }))
    let lo = 0, hi = 1e-6
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (at(mid) > 0) lo = mid; else hi = mid }
    return lo * total
  }
  const amount = (feed: ReadonlyArray<number>) => splitPhases(Float64Array.from(feed), kset, out).amounts[oil]!
  test('both tests of the page rule met: the small oil phase is right too', () => {
    for (const feed of c.feeds) { const right = byHalving(feed); expect(Math.abs(amount(feed) / right - 1)).toBeLessThan(1e-7); expect(right / sum(feed)).toBeLessThan(2e-11) }
  })
  test('it moves evenly between the two states the solver went back and forth between', () => {
    const [a, b] = c.feeds as [number[], number[]], steps = Array.from({ length: 21 }, (_, k) => amount(a.map((v, i) => v + (k / 20) * (b[i]! - v))))
    const moves = steps.slice(1).map((v, k) => v - steps[k]!)
    expect(Math.max(...moves) - Math.min(...moves)).toBeLessThan(1e-2 * Math.abs(sum(moves) / moves.length))
  })
})

describe('which phase leaves when several amounts are negative (the page: the most negative, one a round)', () => {
  const z = [0.4122117862162235, 0.8751324433251901, 0.5181717502503524]
  const K = [[1, 1, 1], [3.851453764123137, 21.384843736123564, 0.2847324775601612], [5.573803737838614, 0.06921987609433038, 0.11958855713156014]]
  test('gas −0.71 and water −2.6: water leaves, and gas and oil are what is there', () => {
    const split = splitOnline(Float64Array.from(z), { outletIds: ['gas', 'oil', 'aqueous'], reference: 0, K: K.map(row => Float64Array.from(row)), carried: new Map() })
    expect([...split.amounts].map(Math.sign)).toEqual([1, 1, -1])
    // Σ x K of the phase that left is at most 1: dropping the gas first gave 1.09.
    const x = split.moles[0]!.map(v => v / split.amounts[0]!)
    expect(sum(x.map((v, i) => v * K[2]![i]!))).toBeLessThanOrEqual(1 + 1e-9)
  })
})

describe('the first drops of water at 20VA004 (a set point of 20LIC5001, a drift of 20LT5001)', () => {
  // The water stream by itself, on its own family face: 3e-4 to 1e-2 mol/s of almost pure water. The oil's negative amount
  // is set by 7e-10 of the heaviest oil, K 6e7 against the water: β_aq = 1 + 3e-11, which one double holds to 7e-6 of it.
  test.each(saved.firstWater)('$name: water alone, the oil at the amount of the page\'s solver', s => {
    const feed = Float64Array.from(s.feed), split = splitPhases(feed, ksetOf(s)), [gas, oil, aqueous] = split.amounts
    expect(aqueous! / sum(feed)).toBeCloseTo(1, 12)
    expect(split.moles.map(m => sum(m) > 0)).toEqual([false, false, true])
    expect(oil! / sum(feed)).toBeLessThan(0)
    expect(gas! / sum(feed)).toBeLessThan(0)
    expect(split.iterations).toBeLessThan(80)
  })
  test('the two phases by themselves: the oil at −3.1558e-11, as receipt:phase-split-solver-s4\'s solver gives it', () => {
    const [s] = saved.firstWater, [, oilK, waterK] = s!.K as [number[], number[], number[]]
    const split = splitOnline(Float64Array.from(s!.feed), { outletIds: ['oil', 'aqueous'], reference: 0, K: [oilK.map(k => (k > 0 ? 1 : 0)), waterK.map((k, i) => (k > 0 ? k / oilK[i]! : 0))].map(row => Float64Array.from(row)), carried: new Map() })
    expect(split.amounts[0]! / sum(s!.feed) / -3.15575667e-11).toBeCloseTo(1, 5)
  })
})
