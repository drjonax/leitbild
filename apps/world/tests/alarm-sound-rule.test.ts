import { describe, expect, test } from 'bun:test'
import { alertStateSchema, type AlertState, type Priority } from '../src/core/model/alerts.ts'
import type { ObjectId, PackId } from '../src/core/model/ids.ts'
import type { IsoTimestamp } from '../src/core/model/time.ts'
import { ANNUNCIATION_WAIT_MS, audible, mayBeAudible, occurrenceKey, returnedOccurrences, ringingBack, type AnnunciatedFact } from '../src/features/displays/alerts/audible.ts'
import { alertRows, type AlertObject, type AlertRow } from '../src/features/displays/alerts/rows.ts'

// What a Run's alarms sound (features/displays/alerts/audible.ts): news sounds at its worst priority until it is
// acknowledged, expected alarms and quiet ones never sound, and a return to normal rings back once.

const severityOf: Readonly<Record<Priority, AlertState['severity']>> = {
  none: 'info', notice: 'info', caution: 'warning', warning: 'warning', alarm: 'critical', emergency: 'critical',
}
const at = (seconds: number) => new Date(Date.UTC(2026, 6, 12, 4, 0, seconds)).toISOString() as IsoTimestamp
const alert = (id: string, priority: Priority | null, facets: Partial<AlertState> = {}): AlertState => alertStateSchema.parse({
  id, kind: 'test', severity: priority === null ? 'critical' : severityOf[priority], message: `${id} message`,
  raisedAt: at(0), acknowledged: false, clock: 'simulation', ...(priority === null ? {} : { priority }), ...facets,
})
const rowsOf = (...alerts: ReadonlyArray<AlertState>): ReadonlyArray<AlertRow> =>
  alertRows([{ id: 'plant:unit-1' as ObjectId, packId: 'plant' as PackId, lifecycle: 'active', alerts } satisfies AlertObject], () => ({ label: 'Unit 1', categoryId: 'unit' }))
/** The sample's word on every row: none expected unless named. */
const facts = (rows: ReadonlyArray<AlertRow>, expected: ReadonlyArray<string> = []): ReadonlyMap<string, AnnunciatedFact> =>
  new Map(rows.map(row => [row.key, { raisedAt: row.alert.raisedAt, expected: expected.includes(row.alert.id) }]))
const answered = (rows: ReadonlyArray<AlertRow>, expected: ReadonlyArray<string> = []) =>
  audible({ rows, annunciated: facts(rows, expected), firstSeenMs: new Map(), nowMs: 0 })

describe('what sounds', () => {
  test('unacknowledged news sounds at its worst priority; acknowledging the last of it ends the sound', () => {
    expect(answered(rowsOf(alert('a', 'caution'))).tone).toBe('caution')
    expect(answered(rowsOf(alert('a', 'caution'), alert('b', 'warning'))).tone).toBe('warning')
    expect(answered(rowsOf(alert('a', 'caution'), alert('b', 'alarm'), alert('c', 'warning')))).toMatchObject({ tone: 'alarm', sounding: 3 })
    expect(answered(rowsOf(alert('b', 'alarm', { acknowledged: true }), alert('a', 'caution'))).tone).toBe('caution')
    expect(answered(rowsOf(alert('a', 'alarm', { acknowledged: true, acknowledgedBy: 'person' }))).tone).toBeNull()
  })

  test('an emergency sounds the alarm pattern; a first-out sounds at its own priority', () => {
    expect(answered(rowsOf(alert('e', 'emergency'))).tone).toBe('alarm')
    expect(answered(rowsOf(alert('t', 'alarm', { firstOut: { group: 'rx-trip', rank: 1 } }))).tone).toBe('alarm')
  })

  test('a notice, an alert without a declared priority, a standing alarm and an advisory are silent', () => {
    expect(answered(rowsOf(alert('n', 'notice'), alert('u', null), alert('s', 'alarm', { acknowledged: true, standing: true }), alert('v', 'warning', { advisory: true }))).tone).toBeNull()
  })

  test('an alarm expected after a first-out is silent while its window lasts, and sounds once the sample calls it news again', () => {
    const rows = rowsOf(alert('trip', 'alarm', { firstOut: { group: 'rx-trip', rank: 1 }, acknowledged: true }), alert('sg-low', 'warning'))
    expect(answered(rows, ['sg-low']).tone).toBeNull()
    expect(answered(rows).tone).toBe('warning')
  })

  test('a row the sample has not answered for waits for it, then sounds regardless', () => {
    const rows = rowsOf(alert('a', 'alarm'))
    const seen = new Map([[occurrenceKey(rows[0]!), 1_000]])
    expect(audible({ rows, annunciated: new Map(), firstSeenMs: seen, nowMs: 1_000 })).toMatchObject({ tone: null, waiting: [occurrenceKey(rows[0]!)] })
    expect(audible({ rows, annunciated: new Map(), firstSeenMs: seen, nowMs: 1_000 + ANNUNCIATION_WAIT_MS }).tone).toBe('alarm')
    // A word on an earlier occurrence of the same alert says nothing about this one.
    const earlier = new Map([[rows[0]!.key, { raisedAt: at(-30), expected: true }]])
    expect(audible({ rows, annunciated: earlier, firstSeenMs: seen, nowMs: 1_000 }).waiting).toHaveLength(1)
  })
})

describe('ring-back', () => {
  test('a return to normal unacknowledged rings back once; an expected one, a quiet one and one already counted do not', () => {
    const rows = rowsOf(alert('a', 'warning', { returned: true }), alert('x', 'warning', { returned: true }), alert('n', 'notice', { returned: true }))
    const words = facts(rows, ['x'])
    expect(ringingBack(rows, new Set(), words)).toEqual([occurrenceKey(rows[0]!)])
    expect(ringingBack(rows, returnedOccurrences(rows), words)).toEqual([])
    expect(answered(rows).tone).toBeNull()
  })
})

describe('when a page reads the annunciated sample', () => {
  test('while anything may sound or ring back, and not for acknowledged or quiet alerts alone', () => {
    expect(mayBeAudible(rowsOf(alert('a', 'caution')), new Map())).toBe(true)
    expect(mayBeAudible(rowsOf(alert('a', 'caution', { returned: true })), new Map())).toBe(true)
    expect(mayBeAudible(rowsOf(alert('a', 'alarm', { acknowledged: true }), alert('n', 'notice'), alert('v', 'warning', { advisory: true })), new Map())).toBe(false)
  })

  test('until it has called each such occurrence news: one it calls expected is read again until its window runs out', () => {
    const rows = rowsOf(alert('a', 'caution'), alert('b', 'warning', { returned: true }))
    expect(mayBeAudible(rows, facts(rows))).toBe(false)
    expect(mayBeAudible(rows, facts(rows, ['a']))).toBe(true)
    expect(mayBeAudible(rows, facts(rows.slice(0, 1)))).toBe(true)
    // Its word on an earlier occurrence of an alert says nothing about this one.
    expect(mayBeAudible(rows, new Map([...facts(rows), [rows[0]!.key, { raisedAt: at(-30), expected: false }]]))).toBe(true)
  })
})
