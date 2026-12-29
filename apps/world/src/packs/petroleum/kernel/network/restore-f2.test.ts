// Save and restore on F2 (RC-45): a platform with its controllers, latches, alarms, faults and waiting commands goes on
// from a saved state as the one that was never stopped; the field and the Run's store refuse a state that doesn't fit.
// The whole field against an unbroken run takes minutes: `tools/restore-check.ts`.
import { describe, expect, test } from 'bun:test'
import { createCheckpointStore } from '../../runtime/checkpoint.ts'
import type { ConnectedField, F2RestorePoint } from './field.ts'
import { carlGustaf, cgArming, close, press, silvia, silviaArming, stack } from './subsystem-f2-operator.fixture.test.ts'

/** The process values agree to the flash's rounding (its warm starts are the field's to restore); the logic exactly. */
const same = (a: { truth: () => unknown }, b: { truth: () => unknown }) => {
  const rounded = (x: unknown) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'number' ? Number(v.toPrecision(9)) : v)))
  expect(rounded(b.truth())).toEqual(rounded(a.truth()))
}
const quiet = { ...silviaArming, commands: [] }
describe('a platform saved and restored', () => {
  test('Silvia: a loop in manual, a valve closed by hand, a biased transmitter, a stuck valve, a PSD and an order still waiting', () => {
    const a = silvia(quiet), b = silvia(quiet)
    a.go(3); a.send('OP01.S.20LIC5002', { kind: 'mode', mode: 'manual', output: 0.3 }); a.send('OP01.S.20LIC5001', { kind: 'set-point', value: 0.86 })
    a.part.fault!({ tag: 'OP01.S.20LT5001', fault: 'drift', size: 2.8e-5 }); a.part.fault!({ tag: 'OP01.S.20XV5002', fault: 'stuck' })
    a.go(5); a.send('OP01.S.HS.PSD-manual-silvia-cr', press); a.go(12)
    a.part.acknowledge!('OP01.S.ALM.PSD', 'c1')
    b.resume(a.pause())
    same(a.part, b.part)
    for (const s of [a, b]) s.go(60)
    same(a.part, b.part)
    expect(b.part.truth().alarms.find(x => x.alarmId === 'OP01.S.ALM.PSD')?.phase).toBe('activeAcknowledged')
    expect([b.seen('OP01.S.20XV5001'), b.seen('OP01.S.20XV5002')]).toMatchObject([{ travel_fraction: 0 }, { travel_fraction: 1, command: 'closed' }])
  })
  test('Carl-Gustaf: a choke on its way to a new set point, a closed wing and a line trip', () => {
    const a = carlGustaf(cgArming), b = carlGustaf(cgArming)
    a.go(2); a.part.write('OP01.CG.13HIC0004-P02', { kind: 'set-point', value: 0.3 }); a.part.write('OP01.CG.13XV0003-P01', close); a.go(50)
    a.line.now = b.line.now = stack.tripHighPressure_Pa!; a.go()
    b.resume(a.pause())
    for (const cg of [a, b]) cg.go(400)
    same(a.part, b.part)
    expect(b.part.truth().shutdowns!.map(l => l.tag)).toContain('OP01.CG.LB.PSD')
  })
  test('a state with shutdown logic in a platform without it is refused', () => {
    const a = silvia(quiet), b = silvia()
    a.go(2); expect(() => b.resume(a.pause())).toThrow('shutdown logic')
  })
})

describe('the Run\'s store', () => {
  const point = { kind: 'petroleum.f2-restore-point', version: 1, inputs: 'x', alarmIds: [], arming: undefined, state: { y: Float64Array.of(1, Number.NaN), parts: { a: new Map([['k', undefined]]) } } } as unknown as F2RestorePoint
  const stored = async () => { let held: unknown; const store = createCheckpointStore({ load: async () => JSON.parse(JSON.stringify(held ?? null)), save: async s => { held = s } }); await store.save({ restorePoint: () => point, time_s: () => 12 } as unknown as ConnectedField, ['s', 'cg', 'line']); return store }
  test('gives a connected field\'s point back through JSON', async () => {
    const back = (await (await stored()).load(['cg', 'line', 's'])) as F2RestorePoint
    expect([back.kind, [...back.state.y], back.state.parts.a, 'arming' in back]).toEqual([point.kind, [1, Number.NaN], new Map([['k', undefined]]), true])
  })
  test('refuses it for a Run with other objects', async () => { const store = await stored(); await expect(store.load(['cg', 's'])).rejects.toThrow('Create a new run') })
})
