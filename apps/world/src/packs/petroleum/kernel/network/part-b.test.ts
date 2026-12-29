// Part B on Silvia alone, without the line and the integrator: blowdown valves, votes, delays, faults and resets.
import { describe, expect, test } from 'bun:test'
import { op01FireAndGas } from '../../blocks/op01-fire-and-gas.ts'
import { op01Scd } from '../../blocks/op01-scd.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SEsdSegments } from '../../blocks/op01-s-esd-segments.ts'
import { ceRowOf } from '../logic/ce.ts'
import { tripPairOf } from '../logic/trip-pairs.ts'
import { createAlarmList, f2AlarmRecords } from '../logic/alarm-list.ts'
import { liveAlarmsAtPin } from '../logic/inputs.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import { standingOf } from './calm-f2.ts'
import type { FaultCommand } from './subsystem.ts'
import { carlGustaf, cgArming, close, open, press, reset, scan, silvia, silviaArming } from './subsystem-f2-operator.fixture.test.ts'

const quiet: SafetyArming = { ...silviaArming, commands: [] }
const group = (op01FireAndGas.get('detection') as ReadonlyArray<Readonly<Record<string, unknown>>>).find(g => g.detectorGroupId === 'separation-gas')!
const [action, confirm_s, response_s] = [group.setPoint_si, group.confirmDelay_s, group.responseTime_s] as [number, number, number]
const valveRow = (tag: string) => (op01SEsdSegments.get('valves') as ReadonlyArray<Readonly<Record<string, unknown>>>).find(v => v.tag === tag)! as { strokeTimeOpen_s: number; strokeTimeClose_s: number }
const opened = ceRowOf('lb-BD-fa-separation').effects.map(e => e.finalElementTag)
const [gas1, gas2, shore, generator] = ['OP01.S.70GT1001-D01', 'OP01.S.70GT1001-D02', 'OP01.S.80ESL1001', 'OP01.S.84XL1001']
const [esd, psd, bd] = ['OP01.S.LB.ESD', 'OP01.S.LB.PSD', 'OP01.S.LB.BD-fa-separation']
const button = (area: string) => ceRowOf(`BD-${area}-manual-silvia-cr`).initiatorTag

const armed = () => {
  const s = silvia(quiet)
  const fault = (command: FaultCommand) => { const r = s.part.fault!(command); return r.ok ? 'ok' : r.reasonId }
  const latched = () => s.part.truth().shutdowns!.map(l => l.tag)
  const alarms = () => s.part.truth().alarms.filter(a => a.active).map(a => a.alarmId.split('.ALM.')[1])
  /** Scans until `done`, and how many it took. */
  const until = (done: () => boolean, most = 5000) => { for (let n = 1; n <= most; n++) { s.go(); if (done()) return n } throw new Error('never') }
  const travel = (tag: string) => (s.seen(tag) as { travel_fraction: number }).travel_fraction
  s.go(5)
  return { ...s, fault, latched, alarms, until, travel }
}

describe('valves', () => {
  test('a blowdown valve stands shut, opens by its area\'s button at the page\'s stroke, and shuts only by its own order after the reset', () => {
    const s = armed(), tag = '20XV1005', { strokeTimeOpen_s } = valveRow(tag)
    expect(s.seen(tag)).toMatchObject({ travel_fraction: 0, feedback: 'closed', moving: false }); expect(s.seen(tag)).not.toHaveProperty('flow')
    expect(s.send(button('fa-separation'), press)).toBe('ok')
    s.go(2); expect([s.latched().slice(0, 2), s.seen(tag)]).toMatchObject([[esd, bd], { command: 'open', moving: true, heldBy: [bd] }])
    s.go(strokeTimeOpen_s / scan / 2); expect(s.travel(tag)).toBeCloseTo(0.5, 6)
    expect(s.seen(tag)).toMatchObject({ feedback: 'between' })
    s.go(strokeTimeOpen_s / scan / 2); expect(s.seen(tag)).toMatchObject({ travel_fraction: 1, feedback: 'open', moving: false, flow: 'not-calculated' })
    expect(opened.map(s.travel)).toEqual(opened.map(() => 1))
    expect([s.send(tag, close), s.send(bd, reset), s.send(esd, reset)]).toEqual(['held-by-shutdown', 'higher-level-latched', 'ok'])
    s.go(); expect(s.send(bd, reset)).toBe('ok')
    s.go(50); expect([s.travel(tag), s.latched().includes(bd)]).toEqual([1, false])
    expect(s.send(tag, close)).toBe('ok')
    s.go(300); expect(s.travel(tag)).toBe(0)
  })
  test('a blowdown valve without signal opens, and is a cause of the PSD until it is shut', () => {
    const s = armed()
    s.fault({ tag: '20XV1005', fault: 'no-signal' }); s.go(20)
    expect(s.part.truth().shutdowns!.find(l => l.tag === psd)).toMatchObject({ firstOut: ['20XV1005-open-no-blowdown'] })
    expect(s.alarms()).toContain('20XV1005-open-no-blowdown')
    s.go(200); expect([s.seen('20XV1005'), s.send(psd, reset)]).toMatchObject([{ travel_fraction: 1, fault: 'no-signal' }, 'cause-active'])
    s.fault({ tag: '20XV1005', remove: true }); s.go(200)
    expect([s.travel('20XV1005'), s.send(psd, reset)]).toEqual([0, 'ok'])
  })
  test('a valve that stops short follows its orders as far as it comes, says so by its switches, and goes on when repaired', () => {
    const s = armed(), tag = '20XV1001'
    expect([s.fault({ tag, fault: 'stops-short' }), s.fault({ tag, fault: 'stops-short', size: 0.3 })]).toEqual(['out-of-range', 'ok'])
    s.go(); expect(s.travel(tag)).toBe(1)
    s.send(tag, close); s.go(300)
    expect(s.seen(tag)).toMatchObject({ travel_fraction: 0.3, command: 'closed', feedback: 'between', moving: false, fault: 'stops-short' })
    expect(s.part.steady.safety!().valves.find(v => v.tag === tag)).toMatchObject({ closed_s: undefined })
    s.send(tag, open); s.go(300); expect(s.travel(tag)).toBe(1)
    s.send(tag, close); s.go(300); s.fault({ tag, remove: true }); s.go(300)
    expect(s.seen(tag)).toMatchObject({ travel_fraction: 0, feedback: 'closed' })
  })
  test('a valve that leaves its end with no order says so by its feedback conflict; the operator\'s reset takes it away once the valve is back', () => {
    const s = armed(), tag = '20XV1004', conflict = `${tag}.faultFeedbackConflict`, row = op01SEsdSegments.get('valves').find(v => v.tag === tag)!
    expect(s.send(tag, reset)).toBe('not-latched')
    s.fault({ tag, fault: 'no-signal' })
    const left_s = (1 - row.limitSwitchOpenTravel_fraction!) * row.strokeTimeClose_s!
    expect(Math.abs(s.until(() => s.alarms().includes(conflict)) * scan - left_s - op01Scd.get('conflictAlarmTimeDelay_s'))).toBeLessThan(2.01 * scan)
    expect(s.part.truth().alarms.find(a => a.alarmId.endsWith(conflict))).toMatchObject({ tag: conflict, priority: 'high', phase: 'activeUnacknowledged' })
    s.fault({ tag, remove: true }); s.go(300); expect([s.travel(tag), s.alarms()]).toEqual([1, [conflict]])
    expect(s.send(tag, reset)).toBe('ok'); s.go(100); expect(s.alarms()).toEqual([])
  })
  test('a valve stuck when a shutdown sends it shut gives its travel conflict', () => {
    const s = armed(), tag = '20XV1003'
    s.fault({ tag, fault: 'stuck' }); s.go(100); expect(s.alarms()).toEqual([])
    s.send(ceRowOf('PSD-manual-silvia-cr').initiatorTag, press); s.go(30)
    expect(s.latched()).toContain(psd); expect(s.alarms()).not.toContain(`${tag}.faultTravelConflict`)
    s.go(100); expect(s.alarms().filter(a => a!.includes('Conflict'))).toEqual([`${tag}.faultTravelConflict`])
  })
})

describe('votes and delays', () => {
  test('one detector gives its alarm alone; two at the action level for the confirmation time give the ESD and the blowdown in one scan', () => {
    const s = armed()
    s.fault({ tag: gas1, fault: 'given', size: 0.5 }); s.go(300)
    expect([s.latched(), s.alarms()]).toEqual([[], ['FG-separation-gas.first-detector']])
    // It goes above the action level and back within the confirmation time: no action.
    const reach = Math.ceil(-Math.log10(1 - action / 0.5) * response_s / scan)
    s.fault({ tag: gas2, fault: 'given', size: 0.5 }); s.go(reach + 3); s.fault({ tag: gas2, fault: 'given', size: 0 }); s.go(300)
    expect(s.latched()).toEqual([])
    s.fault({ tag: gas2, fault: 'given', size: 0.5 })
    expect(s.until(() => s.latched().includes(esd))).toBe(1 + reach + confirm_s / scan)
    expect(s.latched()).toEqual(expect.arrayContaining([bd, psd]))
    expect(s.part.truth().shutdowns!.filter(l => l.tag === esd || l.tag === bd).map(l => l.firstOut)).toEqual([['fg-separation-gas-confirmed'], ['fg-separation-gas-confirmed']])
  })
  test('a failed detector casts no vote and has its alarm', () => {
    const s = armed()
    s.fault({ tag: gas1, fault: 'given', size: 0.5 }); s.fault({ tag: gas1, fault: 'unavailable' }); s.fault({ tag: gas2, fault: 'given', size: 0.5 }); s.go(600)
    expect([s.latched(), s.alarms().sort()]).toEqual([[], ['FG-separation-gas.detector-fault', 'FG-separation-gas.first-detector']])
  })
  test('shore power lost: PSD at once, ESD after the page\'s delay unless the generator runs; the count starts anew', () => {
    const delay = ceRowOf('shore-power-lost-ESD').effects[0]!.delay_s! / scan
    const s = armed()
    s.fault({ tag: shore, fault: 'given', size: 1 })
    s.go(); expect(s.latched()).toEqual(expect.arrayContaining([psd]))
    s.go(delay - 1); expect(s.latched()).not.toContain(esd)
    s.fault({ tag: generator, fault: 'given', size: 1 }); s.go(5); s.fault({ tag: generator, fault: 'given', size: 0 })
    expect(s.until(() => s.latched().includes(esd))).toBe(delay + 1)
    expect(s.alarms()).toEqual(expect.arrayContaining(['shore-power-lost', 'shore-power-lost-ESD', 'ESD', 'PSD']))
  })
  test('Carl-Gustaf\'s cable: both relays for the page\'s time shut its wells, one doesn\'t; a failed relay counts as tripped', () => {
    const cg = carlGustaf({ ...cgArming, received: [] }), tripped = () => cg.part.truth().shutdowns!.some(l => l.tag === 'OP01.CG.LB.PSD')
    const delay = ceRowOf('cg-cable-lost').initiatorDelay_s! / scan
    cg.go(5); cg.part.fault!({ tag: 'OP01.CG.80ESL1001A', fault: 'given', size: 1 }); cg.go(50)
    expect(tripped()).toBe(false)
    cg.part.fault!({ tag: 'OP01.CG.80ESL1001B', fault: 'unavailable' }); cg.go(delay)
    expect(tripped()).toBe(false)
    cg.go(); expect(tripped()).toBe(true)
  })
  test('a trip whose two readings are both lost trips, one that votes is refused, and a loop without its reading holds its output', () => {
    const s = armed(), loop = '20LIC5001', out = () => s.loop(`OP01.S.${loop}`).output_fraction, tag = 'OP01.S.20LT5001'
    const trip = ceRowOf('20VA005-LALL').initiatorTag
    expect([s.fault({ tag: 'OP01.S.20PT5004', fault: 'unavailable' }), s.fault({ tag, fault: 'unavailable' })]).toEqual(['out-of-range', 'ok'])
    s.go(2); const held = out(); s.go(50); expect([out(), s.latched()]).toEqual([held, []])
    const other = tripPairOf('20VA005-LALL')!.secondTag
    s.fault({ tag: trip, fault: 'unavailable' }); s.go(20)
    expect([s.latched(), s.alarms()]).toEqual([[], ['20VA005-level.trip-reading-out']]) // voted out, the other trips alone
    s.fault({ tag: other, fault: 'unavailable' }); s.go()
    const causes = s.part.truth().shutdowns!.flatMap(l => l.firstOut)
    expect(causes).toEqual(expect.arrayContaining(['20VA005-LALL', '20VA005-LAHH'])) // every cause it initiates
    // A reset waits for both readings.
    s.fault({ tag: other, remove: true }); s.go(300); expect(s.send(psd, reset)).toBe('cause-active')
    s.fault({ tag: trip, remove: true }); s.go(2); expect(s.send(psd, reset)).toBe('ok')
  })
})

describe('reset', () => {
  test('after confirmed gas: the vote first, then ESD, blowdown and PSD, and no valve moves', () => {
    const s = armed()
    for (const tag of [gas1, gas2]) s.fault({ tag, fault: 'given', size: 0.5 })
    s.go(700)
    expect([s.send(bd, reset), s.send(esd, reset)]).toEqual(['higher-level-latched', 'cause-active'])
    for (const tag of [gas1, gas2]) s.fault({ tag, remove: true })
    s.go(300); const before = s.part.truth().valves!.map(v => [v.tag, v.command])
    expect(s.send(bd, reset)).toBe('higher-level-latched')
    for (const tag of [esd, bd]) { expect(s.send(tag, reset)).toBe('ok'); s.go() }
    expect(s.send(psd, reset)).toBe('cause-active') // the blowdown valves are open with no blowdown standing
    expect(s.part.truth().valves!.map(v => [v.tag, v.command])).toEqual(before)
    for (const tag of opened) expect(s.send(tag, close)).toBe('ok')
    s.go(200); expect(s.send(psd, reset)).toBe('ok')
  })
})

describe('save and restore', () => {
  /** The process values to the flash's rounding (as restore-f2.test.ts), everything of the logic exactly. */
  const same = (at: ReturnType<typeof armed>, scans: number) => {
    const bytes = at.pause(), other = silvia(quiet)
    other.resume(bytes); at.go(scans); other.go(scans)
    const logic = (part: typeof other.part) => { const { valves, shutdowns, drives, alarms } = part.truth(), saved = part.steady.saveState!() as { elements: unknown; safety: unknown; faults: unknown }; return { valves: valves!.filter(v => v.command !== undefined), shutdowns, drives, alarms, elements: saved.elements, safety: saved.safety, faults: saved.faults } }
    expect(logic(other.part)).toEqual(logic(at.part))
  }
  test('in the middle of a stroke, with a valve that stops short', () => {
    const s = armed(); s.fault({ tag: '20XV2005', fault: 'stops-short', size: 0.4 }); s.send(button('fa-separation'), press); s.go(70)
    expect(s.travel('20XV1005')).toBeGreaterThan(0.1); expect(s.travel('20XV1005')).toBeLessThan(0.9)
    same(s, 200); expect([s.travel('20XV1005'), s.travel('20XV2005')]).toEqual([1, 0.4])
  })
  test('in the middle of a conflict\'s delay', () => {
    const s = armed(); s.fault({ tag: '20XV1004', fault: 'no-signal' }); s.go(15)
    same(s, 30); expect(s.alarms()).toContain('20XV1004.faultFeedbackConflict')
  })
  test('in the middle of a delay and of a detector\'s rise', () => {
    const s = armed(); s.fault({ tag: shore, fault: 'given', size: 1 }); s.go(290)
    for (const tag of [gas1, gas2]) s.fault({ tag, fault: 'given', size: 0.5 })
    s.go(5); expect(s.latched()).not.toContain(esd)
    same(s, 6); expect(s.part.truth().shutdowns!.find(l => l.tag === esd)).toMatchObject({ firstOut: ['shore-power-lost-ESD'] })
    same(s, 40)
  })
})

describe('what the solver and the other parts read', () => {
  test('a long step ends at the scan where a delay runs out, and stays short while a valve travels', () => {
    const s = armed(); s.fault({ tag: shore, fault: 'given', size: 1 }); s.go(299)
    const before = standingOf(s.part); s.go()
    expect([before.moving, standingOf(s.part).state === before.state]).toEqual([false, true])
    s.go(2); expect([standingOf(s.part).moving, standingOf(s.part).state === before.state]).toEqual([true, false])
    s.go(600); expect(standingOf(s.part).moving).toBe(false)
  })
  test('every compressor isolation valve and shutdown valve with a stroke is there by its tag', () => {
    const s = armed(), tags = s.part.truth().valves!.map(v => v.tag)
    const rows = [...op01SEsdSegments.get('valves'), ...op01SCompression.get('valves')] as ReadonlyArray<Readonly<Record<string, unknown>>>
    expect(tags).toEqual(expect.arrayContaining(rows.filter(v => v.strokeTimeClose_s !== undefined).map(v => String(v.tag))))
    expect(new Set(tags).size).toBe(tags.length)
  })
  test('a low flow and a low cooler temperature come in at the page\'s limit, once a part gives the value', () => {
    const list = createAlarmList(liveAlarmsAtPin().filter(a => ['OP01.S.ALM.20PA001-FAL', 'OP01.S.ALM.23HA002-TAL'].includes(a.alarmId)))
    expect(list.bindings).toEqual([{ tag: '23TIC2001', variableId: 'temperature.23HA002' }, { tag: '20FIC4001', variableId: 'volumeFlow.20FT4001' }])
    const limit = (tag: string) => list.truth().find(a => a.tag === tag)!.limit
    const at = (share: number, t_s: number) => list.scan(t_s, { latch: () => undefined, indication: tag => ({ tag, variableId: list.bindings.find(b => b.tag === tag)!.variableId, value: limit(tag) * share, sampled_s: t_s }) }, new Map()).map(t => `${t.alarmId.slice(-3)} ${t.change}`)
    const delay = liveAlarmsAtPin().find(a => a.alarmId === 'OP01.S.ALM.20PA001-FAL')!.onDelay_s!
    expect([at(1.1, 1), at(0.99, 2), at(0.99, 2 + delay - scan)]).toEqual([[], ['TAL annunciated'], []])
    at(1.1, 2 + delay); at(0.99, 100) // back before its delay ran out: it starts anew
    const saved = list.saveState(); expect(at(0.99, 100 + delay - scan)).toEqual([])
    list.loadState(saved); expect(at(0.99, 100 + delay)).toContain('FAL annunciated')
    expect(f2AlarmRecords('silvia').some(a => /FAL$|TAL$/.test(a.alarmId))).toBe(false) // no part gives them yet
  })
})
