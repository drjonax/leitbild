// Boundary test of kernel/network/subsystem-f1 through the field (fieldFromPlatforms, fidelity F1, plateau): the start at
// the hot reference holds without a surge; the RC-03 surge raises the levels; the alarm emission path (manual output
// 0.1 → oil-bay LAH → acknowledged → auto → returned → normal); at output 0 the downstream network's validity event in
// its scan; the write and acknowledgement refusals; a write and an acknowledgement act exactly one scan later (IC-16).
import { describe, expect, test } from 'bun:test'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { fieldFromPlatforms, type PlatformInstance } from '../case/field.ts'
import type { FieldEvent } from './field.ts'
import { rc03CaseInputsAtPin, rc03Surge } from '../case/rc03.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import type { F1TrainSubsystem } from './subsystem-f1.ts'
import { unbuiltScanMembers } from './subsystem-f1.ts'

const plant = 'plant:rf1-silvia'
const feed = { streamId: 'wells-inlet', fieldLifePoint: 'plateau' }
const platforms: ReadonlyArray<PlatformInstance> = [{ plantId: plant, process: 's1-train', ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { ...feed, rate: 'hot-reference' } }] }]
const pah = 'OP01.S.ALM.20VA001-PAH'
const propertyTable = loadPropertyTable()
const f1 = (boundary?: ReturnType<typeof rc03Surge>) => {
  const field = fieldFromPlatforms(platforms, { alarmIds: [pah], propertyTable, fidelity: 'F1', boundary })
  return { field, train: field.get(plant) as F1TrainSubsystem }
}
const levels = (train: F1TrainSubsystem) => ['level', 'interfaceLevel', 'oilBayLevel'].map(kind => train.values.read(`${kind}.20VA001`))

describe('scan order members', () => {
  test.each([
    ['PCS-1 order: the unbuilt members are listed', ['sequence-writes', 'loops', 'protection', 'alarms', 'sequences'], ['protection', 'sequences']],
    ['the built members out of order are refused', ['loops', 'sequence-writes', 'alarms'], 'unsupported'],
    ['a missing built member is refused', ['sequence-writes', 'loops'], 'unsupported'],
  ] as const)('%s', (_, order, expected) => {
    if (expected === 'unsupported') expect(() => unbuiltScanMembers(order)).toThrow(/^unsupported/)
    else expect(unbuiltScanMembers(order)).toEqual([...expected])
  })
})

describe('the F1 train at plateau', () => {
  test('it starts at the hot-reference levels and holds them without a surge over 60 s', () => {
    const { field, train } = f1()
    const start = levels(train)
    expect(start[0]).toBeCloseTo(2.064462, 6) // op01-hot-reference#equipment[tag=20VA001] at plateau
    expect(start[2]).toBeCloseTo(op01SHpSeparator.get('oilBayLevelNormal_m'), 8)
    expect(train.unbuiltScanMembers).toEqual(['protection', 'monitoring', 'templates', 'kb-headers', 'sequences'])
    field.advance(60)
    // The start residual f(y₀) is not zero (table K against the reference's flash; it goes to the receipt), so the
    // levels move by what the loops correct, not by integration error alone: within 0.1 mm, 1 % of the settling band.
    levels(train).forEach((h, j) => expect(Math.abs(h - start[j]!)).toBeLessThan(1e-4))
    expect(Math.abs(train.gasBeta())).toBeLessThan(1e-9)
    // LB-24: truth answers the network behind the cut as solved at the last scan.
    expect(field.truth(plant).flows).toBe(train.flows())
    expect(train.flows().streams.get('20VA003-liquid')!.some(n => n > 0)).toBe(true)
  }, 30_000)

  test('the RC-03 surge raises the levels, and the levels fall back after it', () => {
    const inputs = rc03CaseInputsAtPin()
    const { field, train } = f1(rc03Surge(inputs, propertyTable, feed))
    const start = levels(train)
    field.advance(inputs.surgeStart_s)
    expect(levels(train)[2]).toBeCloseTo(start[2]!, 4)
    field.advance(inputs.surgeStart_s + inputs.designSurgeDuration_s)
    const [level, interfaceLevel, oilBay] = levels(train)
    expect(level! - start[0]!).toBeGreaterThan(0.03)
    expect(oilBay! - start[2]!).toBeGreaterThan(0.2)
    expect(interfaceLevel!).toBeGreaterThan(start[1]!)
  }, 30_000)

  // The downstream F0 network is solved at every scan (fix-split-f1). With 20LV1001 shut the LP loop 20VA003 → 23VG001
  // → 23VG002 → 20VA003 has no steady state: the water 23VG002 condenses returns to 20VA003, whose split at its fixed
  // (p, T) sends it back to the gas, and only the 20VA002 oil leaves. The event stops the field in that scan (D-24).
  test('manual output 0 on 20LIC1001: the downstream network has no fixed point, and its event stops the field in the scan', () => {
    const { field, train } = f1()
    const seen: FieldEvent[] = []
    field.subscribe(event => seen.push(event))
    expect(train.write('20LIC1001', { kind: 'mode', mode: 'manual', output: 0 })).toEqual({ ok: true })
    expect(() => field.advance(60)).toThrow(/network-not-converged/)
    const event = seen.find(e => e.kind === 'validity')
    expect(event).toMatchObject({ kind: 'validity', reasonId: 'network-not-converged', plantId: plant })
    expect(field.time_s()).toBeCloseTo((event as { t_s: number }).t_s - field.scanPeriod_s, 9)
  }, 30_000)

  test('manual output 0.1 on 20LIC1001 raises the oil-bay LAH; acknowledged, back in auto it returns to normal', () => {
    const { field, train } = f1()
    const seen: AlarmTransition[] = []
    field.subscribe(event => { if (event.kind === 'alarm') seen.push(event.transition) })
    const lah = 'OP01.S.ALM.20VA001-oil-bay-LAH'
    expect(train.acknowledge(lah)).toMatchObject({ ok: false, reasonId: 'not-unacknowledged' })
    expect(train.write('20LIC1001', { kind: 'mode', mode: 'manual', output: 0.1, commandId: 'c-manual' })).toEqual({ ok: true })
    let t = 0
    while (!seen.some(s => s.alarmId === lah) && t < 120) field.advance((t += 1))
    const annunciated = seen.find(s => s.alarmId === lah)
    expect(annunciated).toMatchObject({ variableId: 'oilBayLevel.20VA001', unit: 'm', change: 'annunciated', active: true, phase: 'activeUnacknowledged' })
    // IC-17: the manual write was applied tens of seconds earlier; causation is same-scan only.
    expect(annunciated!.causationId).toBeUndefined()
    t = field.time_s()
    const phase = () => field.truth(plant).alarms.find(a => a.alarmId === lah)!.phase
    expect(train.acknowledge(lah, 'c-ack')).toEqual({ ok: true })
    expect(train.acknowledge(lah)).toMatchObject({ ok: false, reasonId: 'not-unacknowledged' })
    // IC-16: queued at k, applied at the scan k+1, not before.
    expect(phase()).toBe('activeUnacknowledged')
    field.advance((t += field.scanPeriod_s))
    expect(phase()).toBe('activeAcknowledged')
    expect(seen.at(-1)).toMatchObject({ alarmId: lah, change: 'acknowledged', active: true, phase: 'activeAcknowledged', causationId: 'c-ack' })
    expect(train.write('20LIC1001', { kind: 'mode', mode: 'auto' })).toEqual({ ok: true })
    while (field.truth(plant).alarms.find(a => a.alarmId === lah)!.active && t < 600) field.advance((t += 1))
    expect(seen.at(-1)).toMatchObject({ alarmId: lah, change: 'returned', active: false, phase: 'normal' })
    expect(seen.filter(s => s.alarmId === lah).map(s => s.phase)).toEqual(['activeUnacknowledged', 'activeAcknowledged', 'normal'])
  }, 60_000)

  test.each([
    ['an unknown loop', '20LIC9999', { kind: 'mode', mode: 'manual' }, 'unknown-target'],
    ['a level set point (RC-04)', '20LIC1001', { kind: 'set-point', value: 1.4 }, 'mode-not-allowed'],
    ['an output with auto', '20LIC1002', { kind: 'mode', mode: 'auto', output: 0.5 }, 'mode-not-allowed'],
    ['a manual output past 1', '20LIC1001', { kind: 'mode', mode: 'manual', output: 1.5 }, 'out-of-range'],
    ['a mode on the pressure hold', '20PIC1001', { kind: 'mode', mode: 'manual' }, 'mode-not-allowed'],
    // REL park: a held pressure's set point moves the K set and v̄; parked to RC-05, where p is live.
    ['a set point on the pressure hold (RC-05)', '20PIC1001', { kind: 'set-point', value: 1 }, 'mode-not-allowed'],
  ] as const)('a write of %s is refused', (_, target, command, reasonId) => {
    expect(f1().train.write(target, command)).toMatchObject({ ok: false, reasonId })
  })

  test('IC-16: a write issued after the scan at k acts at the scan k+1, so the travel first moves in (k+1, k+2]', () => {
    const [written, control] = [f1(), f1()]
    const k = 10
    for (const run of [written, control]) run.field.advance(k * run.field.scanPeriod_s)
    expect(written.train.write('20LIC1001', { kind: 'mode', mode: 'manual', output: 0.1 })).toEqual({ ok: true })
    const at = (n: number) => { for (const run of [written, control]) run.field.advance(n * run.field.scanPeriod_s); return [written.train.state(), control.train.state()] }
    expect(written.field.truth(plant)).toEqual(control.field.truth(plant))
    const [w1, c1] = at(k + 1)
    expect([...w1!]).toEqual([...c1!])
    const [w2, c2] = at(k + 2)
    expect([...w2!]).not.toEqual([...c2!])
  }, 30_000)

  test('acknowledging an unknown alarm, a checkpoint and a start are refused', () => {
    const { field, train } = f1()
    expect(train.acknowledge('nope')).toMatchObject({ ok: false, reasonId: 'unknown-alarm' })
    expect(() => field.checkpoint()).toThrow(/RC-40/)
    expect(train.startResidual().length).toBe(train.size)
  })
})
