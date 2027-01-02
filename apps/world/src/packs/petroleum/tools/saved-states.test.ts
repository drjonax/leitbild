// Saved states (owner, 28 Dec 2026): when they are written, that a file gives the state back, and that a continued or
// shortened run is told apart. Same result as an unbroken run: shown on RC-14 itself (trial/README.md), too long for here.
import { expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rc14Saved } from '../kernel/case/rc14.ts'
import { rc14Testing, readState, stateSaver } from './saved-states.ts'

test('a state every 100 s, and at the end the last scan and one 10 to 20 s earlier', () => {
  const folder = mkdtempSync(join(tmpdir(), 'states-'))
  try {
    const saver = stateSaver(folder, 100)
    for (let k = 1; k <= 2473; k++) saver.scan(k * 0.1, { field: { time_s: k * 0.1, y: Float64Array.of(k, Number.NaN), parts: { a: new Map([['x', undefined]]) } }, case: { k } } as unknown as Rc14Saved)
    saver.end()
    expect(readdirSync(folder).sort()).toEqual(['state-100.0.bin', 'state-200.0.bin', 'state-230.0-before-end.bin', 'state-247.3-end.bin'])
    const back = readState(join(folder, 'state-247.3-end.bin'))
    expect(back.field.y instanceof Float64Array).toBe(true)
    expect([...back.field.y]).toEqual([2473, Number.NaN])
    expect(back.field.parts.a).toEqual(new Map([['x', undefined]]))
  } finally { rmSync(folder, { recursive: true }) }
})
test('no option: an ordinary run, with nothing for testing', () => expect(rc14Testing(() => undefined)).toBeUndefined())
