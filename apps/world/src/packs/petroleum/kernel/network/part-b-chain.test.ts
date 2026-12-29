// One whole chain on the connected field at the simplified settings, with its long steps: RC-07's two gas detectors, the
// vote, ESD with blowdown of the area, the PSD below it, Carl-Gustaf's PSD over the link, and every valve to its end.
// The disturbance, the limits and the expected positions are read from op01-rc-reference-outputs-s5#rc07.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { op01RcReferenceOutputsS5 } from '../../blocks/op01-rc-reference-outputs-s5.ts'
import { compileRc47, rc47ScenarioPath } from '../../tools/run-case-rc47.ts'
import { connectedFieldAt, useF2Settings } from '../case/rc47.ts'
import { f2AlarmIds } from '../logic/alarm-list.ts'
import { ceRowOf } from '../logic/ce.ts'
import { healthyArming } from '../logic/safety-node.ts'

interface Expected { readonly tag: string; readonly endPosition?: string; readonly limit_s?: number }
interface Rc07 {
  readonly disturbance: { readonly variants: ReadonlyArray<{ readonly variantId: string; readonly steps: ReadonlyArray<{ readonly tag: string; readonly t_s: number; readonly truth_fraction_of_LFL: number }> }> }
  readonly references: ReadonlyArray<{ readonly items: ReadonlyArray<{ readonly element: string; readonly expected: ReadonlyArray<Expected>; readonly commandTimeCheck?: { readonly limit_s: number } }> }>
}
const rc07 = op01RcReferenceOutputsS5.get('rc07') as unknown as Rc07
const item = (element: string) => rc07.references[0]!.items.find(i => i.element === element)!

test('RC-07: from the second detector to the last valve, each within the page\'s time', async () => {
  useF2Settings('simplified')
  const input = await compileRc47(JSON.parse(readFileSync(rc47ScenarioPath, 'utf8')))
  const { field } = connectedFieldAt({ ...input, alarmIds: f2AlarmIds(), pointId: 'rf1' }, { connections: input.connections, mpPressureHeld: true })
  field.arm(healthyArming())
  const silvia = field.subsystems.find(p => p.process === 'silvia-hub-f2')!, cg = field.subsystems.find(p => p.process === 'cg-wells-f2')!
  const annunciated: Array<readonly [number, string]> = [], latched = new Map<string, number>(), ends = new Map<string, number>()
  field.subscribe(e => { if (e.kind === 'alarm' && e.transition.active) annunciated.push([e.transition.at_s, e.transition.alarmId]) })
  let scans = 0
  field.watch({ accepted: () => {}, cut: () => {}, scan: t_s => {
    scans++
    for (const part of [silvia, cg]) {
      for (const { tag } of part.truth().shutdowns!) if (!latched.has(tag)) latched.set(tag, t_s)
      for (const v of part.truth().valves!) if (v.command !== undefined && latched.size > 0 && v.moving === false && v.feedback === v.command && !ends.has(`${v.tag} ${v.command}`)) ends.set(`${v.tag} ${v.command}`, t_s)
    }
  } })
  const [first, second] = rc07.disturbance.variants.find(v => v.variantId === 'two-detectors')!.steps as [{ tag: string; t_s: number; truth_fraction_of_LFL: number }, { tag: string; t_s: number; truth_fraction_of_LFL: number }]
  for (const step of [first, second]) { field.advance(step.t_s); expect(latched.size).toBe(0); expect(silvia.fault!({ tag: step.tag, fault: 'given', size: step.truth_fraction_of_LFL })).toEqual({ ok: true }) }
  expect(annunciated.map(([, id]) => id)).toEqual(['OP01.S.ALM.FG-separation-gas.first-detector'])
  field.advance(second.t_s + 60)

  const esd_s = latched.get('OP01.S.LB.ESD')!, took = (tag: string, end: string) => ends.get(`${tag} ${end}`)! - esd_s
  expect(esd_s - second.t_s).toBeLessThanOrEqual(item('vote').commandTimeCheck!.limit_s)
  expect(latched.get('OP01.S.LB.BD-fa-separation')).toBe(esd_s)
  for (const { tag } of item('levels').expected.filter(l => !l.tag.startsWith('OP01.CG.'))) expect([tag, latched.get(tag)]).toEqual([tag, esd_s])
  // Silvia's tags stand on their S1 rows without the platform's prefix.
  const own = (tag: string) => (ends.has(`${tag} closed`) || ends.has(`${tag} open`) ? tag : tag.replace('OP01.S.', ''))
  const times = item('credited-final-elements').expected.map(({ tag, limit_s }) => ({ tag: own(tag), time_s: took(own(tag), 'closed'), limit_s: limit_s! }))
  console.log(`ESD ${(esd_s - second.t_s).toFixed(1)} s after the second detector's step; Carl-Gustaf's PSD ${(latched.get('OP01.CG.LB.PSD')! - esd_s).toFixed(1)} s after the ESD`)
  for (const { tag, time_s, limit_s } of times) console.log(`${tag} ${time_s.toFixed(1)} s, limit ${limit_s} s`)
  for (const { tag } of item('blowdown').expected) console.log(`${own(tag)} open after ${took(own(tag), 'open').toFixed(1)} s`)
  for (const { tag, time_s, limit_s } of times) expect([tag, time_s <= limit_s + 1e-9]).toEqual([tag, true]) // the rounding of a difference of two instants
  for (const { tag } of item('blowdown').expected) expect(silvia.truth().valves!.find(v => v.tag === own(tag))).toMatchObject({ travel_fraction: 1, feedback: 'open' })
  const wells = [...ends].filter(([k]) => /^OP01\.CG\.13XV000[23]-P\d\d closed$/.test(k)).map(([, t]) => t - esd_s)
  console.log(`Carl-Gustaf's masters and wings shut after ${Math.max(...wells).toFixed(1)} s (${wells.length})`)
  expect(latched.has('OP01.CG.LB.PSD')).toBe(true)
  expect(annunciated.map(([, id]) => id)).toEqual(expect.arrayContaining(['OP01.S.ALM.fg-separation-gas-confirmed', 'OP01.S.ALM.ESD', 'OP01.S.ALM.PSD', 'OP01.CG.ALM.PSD']))
  expect(ceRowOf('fg-separation-gas-confirmed').causeId).toBe(silvia.truth().shutdowns!.find(l => l.tag === 'OP01.S.LB.ESD')!.firstOut[0]!)
  expect(scans).toBe(Math.round(field.time_s() / field.scanPeriod_s)) // every scan was run, inside the long steps too
}, 600000)
