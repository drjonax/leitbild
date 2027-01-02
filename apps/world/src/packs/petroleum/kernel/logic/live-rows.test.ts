import { describe, expect, test } from 'bun:test'
import { liveAlarmsAtPin, silviaNodeSources } from './inputs.ts'
import { liveRows, splitField, splitIds } from './live-rows.ts'

const old = { fence: 'op01-x', rows: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] }
const at = (id: string) => `op01-x#rows[id=${id}]`

describe('rows in force', () => {
  test.each([
    ['a later row replaces the older one, under its own id or another', [{ id: 'a', v: 3, replaces: at('a') }, { id: 'c', replaces: [at('b')] }], [{ id: 'a', v: 3 }, { id: 'c' }]],
    ['a field the successor does not carry stays absent', [{ id: 'a', replaces: at('a') }], [{ id: 'b', v: 2 }, { id: 'a' }]],
  ])('%s', (_, rows, expected) => {
    expect(liveRows<object>([old, { fence: 'op01-y', rows }], 'rows', 'id').map(({ replaces: __, ...row }: { replaces?: unknown }) => row)).toEqual(expected)
  })
  test.each([
    ['a reference that finds no row', [{ id: 'c', replaces: at('z') }], 'names no row'],
    ['a row replaced twice', [{ id: 'c', replaces: at('a') }, { id: 'd', replaces: at('a') }], 'replaced by both'],
    ['two rows in force under one id', [{ id: 'a', v: 9 }], 'two rows in force'],
  ])('refused: %s', (_, rows, message) => {
    expect(() => liveRows([old, { fence: 'op01-y', rows }], 'rows', 'id')).toThrow(message)
  })
  test('the alarms at the pin: every reference resolves and the HP level alarms read the control transmitter', () => {
    const live = liveAlarmsAtPin()
    expect(live.length).toBeGreaterThan(1000)
    expect(live.filter(row => row.alarmId === 'OP01.S.ALM.20VA001-LAH').map(row => row.tag)).toEqual(['20LT1003'])
  })
})

describe('split elements', () => {
  test('Silvia nodes include the HIPPS node of its own', () => expect(splitIds(silviaNodeSources(), 'nodeId')).toContain('OP01.S.NODE.HIPPS-1'))
  test('refused: a field no part carries, and one that differs', () => {
    expect(() => splitField([old], 'id', 'a', 'w')).toThrow('absent')
    expect(() => splitField([old, { fence: 'op01-y', rows: [{ id: 'a', v: 9 }] }], 'id', 'a', 'v')).toThrow('different')
  })
})
