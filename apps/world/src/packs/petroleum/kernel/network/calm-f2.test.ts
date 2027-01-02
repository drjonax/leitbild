// TRIAL (`trialLongStep`): what ends a calm stretch on the two platforms.
import { describe, expect, test } from 'bun:test'
import { standingOf } from './calm-f2.ts'
import { carlGustaf, cgArming, close, press, silvia, silviaArming } from './subsystem-f2-operator.fixture.test.ts'

const quiet = { ...silviaArming, commands: [] }
describe('standingOf: a long step ends where the operator would see something happen', () => {
  test('nothing sent and nothing tripped: it stands still while the loops work', () => {
    const s = silvia(quiet); s.go(5)
    const before = standingOf(s.part)
    s.go(5)
    expect(standingOf(s.part)).toEqual(before)
    expect(before.moving).toBe(false)
  })
  test('a command, a fault and an acknowledgement show as soon as they are sent, before the scan they act at', () => {
    const s = silvia(quiet); s.go(5)
    const at = [standingOf(s.part).state], note = () => { at.push(standingOf(s.part).state) }
    s.send('OP01.S.20LIC5001', { kind: 'set-point', value: 0.86 }); note(); s.go(); note()
    s.part.fault!({ tag: 'OP01.S.20XV5002', fault: 'stuck' }); note(); s.go(); note()
    s.send('OP01.S.HS.PSD-manual-silvia-cr', press); note(); s.go(); note()
    s.part.acknowledge!('OP01.S.ALM.PSD', 'c1'); note()
    for (let i = 1; i < at.length; i++) expect(at[i]).not.toBe(at[i - 1])
  })
  test('a valve is on its way until it has arrived', () => {
    const cg = carlGustaf(cgArming); cg.go(5)
    expect(standingOf(cg.part).moving).toBe(false)
    cg.part.write('OP01.CG.13XV0003-P01', close); cg.go(2)
    expect(standingOf(cg.part).moving).toBe(true)
    cg.go(600)
    expect(standingOf(cg.part).moving).toBe(false)
  })
})
