// Headless case runner (LB): compiles the case scenario through the pack's scenario codec, builds the kernel field,
// advances it at maximum pace with the scripted command list, and prints the receipt body as JSON.
// bun run src/packs/petroleum/tools/run-case.ts --case RC-01 [--scenario <json>]
import { cpuUsage } from 'node:process'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { op01HotReference } from '../blocks/op01-hot-reference.ts'
import { fieldFromPlatforms, type PlatformInstance } from '../kernel/case/field.ts'
import { rc01Diagnostics, rc01Keys } from '../kernel/case/rc01.ts'
import type { FieldEvent } from '../kernel/network/field.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { petroleumConfigSchema, platformPackDataSchema } from '../scenario/model.ts'

const arg = (name: string, fallback?: string) => {
  const at = process.argv.indexOf(`--${name}`)
  const value = at >= 0 ? process.argv[at + 1] : fallback
  if (value === undefined) throw new Error(`--${name} is required`)
  return value
}
const caseId = arg('case')
if (caseId !== 'RC-01') throw new Error(`unsupported: case ${caseId} is not built in this run`)
const scenario = await Bun.file(arg('scenario', new URL('../kernel/case/rf1-case.json', import.meta.url).pathname)).json()
const at = new Date(0).toISOString()
const context = { at, packConfigs: { petroleum: scenario.config } } as unknown as PackScenarioExpansionContext
const objects: OperationalObject[] = []
for (const item of scenario.items) objects.push(...(await petroleumScenarioSupport.expandItem(item, context)).objects)
petroleumScenarioSupport.validateInitialObjects!(objects, scenario.config, at as never, [])
const platforms: PlatformInstance[] = objects.map(object => {
  const data = platformPackDataSchema.parse(object.packData)
  // S1 boundary streams run at their hot-reference rate; the scenario names no other rate source yet.
  return { plantId: object.id, process: data.process, ports: data.ports.map(({ feed, ...port }) => (feed === undefined ? port : { ...port, feed: { ...feed, rate: 'hot-reference' as const } })) }
})
const field = fieldFromPlatforms(platforms, { alarmIds: petroleumConfigSchema.parse(scenario.config).alarmIds })
const events: FieldEvent[] = []
field.subscribe(event => { events.push(event) })
const end_s: number = scenario.runLength_s
const cpu0 = cpuUsage()
const wall0 = performance.now()
const report = field.advance(end_s)
const wall_s = (performance.now() - wall0) / 1000 // xbuild:literal ms per s
const cpu = cpuUsage(cpu0)
const cpu_s = (cpu.user + cpu.system) / 1e6 // xbuild:literal µs per s
const silvia = field.truth('plant:rf1-silvia')
const feed = platforms.flatMap(p => p.ports).find(port => port.feed !== undefined)!.feed!
const reference = op01HotReference.get('streams').filter(s => s.fieldLifePoint === feed.fieldLifePoint)
console.log(JSON.stringify({
  case: caseId,
  fidelity: field.fidelity,
  platforms: platforms.map(p => ({ plantId: p.plantId, process: p.process, ports: p.ports.length })),
  commands: [],
  keys: rc01Keys(),
  diagnostics: rc01Diagnostics(silvia.flows!, reference),
  alarms: silvia.alarms,
  events,
  perf: { simulated_s: end_s, wall_s, cpu_s, cpu_s_per_sim_s: cpu_s / end_s, sim_s_per_wall_s: end_s / wall_s, scans: report.scans, restarts: report.restarts },
}, null, 2))
