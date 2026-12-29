// The travel and feedback conflicts of one valve, on the page's times (op01-scd) and its own strokes.
import { describe, expect, test } from 'bun:test'
import { op01Scd } from '../../blocks/op01-scd.ts'
import { onOffValveOf } from '../equipment/on-off-valve.ts'
import { supervise, supervisedOrder, supervisionAtRest, supervisionReset, type ValveSupervision } from './valve-conflict.ts'

const valve = onOffValveOf('20XV1004'), delay = op01Scd.get('conflictAlarmTimeDelay_s'), travel = op01Scd.get('travelTimeFactor_fraction') * valve.strokeTimeClose_s, scan = 0.1
/** Scans on the grid from `from_s` to `to_s` with the switches as `at` says; the instants at which each conflict came in. */
const go = (s: ValveSupervision, from_s: number, to_s: number, at: (t_s: number) => 'open' | 'closed' | 'between') => {
  const came = new Map<string, number>()
  for (let k = Math.round(from_s / scan); k <= Math.round(to_s / scan); k++) { s = supervise(s, valve, at(k * scan), k * scan); for (const kind of s.raised) if (!came.has(kind)) came.set(kind, k * scan) }
  return { s, came }
}

describe('the conflicts of an on/off valve', () => {
  test('the page\'s travel time for this valve is its instance\'s', () => {
    expect(op01Scd.get('instances').find(i => i.tag === '20XV1004')).toMatchObject({ travelTimeClose_s: travel })
  })
  test('an order carried out in time gives none, and the same order again doesn\'t start the time anew', () => {
    const ordered = supervisedOrder(supervisionAtRest('open'), 'closed', 1)
    expect(go(ordered, 1, 100, t => (t < 1 + valve.strokeTimeClose_s ? 'between' : 'closed')).s.raised).toEqual([])
    expect(supervisedOrder(ordered, 'closed', 5)).toBe(ordered)
  })
  test('an end not made comes in as a travel conflict after its travel time and the delay, and stays until the reset', () => {
    const { s, came } = go(supervisedOrder(supervisionAtRest('open'), 'closed', 1), 1, 60, () => 'between')
    expect([...came.keys()]).toEqual(['travel']); expect(came.get('travel')! - 1).toBeCloseTo(travel + delay + scan, 6)
    const there = go(s, 60, 70, () => 'closed').s
    expect(there.raised).toEqual(['travel']); expect(go(supervisionReset(there), 70, 100, () => 'closed').s.raised).toEqual([])
    expect(go(supervisionReset(s), 60, 60 + delay, () => 'between').came.get('travel')).toBeCloseTo(60 + delay, 6) // still not there: in again
  })
  test('a confirmed end lost without an order comes in as a feedback conflict after the delay, and not as a travel conflict', () => {
    const { s, came } = go(supervisionAtRest('open'), 0, 60, t => (t < 10 ? 'open' : t < 20 ? 'between' : 'closed'))
    expect([...came]).toEqual([['feedback', 10 + delay]])
    expect(go(s, 60, 70, () => 'open').s.raised).toEqual(['feedback'])
  })
  test('back at its end before the delay is out: a lost end still stands, for the page latches it at once', () => {
    expect(go(supervisionAtRest('open'), 0, 20, t => (t < 10 || t > 10.5 ? 'open' : 'between')).s.raised).toEqual(['feedback'])
  })
})
