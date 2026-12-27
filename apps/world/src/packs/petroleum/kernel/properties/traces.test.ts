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
const ksetOf = (s: typeof saved.splits[number]): StateKSet => ({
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
