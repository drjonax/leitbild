// Restore on the whole connected field (model/computational-design-review.md, Restore (RC-45)): RF-1 at rf1 with its
// shutdown logic, an operator's commands, a fault and a wellhead shutdown, saved through the Run's store with an order
// still waiting, and run on both unbroken and from the saved state in a newly built field. They must end bit for bit the
// same, at the simplified and at the fine settings. Then the same with the save in a calm stretch, where the simplified
// settings take long steps. `bun run tools/restore-check.ts [seconds to the save] [seconds after]`; some minutes, so it
// isn't a unit test.
import { deserialize, serialize } from 'node:v8'
import { readFileSync } from 'node:fs'
import { connectedFieldAt, f2SettingsByName, useF2Settings, type F2SettingsName } from '../kernel/case/rc47.ts'
import { healthyArming } from '../kernel/logic/safety-node.ts'
import { f2AlarmIds } from '../kernel/logic/alarm-list.ts'
import type { ConnectedField, F2RestorePoint } from '../kernel/network/field.ts'
import type { F2AdvanceReport } from '../kernel/network/integrator-f2.ts'
import type { WriteResult } from '../kernel/network/subsystem.ts'
import { createCheckpointStore } from '../runtime/checkpoint.ts'
import { compileRc47, rc47ScenarioPath } from './run-case-rc47.ts'

const [before_s, after_s] = [process.argv[2] ?? 6, process.argv[3] ?? 10].map(Number) as [number, number] // xbuild:literal tool: run lengths, no plant value
const input = await compileRc47(JSON.parse(readFileSync(rc47ScenarioPath, 'utf8')))
const objects = [...input.platforms.map(p => p.plantId), ...input.connections.map(c => c.itemId)]
const build = () => connectedFieldAt({ ...input, alarmIds: f2AlarmIds(), pointId: 'rf1' }, { connections: input.connections, mpPressureHeld: true }).field
const say = (...line: unknown[]) => console.log(...line)
const part = (field: ConnectedField, process: string) => field.subsystems.find(p => p.process === process)!
const done = (what: string, result: WriteResult) => { say(' ', what, JSON.stringify(result)); if (!result.ok) process.exitCode = 1 }
const events = (field: ConnectedField, name: string) => field.subscribe(e => say(' ', name, e.kind === 'alarm' ? `${e.transition.at_s.toFixed(1)} s ${e.transition.alarmId} ${e.transition.change}` : JSON.stringify(e))) // xbuild:literal digits shown
const view = (field: ConnectedField) => field.subsystems.map(p => p.truth())

for (const name of Object.keys(f2SettingsByName) as F2SettingsName[]) { useF2Settings(name); say(`settings ${name}`); await check() }
useF2Settings('simplified'); say('settings simplified, saved in a calm stretch'); await checkCalm()

async function check(): Promise<void> {
  const a = build(); events(a, 'unbroken'); a.arm(healthyArming())
  const silvia = part(a, 'silvia-hub-f2'), cg = part(a, 'cg-wells-f2')
  a.advance(before_s / 3) // xbuild:literal tool: a third of the way, half and the save
  done('a choke set point', cg.write('OP01.CG.13HIC0004-P02', { kind: 'set-point', value: 0.36 })) // xbuild:literal tool: a value in the loop's range
  done('a stuck valve', silvia.fault!({ tag: 'OP01.S.20XV5001', fault: 'stuck' }))
  done('shore power lost, its delay to the ESD running at the save', silvia.fault!({ tag: 'OP01.S.80ESL1001', fault: 'given', size: 1 }))
  done('a wing valve closed', cg.write('OP01.CG.13XV0003-P01', { kind: 'valve', position: 'closed' }))
  a.advance(before_s * 2 / 3) // xbuild:literal tool: as above
  done('wellhead emergency shutdown button', cg.write('OP01.CG.HS.ESD-manual-command', { kind: 'press' }))
  a.advance(before_s)
  done('a second choke, waiting at the save', cg.write('OP01.CG.13HIC0004-P03', { kind: 'set-point', value: 0.36 })) // xbuild:literal tool: as above

  await compare(a, before_s + after_s)
}
/** Nothing done to the plant: the save falls between two long steps, and the restored field must take the same ones. */
async function checkCalm(): Promise<void> {
  const a = build(); events(a, 'unbroken'); a.arm(healthyArming())
  const [save_s, end_s] = [30, 90] // xbuild:literal tool: run lengths, no plant value
  const before = longSteps(a.advance(save_s)), after = await compare(a, end_s)
  say(`long steps: ${before} before the save, then ${after.join(' and ')}`)
  if (!(before > 0 && after[0]! > 0 && after[0] === after[1])) process.exitCode = 1
}
function longSteps(report: F2AdvanceReport): number { return report.diagnostics.longSteps?.taken ?? 0 }
/** Saves `a` as it stands, restores it in a new field, runs both to `end_s` and compares them; the long steps of each. */
async function compare(a: ConnectedField, end_s: number): Promise<number[]> {
  const steps: number[] = []
  let held = ''
  const store = createCheckpointStore({ load: async () => JSON.parse(held), save: async s => { held = JSON.stringify(s) } })
  await store.save(a, objects)
  say(`saved at ${a.time_s()} s, ${held.length} characters`)
  const b = build(); events(b, 'restored'); b.restore((await store.load(objects)) as F2RestorePoint)
  for (const [name, field] of [['unbroken', a], ['restored', b]] as const) { const t = performance.now(); steps.push(longSteps(field.advance(end_s))); say(`${name}: at ${field.time_s()} s after ${((performance.now() - t) / 1000).toFixed(1)} s`) } // xbuild:literal ms per s, digits shown
  const state = (field: ConnectedField) => deserialize(serialize({ ...field.saveState(), view: view(field) }))
  const [x, y] = [state(a), state(b)]
  const same = Bun.deepEquals(x, y, true)
  if (!same) for (const k of Object.keys(x)) if (!Bun.deepEquals(x[k], y[k], true)) say('differs:', k)
  say('latched:', view(a).flatMap(v => v.shutdowns ?? []).map(l => l.tag).join(' '))
  say(same ? 'SAME: the restored field ends bit for bit as the unbroken one' : 'DIFFERENT')
  if (!same) process.exitCode = 1
  return steps
}
