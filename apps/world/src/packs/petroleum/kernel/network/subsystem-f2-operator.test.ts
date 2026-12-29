// The operator's side of an F2 platform at its boundary (`scan`, `acknowledge`, `write`, `truth`), on Carl-Gustaf with
// two producers at rf1 and a line pressure the test sets, and on Silvia at its start.
import { describe, expect, test } from 'bun:test'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { f2AlarmRecords } from '../logic/alarm-list.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import type { WriteCommand } from './subsystem.ts'
import { components, f2Scales, type F2Platform } from './subsystem-f2.ts'
import { createCarlGustafF2 } from './subsystem-f2-cg.ts'
import { createSilviaF2 } from './subsystem-f2-silvia.ts'
import { silviaFeedAt } from './subsystem-f2-silvia-held.ts'

const scan = 0.1
const table = loadPropertyTableS2(), flash = { tolerance: 1e-14, maxIterations: 30 }
const lineId = 'OP01.C.rf1-multiphase-pipeline'
const stack = (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === lineId)! as Record<string, number>
const cgArming: SafetyArming = { nodes: ['OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], commands: [],
  received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }] }
const wells = op01Rf1S2.get('carlGustafInstance').parameters.producers_count

/** One scan of the control valves' travels alone (no process step): each moves at its own rate and stops at its demand. */
const stroke = (part: F2Platform, portId: string, y: Float64Array) => {
  const dy = new Float64Array(part.size)
  part.portDerivative(0, y, new Map([[portId, { component_mol_per_s: new Float64Array(components().length), enthalpy_W: 0 }]]), dy)
  for (let r = 0; r < part.size; r++) if (part.steady.rowOwner(r).endsWith('.h')) y[r]! += dy[r]! * scan
  part.steady.rest!(y); part.setState(y)
}
/** Carl-Gustaf at rf1 with every alarm of its own; the line's pressure is `line.now`. */
const carlGustaf = (arming?: SafetyArming) => {
  const part = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: wells, alarms: f2AlarmRecords('carl-gustaf') }, { table, pointId: 'rf1', flash, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const line = { now: part.values.read('pressure.OP01.CG.production-manifold'), hubPsd: 0 }, truth = { read: (id: string) => (id === 'status.OP01.S.LB.PSD' ? line.hubPsd : id === `pressure.${lineId}` ? line.now : part.values.read(id)) }
  part.steady.observe!(truth, [])
  if (arming !== undefined) part.steady.arm!(arming, truth)
  let k = 0
  const events: AlarmTransition[] = []
  const go = (scans = 1) => { const from = events.length; for (let i = 0; i < scans; i++) { k++; stroke(part, 'prod-out', y); part.scan(k * scan, e => { events.push(e) }) } return events.slice(from).map(e => `${e.alarmId.split('.ALM.')[1]} ${e.change}`) }
  return { part, y, line, events, go, now: () => k * scan, alarm: (id: string) => part.truth().alarms.find(a => a.alarmId === `OP01.CG.ALM.${id}`)! }
}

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

/** Silvia at rf1 with every alarm of its own, its loops started, the line's arrival pressure and the inlet choke the test's. */
const silvia = (arming?: SafetyArming) => {
  const feed = { streamId: 'wells-inlet', fieldLifePoint: 'late' }, at = silviaFeedAt(feed, 'rf1', table)
  const ports = [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, at: { kind: 'node' as const, id: at.node } }, { portId: 'hub-inlet', kind: 'production', usedInS1: false }]
  const part = createSilviaF2({ plantId: 'S', ports, inletPortId: 'hub-inlet', feed, mpPressureHeld: true, alarms: f2AlarmRecords('silvia') }, { table, pointId: 'rf1', flash, scales: f2Scales(table, 'rf1', wells, at) })
  const y = new Float64Array(part.size), line = { arrival_Pa: 4.6e6 }, choke = { travel: 0.4 }
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const truth = { read: (id: string) => (id === `pressure.${lineId}.arrival` ? line.arrival_Pa : id === 'travel.OP01.S.20HV5001' ? choke.travel : id === `pressure.${lineId}` ? 5e6 : part.values.read(id)) }
  part.steady.observe!(truth, [{ valveTag: 'OP01.S.20HV5001', itemId: lineId, travel: () => choke.travel, move: h => { choke.travel = h } }])
  part.steady.started([], [])
  if (arming !== undefined) part.steady.arm!(arming, truth)
  let k = 0
  const go = (scans = 1) => { for (let i = 0; i < scans; i++) { k++; stroke(part, 'hub-inlet', y); part.scan(k * scan, () => {}) } }
  const seen = (tag: string) => { const t = part.truth(); return t.valves!.find(v => v.tag === tag) ?? t.drives!.find(d => d.tag === tag) }
  const send = (tag: string, command: WriteCommand) => { const r = part.write(tag, command); return r.ok ? 'ok' : r.reasonId }
  return { part, line, choke, go, seen, send, loop: (tag: string) => part.truth().loops.find(l => l.loopTag === tag)! }
}
const open = { kind: 'valve', position: 'open' } as const, close = { kind: 'valve', position: 'closed' } as const
const silviaArming: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1'], failures: [], received: [], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0.5 }] }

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

const press = { kind: 'press' } as const, reset = { kind: 'reset' } as const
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
    expect(s.send('OP01.S.HS.BD-fa-separation-manual-onshore', press)).toBe('not-built')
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
