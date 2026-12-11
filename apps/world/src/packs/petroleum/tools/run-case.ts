// Headless case runner (LB): compiles the case scenario through the pack's scenario codec, builds the kernel field,
// advances it at maximum pace with the scripted command list, and prints the case receipt as JSON (caseReceiptSchema;
// `diagnostics` is an extra field the schema lets through and the gate runner ignores). run-case-leitbild.ts imports
// the run and the measurement to compare them with the same case inside a World Run.
// RC-02 runs the scenario once per field-life point, its train's feed set to the point (D-04 run length each).
// RC-03 and RC-02-envelope (3b) run the F1 field, truth sampled every scan; RC-03 `--substeps 2` adds a convergence run.
// bun run src/packs/petroleum/tools/run-case.ts --case RC-01|RC-02|RC-03|RC-02-envelope [--substeps 2] [--scenario <json>]
import { join } from 'node:path'
import { cpuUsage } from 'node:process'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { op01PropertyMethod } from '../blocks/op01-property-method.ts'
import { phasePropertiesTableS1Meta } from '../blocks/phase-properties-table-s1.ts'
import { rc03CaseInputsMeta } from '../blocks/rc03-case-inputs.ts'
import type { BlockMeta } from '../blocks/reader.ts'
import { caseReceiptSchema, type CaseReceipt } from '../gates/receipt.ts'
import { fieldFromPlatforms, type FieldOptions, type PlatformInstance } from '../kernel/case/field.ts'
import { caseMassView, rc01Diagnostics, rc01Keys, type Feed } from '../kernel/case/rc01.ts'
import { rc02EnvelopeElements, rc02EnvelopeKey, rc02EnvelopeSampled, rc02Keys, rc02Points, type EnvelopeOutcome } from '../kernel/case/rc02.ts'
import { rc03CaseInputsAtPin, rc03Keys, rc03Sampled, rc03Surge } from '../kernel/case/rc03.ts'
import { advanceSampled, createCaseSampler, type SampledVariable } from '../kernel/case/sampler.ts'
import type { F1TrainSubsystem } from '../kernel/network/subsystem-f1.ts'
import type { FieldEvent } from '../kernel/network/field.ts'
import type { NetworkFlows } from '../kernel/network/train/solve.ts'
import { loadPropertyTable, type PropertyTable } from '../kernel/properties/table-reader.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { petroleumConfigSchema, platformPackDataSchema } from '../scenario/model.ts'

export const defaultScenarioPath = new URL('../kernel/case/rf1-case.json', import.meta.url).pathname
/** RC-01's scripted command list: none (the hot reference runs unperturbed). */
export const rc01Commands: CaseReceipt['commands'] = []
export const cpuSeconds = (since: NodeJS.CpuUsage): number => { const cpu = cpuUsage(since); return (cpu.user + cpu.system) / 1e6 } // xbuild:literal µs per s

/** What the kernel needs of each compiled platform object. */
export const platformsOf = (objects: ReadonlyArray<OperationalObject>): PlatformInstance[] => objects.map(object => {
  const { process, ports } = platformPackDataSchema.parse(object.packData)
  return { plantId: object.id, process, ports }
})
/** The one S1 train's plant id and feed (field-life point and boundary stream). */
export const trainFeed = (platforms: ReadonlyArray<PlatformInstance>): Feed & { readonly plantId: string } => {
  const train = platforms.find(p => p.process === 's1-train')!
  return { plantId: train.plantId, ...train.ports.find(port => port.feed !== undefined)!.feed! }
}
/** RC-01's keys and diagnostics over a flow source: the headless truth or the stream-flows query. */
export const measureRc01 = (flows: Pick<NetworkFlows, 'streams' | 'boundaries' | 'entry' | 'imposed'>, feed: Feed) => {
  const view = caseMassView(flows, feed)
  return { keys: rc01Keys(view), diagnostics: rc01Diagnostics(view) }
}

/** The headless run: the scenario through the codec, the field advanced to end_s, its train's flows measured. */
export const runHeadless = async (scenario: { items: unknown[]; config: unknown }, end_s: number) => {
  const run = await runField(scenario, end_s)
  return { ...run, ...measureRc01(run.truth.flows!, run.feed) }
}
/** An F1 run: what to sample on the entry vessel (every scan), the boundary source and RK4 steps per scan. */
export type F1Run = { readonly sampled: (volumeId: string) => ReadonlyArray<SampledVariable>; readonly boundary?: (table: PropertyTable, feed: Feed) => FieldOptions['boundary']; readonly substeps?: number }
/** The scenario through the codec (its train fed at `fieldLifePoint` when given), the field advanced to end_s; with
 * `f1`, the F1 field advanced scan by scan with its truth sampled. */
export const runField = async (scenario: { items: unknown[]; config: unknown }, end_s: number, fieldLifePoint?: string, f1?: F1Run) => {
  const at = new Date(0).toISOString()
  const context = { at, packConfigs: { petroleum: scenario.config } } as unknown as PackScenarioExpansionContext
  const objects: OperationalObject[] = []
  for (const item of scenario.items) objects.push(...(await petroleumScenarioSupport.expandItem(item as never, context)).objects)
  petroleumScenarioSupport.validateInitialObjects!(objects, scenario.config, at as never, [])
  // The train's feed is the kernel's one point source; RC-02 sets it to each point (the codec places plateau only).
  const platforms = platformsOf(objects).map(p => (fieldLifePoint === undefined ? p : { ...p, ports: p.ports.map(port => (port.feed === undefined ? port : { ...port, feed: { ...port.feed, fieldLifePoint } })) }))
  const feed = trainFeed(platforms)
  const propertyTable = loadPropertyTable()
  const fidelity = f1 === undefined ? {} : { fidelity: 'F1' as const, boundary: f1.boundary?.(propertyTable, feed), substeps: f1.substeps }
  const field = fieldFromPlatforms(platforms, { alarmIds: petroleumConfigSchema.parse(scenario.config).alarmIds, propertyTable, ...fidelity })
  const events: FieldEvent[] = []
  field.subscribe(event => { events.push(event) })
  const volumeId = field.get(feed.plantId).ports.find(port => port.at?.kind === 'node')!.at!.id
  const sampler = f1 === undefined ? undefined : createCaseSampler(f1.sampled(volumeId))
  const cpu0 = cpuUsage()
  const wall0 = performance.now()
  const report = sampler === undefined ? field.advance(end_s) : advanceSampled(field, feed.plantId, sampler, end_s)
  const wall_s = (performance.now() - wall0) / MS_PER_S
  const cpu_s = cpuSeconds(cpu0)
  // F0 flows are algebraic and the run has no commands, so the flows at the end are the flows over the run.
  const truth = field.truth(feed.plantId)
  // D-19 (LB-21): the refusals the scenario's owner waivers turned into recorded breaches, copied into the receipt.
  const waivers = objects.flatMap(object => platformPackDataSchema.parse(object.packData).fieldCheck.waived)
  return { field, platforms, events, report, truth, wall_s, cpu_s, feed, waivers, volumeId, summaries: sampler?.summary() ?? [] }
}

const main = async () => {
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
  if (!['RC-01', 'RC-02', 'RC-03', 'RC-02-envelope'].includes(caseId)) throw new Error(`unsupported: case ${caseId} is not built in this run`)
  const substeps = Number(arg('substeps', '1'))
  if (substeps !== 1 && !(caseId === 'RC-03' && substeps === 2)) throw new Error('unsupported: --substeps 2 is the RC-03 convergence diagnostic only')
  const scenario = await Bun.file(arg('scenario', defaultScenarioPath)).json()
  const inputs = caseId === 'RC-03' ? rc03CaseInputsAtPin() : undefined
  const end_s: number = inputs?.simulationTime_s ?? scenario.runLength_s
  const rc03 = (steps: number) => runField(scenario, end_s, undefined, { sampled: volumeId => rc03Sampled(inputs!, volumeId), boundary: (table, feed) => rc03Surge(inputs!, table, feed), substeps: steps })
  // RC-02-envelope: a point the F1 build or a validity event refuses leaves the key absent with its reason.
  const runs: Array<Awaited<ReturnType<typeof runField>>> = [], outcomes: EnvelopeOutcome[] = []
  if (caseId === 'RC-03') runs.push(await rc03(1))
  else if (caseId === 'RC-02-envelope') {
    for (const point of rc02Points()) {
      const run = await runField(scenario, end_s, point, { sampled: volumeId => rc02EnvelopeSampled(volumeId, point) }).catch((error: Error) => { if (error instanceof ValidityEvent || error.message.startsWith('unsupported')) return error; throw error })
      if (run instanceof Error) { outcomes.push({ fieldLifePoint: point, refused: run.message }); continue }
      runs.push(run)
      outcomes.push({ fieldLifePoint: point, volumeId: run.volumeId, summaries: run.summaries, flows: () => (run.field.get(run.feed.plantId) as F1TrainSubsystem).flows() })
    }
  } else for (const point of caseId === 'RC-01' ? [undefined] : rc02Points()) runs.push(await runField(scenario, end_s, point))
  const perf = runs.map(run => ({ fieldLifePoint: run.feed.fieldLifePoint, simulated_s: end_s, wall_s: run.wall_s, cpu_s: run.cpu_s, scans: run.report.scans, restarts: run.report.restarts }))
  const total = (name: 'simulated_s' | 'wall_s' | 'cpu_s' | 'scans' | 'restarts') => perf.reduce((sum, row) => sum + row[name], 0)
  const evidence = (run: (typeof runs)[number]) => ({ alarms: run.truth.alarms, events: run.events })
  const rc01 = caseId === 'RC-01' ? measureRc01(runs[0]!.truth.flows!, runs[0]!.feed) : undefined
  const views = caseId === 'RC-02' ? runs.map(run => caseMassView(run.truth.flows!, run.feed)) : []
  const platforms = runs[0]!.platforms.map(p => ({ plantId: p.plantId, process: p.process, ports: p.ports.length }))
  const keys = caseId === 'RC-03' ? rc03Keys(runs[0]!.summaries) : caseId === 'RC-02-envelope' ? [rc02EnvelopeKey(outcomes)] : rc01?.keys ?? rc02Keys(views)
  const value = (results: typeof keys, key: string) => { const found = results.find(k => k.key === key); return found?.status === 'measured' ? found.value : undefined }
  const convergence = (twice: (typeof runs)[number], keys2 = rc03Keys(twice.summaries)) => ({ substeps: 2, keys: keys2, change: keys.map(k => ({ key: k.key, change: (value(keys2, k.key) ?? Number.NaN) - (value(keys, k.key) ?? Number.NaN) })), perf: { wall_s: twice.wall_s, cpu_s: twice.cpu_s, ...twice.report } })
  const train = runs[0]!.field.get(runs[0]!.feed.plantId) as F1TrainSubsystem
  // RC-03's receipt lines: f(y₀), the split gas β at the end, the unbuilt scan members; --substeps 2: keys and change.
  const diagnostics = caseId === 'RC-03' ? { startResidual: [...train.startResidual()], gasBeta: train.gasBeta(), unbuiltScanMembers: train.unbuiltScanMembers, summaries: runs[0]!.summaries, platforms, ...evidence(runs[0]!), ...(substeps === 2 ? { convergence: convergence(await rc03(2)) } : {}) }
    : caseId === 'RC-02-envelope' ? { points: outcomes.map(o => ('refused' in o ? o : { fieldLifePoint: o.fieldLifePoint, elements: rc02EnvelopeElements(o as Parameters<typeof rc02EnvelopeElements>[0]), summaries: o.summaries, perf: perf.find(row => row.fieldLifePoint === o.fieldLifePoint) })), platforms }
    : rc01 !== undefined ? { ...rc01.diagnostics, platforms, ...evidence(runs[0]!) }
    : { points: views.map((view, k) => ({ fieldLifePoint: view.fieldLifePoint, ...rc01Diagnostics(view), perf: perf[k], ...evidence(runs[k]!) })), platforms }
  const pages = new Map<string, string>()
  // SE-28: the fields the run built name the table they ran on; it is the pin's table artefact (petroKB path, sha256),
  // and the run consumed its owner page with it.
  const tables = [...new Set(runs.map(run => run.field.properties.tableSha256))]
  if (tables.some(sha256 => sha256 !== phasePropertiesTableS1Meta.tableSha256)) throw new Error(`the run's fields name property tables ${tables.join(', ')}, not the pin's ${phasePropertiesTableS1Meta.tableSha256}`)
  const table = [{ page: op01PropertyMethod.meta.page, pageSha256: op01PropertyMethod.meta.pageSha256 }, { page: phasePropertiesTableS1Meta.tablePath, pageSha256: phasePropertiesTableS1Meta.tableSha256 }]
  // D-28: RC-03 read its case inputs from receipt input files, each checked by its sha256 at the pin.
  if (caseId === 'RC-03') table.push(...rc03CaseInputsMeta.sources.map(source => ({ page: source.file, pageSha256: source.sha256 })))
  for (const meta of [...read.values(), ...table]) {
    if ((pages.get(meta.page) ?? meta.pageSha256) !== meta.pageSha256) throw new Error(`${meta.page} read at two page hashes`)
    pages.set(meta.page, meta.pageSha256)
  }
  const pins = [...new Set([...read.values()].map(meta => meta.pin))]
  if (pins.length !== 1) throw new Error(`the run read blocks at ${pins.length} pins: ${pins.join(', ')}`)
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: blocksDir })
  if (head.exitCode !== 0) throw new Error(`git rev-parse HEAD failed: ${head.stderr.toString()}`)
  console.log(JSON.stringify(caseReceiptSchema.passthrough().parse({
    case: caseId.replace(/-envelope$/, ''),
    pin: pins[0],
    leitbild: { commit: head.stdout.toString().trim() },
    fidelity: runs[0]!.field.fidelity,
    consumedPages: [...pages].sort().map(([page, sha256]) => ({ page, sha256 })),
    commands: rc01Commands,
    keys,
    waivers: runs[0]!.waivers,
    perf: { simulated_s: total('simulated_s'), wall_s: total('wall_s'), cpu_s: total('cpu_s'), scans: total('scans'), restarts: total('restarts') },
    diagnostics,
  }), null, 2))
}
if (import.meta.main) await main()
