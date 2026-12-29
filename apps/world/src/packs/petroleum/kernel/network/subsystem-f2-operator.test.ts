// The operator's side of an F2 platform at its boundary (`scan`, `acknowledge`, `write`, `truth`), on Carl-Gustaf with
// two producers at rf1 and a line pressure the test sets, and on Silvia at its start.
import { describe, expect, test } from 'bun:test'
import type { SafetyArming } from '../logic/safety-node.ts'
import type { WriteCommand } from './subsystem.ts'
import type { F2Platform } from './subsystem-f2.ts'
import { carlGustaf, cgArming, close, open, press, reset, silvia, silviaArming, stack, wells } from './subsystem-f2-operator.fixture.test.ts'

describe('alarms of a running platform', () => {
  test('without safety nodes the line\'s high pressure is announced, acknowledged at the next scan, and returns', () => {
    const cg = carlGustaf(), id = 'OP01.CG.ALM.rf1-multiphase-pipeline-PAH'
    expect(cg.go(2)).toEqual([])
    cg.line.now = stack.alarmHighPressure_Pa!
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH annunciated'])
    expect([cg.part.acknowledge!(id, 'c1'), cg.part.acknowledge!(id)]).toMatchObject([{ ok: true }, { ok: false, reasonId: 'not-unacknowledged' }])
    expect(cg.alarm('rf1-multiphase-pipeline-PAH').phase).toBe('activeUnacknowledged')
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH acknowledged'])
    expect(cg.events.at(-1)).toMatchObject({ causationId: 'c1', phase: 'activeAcknowledged' })
    cg.line.now = 0.9 * stack.alarmHighPressure_Pa!
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH returned'])
    expect(cg.part.acknowledge!('OP01.S.ALM.PSD')).toMatchObject({ ok: false, reasonId: 'unknown-alarm' })
  })
  test('a trip: the trip\'s alarm and the PSD\'s come in at the scan the node latches, in that order of cause, with the first-out', () => {
    const cg = carlGustaf(cgArming)
    cg.go(3); cg.line.now = stack.tripHighPressure_Pa!
    expect(cg.go().sort()).toEqual(['PSD annunciated', 'line-PAHH annunciated', 'rf1-multiphase-pipeline-PAH annunciated'])
    expect(cg.alarm('PSD').firstOutCauseIds).toEqual(['cg-line-PAHH'])
  })
})

describe('the operator\'s commands on Carl-Gustaf', () => {
  test('a wing valve closed by hand shuts its well in and opened again lets it flow; a tripped one is held', () => {
    const cg = carlGustaf(cgArming), wing = 'OP01.CG.13XV0003-P02', flowing = () => cg.part.steady.wells!().filter(w => w.rate_Sm3_per_s > 0).length
    expect(cg.part.write(wing, close)).toEqual({ ok: true })
    cg.go(310); expect(flowing()).toBe(wells - 1)
    expect(cg.part.write(wing, open)).toEqual({ ok: true })
    cg.go(10); expect(flowing()).toBe(wells)
    cg.line.now = stack.tripHighPressure_Pa!; cg.go(2)
    expect(cg.part.write(wing, open)).toMatchObject({ ok: false, reasonId: 'held-by-shutdown' })
    expect(cg.part.write('OP01.CG.13XV9999', open)).toMatchObject({ ok: false, reasonId: 'unknown-target' })
  })
  test('a choke: closes at its stroke rate, opens again at the loop\'s 0.0005 per s, stops at its stop; no opening it can\'t control', () => {
    const cg = carlGustaf(), loop = 'OP01.CG.13HIC0004-P01', output = () => cg.part.truth().loops.find(l => l.loopTag === loop)!.output_fraction!
    const start = output()
    cg.go(3); expect(output()).toBe(start)
    expect(cg.part.write(loop, { kind: 'set-point', value: 0.03 })).toMatchObject({ ok: false, reasonId: 'out-of-range' })
    cg.part.write(loop, { kind: 'set-point', value: 0.2 }); cg.go()
    expect(output()).toBe(0.2)
    cg.go(150); expect(cg.part.truth().valves!.find(v => v.tag === 'OP01.CG.13HV0004-P01')!.travel_fraction).toBeCloseTo(0.2, 6)
    cg.part.write(loop, { kind: 'set-point', value: 0.6 }); cg.go(100)
    expect(output()).toBeCloseTo(0.205, 9)
    cg.part.write(loop, { kind: 'mode', mode: 'manual', output: 0.9 }); cg.go()
    expect(output()).toBe(0.375)
  })
})

describe('the operator\'s commands on Silvia', () => {
  test('a loop takes a set point in its range and a manual output, both at the next scan', () => {
    const s = silvia(), level = 'OP01.S.20LIC5001', { setPoint, output_fraction: start } = s.loop(level)
    s.go(); expect(s.loop(level).output_fraction).toBeCloseTo(start!, 6)
    expect(s.send(level, { kind: 'set-point', value: 99 })).toBe('out-of-range')
    expect(s.send(level, { kind: 'set-point', value: setPoint - 0.05 })).toBe('ok')
    expect(s.loop(level).setPoint).toBe(setPoint)
    s.go(); expect(s.loop(level).setPoint).toBe(setPoint - 0.05)
    expect(s.loop(level).output_fraction).toBeGreaterThan(start! + 0.001)
    s.send(level, { kind: 'mode', mode: 'manual', output: 0.1 }); s.go(50)
    expect(s.loop(level)).toMatchObject({ mode: 'manual', output_fraction: 0.1 })
    expect(s.seen('OP01.S.20LV5001')).toMatchObject({ travel_fraction: expect.closeTo(0.1, 5) })
  })
  test('the inlet valves close at once and open only when the choke is at its minimum travel and the gas outlet is open', () => {
    const s = silvia(), [inlet, gas, choke] = ['OP01.S.20XV5003', 'OP01.S.20XV5007', 'OP01.S.20HV5001']
    s.go(); expect([s.send(inlet, close), s.send(gas, close)]).toEqual(['ok', 'ok'])
    s.go(200); expect([s.seen(inlet), s.seen(gas)]).toMatchObject([{ travel_fraction: 0, command: 'closed' }, { travel_fraction: 0 }])
    expect([s.send(inlet, open), s.send(gas, open)]).toEqual(['open-permissive-false', 'open-permissive-false'])
    expect(s.send(choke, { kind: 'opening', value: 0.1 })).toBe('ok')
    s.go(2); expect(s.choke.travel).toBe(0.1)
    expect(s.send(inlet, open)).toBe('open-permissive-false') // the gas outlet still shut
    s.send('OP01.S.20PIC5001', { kind: 'mode', mode: 'manual', output: 0 }); s.go(150)
    expect(s.send(gas, open)).toBe('ok')
    s.go(1000); expect(s.send(inlet, open)).toBe('ok')
    s.line.arrival_Pa = 6e6; s.go()
    expect([s.send(choke, { kind: 'opening', value: 0.3 }), s.send(choke, { kind: 'opening', value: 0.05 })]).toEqual(['ramp-permissive-false', 'ok'])
    s.line.arrival_Pa = 4.6e6; s.go()
    expect(s.send(choke, { kind: 'opening', value: 0.3 })).toBe('ok')
  })
  test('the heater stops and starts by hand; after a PSD the valves it closed are held', () => {
    const s = silvia(silviaArming), heater = 'OP01.S.20HA5001'
    s.send(heater, { kind: 'drive', running: false }); s.go()
    expect(s.seen(heater)).toMatchObject({ running: false })
    s.send(heater, { kind: 'drive', running: true }); s.go()
    expect(s.seen(heater)).toMatchObject({ running: true })
    s.go(10)
    expect(s.seen('OP01.S.20XV5001')).toMatchObject({ command: 'closed', heldBy: expect.arrayContaining(['OP01.S.LB.PSD']) })
    expect([s.send('OP01.S.20XV5001', open), s.send('OP01.S.20XV5001', close)]).toEqual(['held-by-shutdown', 'ok'])
  })
})

const bits = (part: F2Platform) => Object.fromEntries(part.truth().shutdowns!.map(l => [l.tag.split('.LB.')[1] ?? l.tag.split('.SB.')[1], l.activatedBy ?? l.firstOut.join()]))
describe('shutdowns by the operator: buttons, levels across nodes, reset', () => {
  const quiet: SafetyArming = { ...silviaArming, commands: [] }
  test('PSD: reset from the top down, moves nothing; the valve opens on its own command and a new PSD closes it again', () => {
    const s = silvia(quiet), [psd, usd, valve] = ['OP01.S.LB.PSD', 'OP01.S.LB.USD-20VA002', 'OP01.S.20XV5001']
    s.go(); expect(s.send('OP01.S.HS.PSD-manual-silvia-cr', press)).toBe('ok')
    s.go(100); expect(bits(s.part)).toMatchObject({ 'PSD': 'PSD-manual-silvia-cr', 'USD-20VA002': psd, 'DT-20HA5001': '20HA5001-inlet-valve-closed' })
    expect([s.send(usd, reset), s.send(psd, reset)]).toEqual(['higher-level-latched', 'ok'])
    s.go(); expect([bits(s.part).PSD, s.send(valve, open)]).toEqual([undefined, 'held-by-shutdown'])
    s.send(usd, reset); s.go(20)
    expect(s.seen(valve)).toMatchObject({ travel_fraction: 0, heldBy: [] })
    expect(s.send('OP01.S.SB.DT-20HA5001', reset)).toBe('cause-active') // its inlet valve is still shut
    s.send(valve, open); s.go(200)
    expect(s.seen(valve)).toMatchObject({ travel_fraction: 1 })
    expect(s.send('OP01.S.20HA5001', { kind: 'drive', running: true })).toBe('held-by-shutdown')
    s.send('OP01.S.SB.DT-20HA5001', reset); s.go()
    expect([s.seen('OP01.S.20HA5001'), s.send('OP01.S.20HA5001', { kind: 'drive', running: true })]).toMatchObject([{ running: false }, 'ok'])
    s.send('OP01.S.HS.PSD-manual-silvia-cr', press); s.go(100)
    expect(s.seen(valve)).toMatchObject({ travel_fraction: 0 })
  })
  test('ESD latches the PSD and the USDs in the other node at the same scan; the PSD resets only after it', () => {
    const s = silvia(quiet)
    s.go(); s.send('OP01.S.HS.ESD-manual-silvia-cr', press); s.go()
    expect(bits(s.part)).toMatchObject({ 'ESD': 'ESD-manual-silvia-cr', 'PSD': 'OP01.S.LB.ESD', 'USD-20VA002': 'OP01.S.LB.ESD' })
    s.go(700); expect([s.seen('OP01.S.20XV5004'), s.seen('OP01.S.20XV5009')]).toMatchObject([{ travel_fraction: 0 }, { travel_fraction: 0 }])
    expect([s.send('OP01.S.LB.PSD', reset), s.send('OP01.S.LB.ESD', reset)]).toEqual(['higher-level-latched', 'ok'])
    s.go(2); expect([bits(s.part).ESD, bits(s.part).PSD, s.send('OP01.S.LB.PSD', reset)]).toEqual([undefined, 'OP01.S.LB.ESD', 'ok'])
    expect(s.send('OP01.S.HS.BD-fa-separation-manual-onshore', press)).toBe('ok') // refused as not built until 29 Dec 2026
  })
  test('the hub\'s PSD shuts Carl-Gustaf in, and holds its reset back until the hub is reset', () => {
    const cg = carlGustaf({ ...cgArming, received: [] }), send = (tag: string, command: WriteCommand) => { const r = cg.part.write(tag, command); return r.ok ? 'ok' : r.reasonId }
    cg.go(); expect(bits(cg.part)).toEqual({})
    cg.line.hubPsd = 1; cg.go()
    expect(bits(cg.part)).toEqual({ PSD: 'rf1-multiphase-pipeline-hub-PSD' })
    expect(send('OP01.CG.LB.PSD', reset)).toBe('cause-active')
    cg.line.hubPsd = 0; cg.go()
    expect(send('OP01.CG.LB.PSD', reset)).toBe('ok')
  })
  test('ESD on Carl-Gustaf also closes the downhole valves, which open again only after their master and wing', () => {
    const cg = carlGustaf({ ...cgArming, received: [] }), send = (tag: string, command: WriteCommand) => { const r = cg.part.write(tag, command); return r.ok ? 'ok' : r.reasonId }
    const [scssv, master, wing] = [1, 2, 3].map(n => `OP01.CG.13XV000${n}-P01`) as [string, string, string]
    cg.go(); send('OP01.CG.HS.ESD-manual-command', press); cg.go(1210)
    expect(cg.part.truth().valves!.find(v => v.tag === scssv)).toMatchObject({ travel_fraction: 0 })
    for (const level of ['ESD', 'PSD']) { expect(send(`OP01.CG.LB.${level}`, reset)).toBe('ok'); cg.go() }
    expect(send(scssv, open)).toBe('open-permissive-false')
    send(master, open); send(wing, open); cg.go(610)
    expect(cg.part.steady.wells!().filter(w => w.rate_Sm3_per_s > 0)).toEqual([])
    expect(send(scssv, open)).toBe('ok'); cg.go(10)
    expect(cg.part.steady.wells!().filter(w => w.rate_Sm3_per_s > 0).length).toBe(1)
  })
})
