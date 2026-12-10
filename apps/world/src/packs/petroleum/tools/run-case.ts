// Headless case runner (LB): compiles the case scenario through the pack's scenario codec, builds the kernel field,
// advances it at maximum pace with the scripted command list, and prints the case receipt as JSON (caseReceiptSchema;
// `diagnostics` is an extra field the schema lets through and the gate runner ignores).
// bun run src/packs/petroleum/tools/run-case.ts --case RC-01 [--scenario <json>]
import { join } from 'node:path'
import { cpuUsage } from 'node:process'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import type { BlockMeta } from '../blocks/reader.ts'
import { caseReceiptSchema } from '../gates/receipt.ts'
import { fieldFromPlatforms, type PlatformInstance } from '../kernel/case/field.ts'
import { rc01Diagnostics, rc01Keys, rc01MassView } from '../kernel/case/rc01.ts'
import type { FieldEvent } from '../kernel/network/field.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { petroleumConfigSchema, platformPackDataSchema } from '../scenario/model.ts'

const arg = (name: string, fallback?: string) => {
  const at = process.argv.indexOf(`--${name}`)
  const value = at >= 0 ? process.argv[at + 1] : fallback
  if (value === undefined) throw new Error(`--${name} is required`)
  return value
}

// Every block reader records its fence when read, so consumedPages is what the run read, not a typed list.
// No pack module reads a block at import time, so wrapping the readers here sees every read.
const read = new Map<string, BlockMeta<string>>()
const blocksDir = new URL('../blocks/', import.meta.url).pathname
for (const file of new Bun.Glob('op01-*.ts').scanSync(blocksDir)) {
  for (const reader of Object.values(await import(join(blocksDir, file)) as Record<string, unknown>)) {
    if (typeof reader !== 'object' || reader === null || !('meta' in reader)) continue
    const methods = reader as Record<'get' | 'has' | 'require', (...args: unknown[]) => unknown> & { meta: BlockMeta<string> }
    for (const method of ['get', 'has', 'require'] as const) {
      const original = methods[method]
      methods[method] = (...args) => { read.set(methods.meta.fence, methods.meta); return original(...args) }
    }
  }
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
  const { process, ports } = platformPackDataSchema.parse(object.packData)
  return { plantId: object.id, process, ports }
})
const field = fieldFromPlatforms(platforms, { alarmIds: petroleumConfigSchema.parse(scenario.config).alarmIds })
const events: FieldEvent[] = []
field.subscribe(event => { events.push(event) })
const end_s: number = scenario.runLength_s
const cpu0 = cpuUsage()
const wall0 = performance.now()
const report = field.advance(end_s)
const wall_s = (performance.now() - wall0) / MS_PER_S
const cpu = cpuUsage(cpu0)
const cpu_s = (cpu.user + cpu.system) / 1e6 // xbuild:literal µs per s
const train = platforms.find(p => p.process === 's1-train')!
const truth = field.truth(train.plantId)
const feed = train.ports.find(port => port.feed !== undefined)!.feed!
// F0 flows are algebraic and the run has no commands, so the flows at the end are the flows over the run.
const view = rc01MassView(truth.flows!, feed)
const keys = rc01Keys(view)
const diagnostics = rc01Diagnostics(view)

const pages = new Map<string, string>()
for (const meta of read.values()) {
  if ((pages.get(meta.page) ?? meta.pageSha256) !== meta.pageSha256) throw new Error(`${meta.page} read at two page hashes`)
  pages.set(meta.page, meta.pageSha256)
}
const pins = [...new Set([...read.values()].map(meta => meta.pin))]
if (pins.length !== 1) throw new Error(`the run read blocks at ${pins.length} pins: ${pins.join(', ')}`)
const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: blocksDir })
if (head.exitCode !== 0) throw new Error(`git rev-parse HEAD failed: ${head.stderr.toString()}`)

const receipt = caseReceiptSchema.passthrough().parse({
  case: caseId,
  pin: pins[0],
  leitbild: { commit: head.stdout.toString().trim() },
  fidelity: field.fidelity,
  consumedPages: [...pages].sort().map(([page, sha256]) => ({ page, sha256 })),
  commands: [],
  keys,
  perf: { simulated_s: end_s, wall_s, cpu_s, scans: report.scans, restarts: report.restarts },
  diagnostics: {
    ...diagnostics,
    perf: { cpu_s_per_sim_s: cpu_s / end_s, sim_s_per_wall_s: end_s / wall_s },
    platforms: platforms.map(p => ({ plantId: p.plantId, process: p.process, ports: p.ports.length })),
    alarms: truth.alarms,
    events,
  },
})
console.log(JSON.stringify(receipt, null, 2))
