// Silvia's separation as joined parts in the connected field at rf1, on the default settings: she stays at the hot
// reference, a signal shuts a valve and the flow stops, and a saved field goes on, with the same parts or another 20VA002.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { compileRc47, rc47ScenarioPath } from '../../../tools/run-case-rc47.ts'
import { op01RcReferenceOutputsS5 } from '../../../blocks/op01-rc-reference-outputs-s5.ts'
import { connectedFieldAt } from '../../case/rc47.ts'
import { f2AlarmIds } from '../../logic/alarm-list.ts'
import { healthyArming } from '../../logic/safety-node.ts'
import type { F2FieldEvent } from '../field.ts'
import type { SilviaPartsPlatform } from '../subsystem-f2-silvia-parts.ts'
import { totalOf } from './simple-vessel.ts'

const input = await compileRc47(JSON.parse(readFileSync(rc47ScenarioPath, 'utf8')))
const build = (mpSeparator: 'simple' | 'detailed', blowdown?: 'simple') => {
  const { field } = connectedFieldAt({ ...input, alarmIds: f2AlarmIds(true), pointId: 'rf1' }, { connections: input.connections, mpPressureHeld: true, separation: { mpSeparator, ...(blowdown === undefined ? {} : { blowdown }) } })
  const events: F2FieldEvent[] = [], silvia = field.subsystems.find(p => p.process === 'silvia-hub-f2') as SilviaPartsPlatform
  field.subscribe(event => events.push(event))
  const flows = () => Object.fromEntries(Object.entries(silvia.separation.parts.streams()).map(([id, s]) => [id, totalOf(s.flow_kg_per_s)]))
  return { field, silvia, events, flows, all: () => ({ ...Object.fromEntries(silvia.truth().values.map(v => [v.variableId, v.value])), ...flows() }) }
}

test('the field stays at the hot reference for ten minutes: every pressure, level and flow within 1 %, no alarm', () => {
  const { field, silvia, events, all } = build('simple')
  field.arm(healthyArming())
  const start = all(), mass_kg = silvia.separation.parts.mass_kg()
  for (let t_s = 60; t_s <= 600; t_s += 60) {
    field.advance(t_s)
    for (const [id, now] of Object.entries(all())) expect({ id, off: Math.abs(now / start[id]! - 1) < 0.01 || now === start[id] }).toEqual({ id, off: true })
  }
  expect(events).toEqual([])
  expect(Math.abs(silvia.separation.parts.mass_kg() / mass_kg - 1)).toBeLessThan(1e-7)
}, 120_000)

test('a dead signal to 20XV2001 shuts it over its stroke: the oil from 20VA002 stops, and its oil bay fills (elements.signal, travel.<tag>)', () => {
  const { field, silvia, flows } = build('simple')
  field.arm(healthyArming()); field.advance(5)
  const level = () => silvia.values.read('oilBayLevel.OP01.S.20VA002'), before = level()
  expect(silvia.fault!({ tag: '20XV2001', fault: 'no-signal' }).ok).toBe(true)
  field.advance(5.5); expect(flows()['mp-oil']).toBeGreaterThan(0)
  field.advance(20)
  expect(silvia.values.read('travel.20XV2001')).toBe(0); expect(flows()['mp-oil']).toBe(0); expect(level()).toBeGreaterThan(before)
}, 120_000)

// Asked for one scan at a time: left alone, the unbroken run goes on with long steps in a calm stretch and a restored one
// starts with short ones (the integrator's count of calm scans isn't saved, with or without the parts).
test('a saved field goes on with the same parts to the last bit, and with the detailed 20VA002 tells each jump', () => {
  const one = build('simple')
  one.field.arm(healthyArming()); one.field.advance(30)
  const point = structuredClone(one.field.restorePoint())
  for (let k = 301; k <= 310; k++) one.field.advance(k / 10)
  const same = build('simple'); same.field.restore(structuredClone(point)); for (let k = 301; k <= 310; k++) same.field.advance(k / 10)
  expect(same.all()).toEqual(one.all()); one.field.advance(60); expect(same.field.loadJumps()).toEqual([])
  const other = build('detailed'); other.field.restore(structuredClone(point))
  expect(other.field.loadJumps().map(j => j.variableId)).toContain('pressure.OP01.S.20VA002')
  other.field.advance(60)
  expect(Math.abs(other.silvia.values.read('level.OP01.S.20VA002') / one.silvia.values.read('level.OP01.S.20VA002') - 1)).toBeLessThan(0.01)
}, 120_000)

test('RC-07\'s gas with the blowdown on: ESD, then the four valves open, then the separators\' pressures fall; saved in the middle it goes on alike', () => {
  const { steps } = (op01RcReferenceOutputsS5.get('rc07') as unknown as { readonly disturbance: { readonly variants: ReadonlyArray<{ readonly variantId: string; readonly steps: ReadonlyArray<{ readonly tag: string; readonly t_s: number; readonly truth_fraction_of_LFL: number }> }> } }).disturbance.variants.find(v => v.variantId === 'two-detectors')!
  const one = build('simple', 'simple'), start_kg = one.silvia.separation.parts.mass_kg()
  one.field.arm(healthyArming())
  for (const step of steps) { one.field.advance(step.t_s); expect(one.silvia.fault!({ tag: step.tag, fault: 'given', size: step.truth_fraction_of_LFL }).ok).toBe(true) }
  const open = () => one.silvia.truth().valves!.filter(v => (v.flow_kg_per_s ?? 0) > 0), pressure = (id: string) => one.silvia.truth().pressures_Pa[id]!, volumes = ['20VA001', 'OP01.S.20VA002', '20VA003', 'seg-inlet-gas-line']
  expect(open()).toEqual([]); expect(pressure('seg-inlet-gas-line')).toBeUndefined()
  one.field.advance(120)
  expect(open().map(v => v.empties).sort()).toEqual([...volumes].sort()); expect(open().every(v => v.heldBy!.length > 0 && v.flow === undefined)).toBe(true)
  const at120 = volumes.map(pressure), point = structuredClone(one.field.restorePoint()), same = build('simple', 'simple')
  same.field.restore(point)
  for (let k = 1201; k <= 1250; k++) { one.field.advance(k / 10); same.field.advance(k / 10) }
  expect(same.all()).toEqual(one.all()); expect(same.silvia.truth()).toEqual(one.silvia.truth())
  one.field.advance(300)
  volumes.forEach((id, k) => expect(pressure(id)).toBeLessThan(at120[k]!))
  expect(Math.abs(one.silvia.separation.parts.mass_kg() / start_kg - 1)).toBeLessThan(1e-7)
}, 300_000)
