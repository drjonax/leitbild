// Headless case runner (LB): compiles the case scenario through the pack's scenario codec, builds the kernel field,
// advances it at maximum pace with the scripted command list, and prints the case receipt as JSON (caseReceiptSchema;
// `diagnostics` is an extra field the schema lets through and the gate runner ignores). run-case-leitbild.ts imports
// the run and the measurement to compare them with the same case inside a World Run.
// Cases are dispatched through `caseRegistry` (keyed by case id); every entry's receipt is written the same way.
// RC-02 runs the scenario once per field-life point, its train's feed set to the point (D-04 run length each).
// RC-03 and RC-02-envelope (3b) run the F1 field, truth sampled every scan; RC-03 `--substeps 2` adds a convergence run.
// RC-47 (S2, F2) runs the connected RF-1 at each `--point` (rf1, RC-48, RC-49, RC-50; comma list; rf1 when not given)
// through tools/run-case-rc47.ts; its receipt goes to petroKB calc/rc47-s2-run/receipt.json. RC-48 to RC-50 write
// rcNNCheckError_count from the range end's instantiation, the pack's refusal tests at that end and the RC-47 run at
// the point (`--rc47 <receipt>`; tools/run-case-range-ends.ts). RC-52 (S2, F2) runs its rate ends joined in one receipt, `--end RC-48[,RC-49]`,
// through tools/run-case-rc52.ts (cap: kernel/case/rc52.ts rc52Cap_s, owner D2-41). RC-53 and RC-14 (`--point RC-50[,rf1]`)
// run through tools/run-case-s2-transient.ts (RC-14 refuses until the owner rules its cap, Q-CASE14-1).
// SE-R04: a receipt is refused from a tree with uncommitted pack code; `--scratch` writes it marked `leitbild.dirty`,
// which the gate holds stale.
// bun run src/packs/petroleum/tools/run-case.ts --case <a caseRegistry id> [--substeps 2] [--point <ids>] [--end <RC-52 ends>] [--scenario <json>] [--rc47 <receipt>] [--junit <file>] [--trace-out <csv> (RC-14)] [--save-states <folder> [--save-every <s>]] [--from-state <file>] [--until <s>] (RC-14, saved states, testing only) [--trace-limit <share> (row 11's sensitivity runs)] [--scratch]
import { rc14Testing } from './saved-states.ts'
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
import type { CaseKeyResult } from '../kernel/case/keys.ts'
import { caseMassView, rc01Diagnostics, rc01Keys, type Feed } from '../kernel/case/rc01.ts'
import { rc02EnvelopeElements, rc02EnvelopeKey, rc02EnvelopeSampled, rc02Keys, rc02Points, type EnvelopeOutcome } from '../kernel/case/rc02.ts'
import { rc03CaseInputsAtPin, rc03Keys, rc03Sampled, rc03Surge } from '../kernel/case/rc03.ts'
import { advanceSampled, createCaseSampler, type SampledVariable } from '../kernel/case/sampler.ts'
import type { F1TrainSubsystem } from '../kernel/network/subsystem-f1.ts'
import type { FieldEvent } from '../kernel/network/field.ts'
import type { NetworkFlows } from '../kernel/network/train/solve.ts'
import { loadPropertyTable, type PropertyTable } from '../kernel/properties/table-reader.ts'
import { setTraceLimit, traceRule } from '../kernel/properties/traces.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { runRc47Point, setTrialF2Settings, type Rc47PointRun, type Rc47StoppedPoint } from '../kernel/case/rc47.ts'
import { compileRc47, rc47Points, rc47ReceiptFields, rc47ScenarioPath, rc47Stopped, rc47Tables, type RunRc47Point } from './run-case-rc47.ts'
import { rangeEndCases, rangeEndOutcome } from './run-case-range-ends.ts'
import { rc52Ends, rc52EndsNotRun, runRc52End, type Rc52EndRun } from '../kernel/case/rc52.ts'
import { rc52EndsOf, rc52ReceiptFields, type Rc52EndOutcome } from './run-case-rc52.ts'
import { rc14Points } from '../kernel/case/rc14.ts'
import { transientCase, transientOutcome } from './run-case-s2-transient.ts'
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

/** One case run: its field runs, gate keys, receipt diagnostics, and the input files it read beyond the blocks (D-28). */
export interface CaseOutcome {
  readonly runs: ReadonlyArray<Awaited<ReturnType<typeof runField>>>
  /** Simulated seconds of each run. */
  readonly end_s: number
  readonly keys: ReadonlyArray<CaseKeyResult | CaseReceipt['keys'][number]>
  readonly diagnostics: unknown
  readonly inputFiles?: ReadonlyArray<{ readonly page: string; readonly pageSha256: string }>
  /** An S2 (F2) case: what the S1 path derives from `runs` (fidelity, perf, the table it read) and the S2 receipt fields. */
  readonly receipt?: { readonly fidelity: string; readonly perf: CaseReceipt['perf']; readonly tables: ReadonlyArray<{ readonly page: string; readonly pageSha256: string }>; readonly fields: Readonly<Record<string, unknown>> }
}
/** A registered case: how it runs and the `--substeps` values it admits besides 1. */
export interface CaseEntry {
  readonly substeps?: ReadonlyArray<number>
  /** The `--point` values the case admits (the first is the default); none: `--point` is refused. */
  readonly points?: ReadonlyArray<string>
  /** The case scenario when `--scenario` is not given (S1: rf1-case.json). */
  readonly scenario?: string
  readonly run: (context: { readonly scenario: { items: unknown[]; config: unknown; runLength_s: number }; readonly substeps: number; readonly points: ReadonlyArray<string>; readonly option: (name: string) => string | undefined; readonly commit: string }) => Promise<CaseOutcome>
}
type Run = Awaited<ReturnType<typeof runField>>
const perfOf = (runs: ReadonlyArray<Run>, end_s: number) => runs.map(run => ({ fieldLifePoint: run.feed.fieldLifePoint, simulated_s: end_s, wall_s: run.wall_s, cpu_s: run.cpu_s, scans: run.report.scans, restarts: run.report.restarts }))
const evidence = (run: Run) => ({ alarms: run.truth.alarms, events: run.events })
const platformsRow = (runs: ReadonlyArray<Run>) => runs[0]!.platforms.map(p => ({ plantId: p.plantId, process: p.process, ports: p.ports.length }))
const value = (results: ReadonlyArray<CaseKeyResult>, key: string) => { const found = results.find(k => k.key === key); return found?.status === 'measured' ? found.value : undefined }

/** The cases this build runs, keyed by case id (RC-02 once per field-life point; RC-03 and RC-02-envelope at F1).
 * A case added later registers here; the receipt is written the same way for every entry. */
export const caseRegistry: Readonly<Record<string, CaseEntry>> = {
  'RC-01': {
    run: async ({ scenario }) => {
      const runs = [await runField(scenario, scenario.runLength_s)]
      const rc01 = measureRc01(runs[0]!.truth.flows!, runs[0]!.feed)
      return { runs, end_s: scenario.runLength_s, keys: rc01.keys, diagnostics: { ...rc01.diagnostics, platforms: platformsRow(runs), ...evidence(runs[0]!) } }
    },
  },
  'RC-02': {
    run: async ({ scenario }) => {
      const runs: Run[] = []
      for (const point of rc02Points()) runs.push(await runField(scenario, scenario.runLength_s, point))
      const perf = perfOf(runs, scenario.runLength_s)
      const views = runs.map(run => caseMassView(run.truth.flows!, run.feed))
      return { runs, end_s: scenario.runLength_s, keys: rc02Keys(views), diagnostics: { points: views.map((view, k) => ({ fieldLifePoint: view.fieldLifePoint, ...rc01Diagnostics(view), perf: perf[k], ...evidence(runs[k]!) })), platforms: platformsRow(runs) } }
    },
  },
  'RC-03': {
    substeps: [2],
    run: async ({ scenario, substeps }) => {
      const inputs = rc03CaseInputsAtPin()
      const rc03 = (steps: number) => runField(scenario, inputs.simulationTime_s, undefined, { sampled: volumeId => rc03Sampled(inputs, volumeId), boundary: (table, feed) => rc03Surge(inputs, table, feed), substeps: steps })
      const runs = [await rc03(1)]
      const keys = rc03Keys(runs[0]!.summaries)
      const convergence = (twice: Run, keys2 = rc03Keys(twice.summaries)) => ({ substeps: 2, keys: keys2, change: keys.map(k => ({ key: k.key, change: (value(keys2, k.key) ?? Number.NaN) - (value(keys, k.key) ?? Number.NaN) })), perf: { wall_s: twice.wall_s, cpu_s: twice.cpu_s, ...twice.report } })
      const train = runs[0]!.field.get(runs[0]!.feed.plantId) as F1TrainSubsystem
      // RC-03's receipt lines: f(y₀), the split gas β at the end, the unbuilt scan members; --substeps 2: keys and change.
      const diagnostics = { startResidual: [...train.startResidual()], gasBeta: train.gasBeta(), unbuiltScanMembers: train.unbuiltScanMembers, summaries: runs[0]!.summaries, platforms: platformsRow(runs), ...evidence(runs[0]!), ...(substeps === 2 ? { convergence: convergence(await rc03(2)) } : {}) }
      // D-28: RC-03 read its case inputs from receipt input files, each checked by its sha256 at the pin.
      return { runs, end_s: inputs.simulationTime_s, keys, diagnostics, inputFiles: rc03CaseInputsMeta.sources.map(source => ({ page: source.file, pageSha256: source.sha256 })) }
    },
  },
  'RC-02-envelope': {
    // A point the F1 build or a validity event refuses leaves the key absent with its reason.
    run: async ({ scenario }) => {
      const runs: Run[] = [], outcomes: EnvelopeOutcome[] = []
      for (const point of rc02Points()) {
        const run = await runField(scenario, scenario.runLength_s, point, { sampled: volumeId => rc02EnvelopeSampled(volumeId, point) }).catch((error: Error) => { if (error instanceof ValidityEvent || error.message.startsWith('unsupported')) return error; throw error })
        if (run instanceof Error) { outcomes.push({ fieldLifePoint: point, refused: run.message }); continue }
        runs.push(run)
        outcomes.push({ fieldLifePoint: point, volumeId: run.volumeId, summaries: run.summaries })
      }
      const perf = perfOf(runs, scenario.runLength_s)
      return { runs, end_s: scenario.runLength_s, keys: [rc02EnvelopeKey(outcomes)], diagnostics: { points: outcomes.map(o => ('refused' in o ? o : { fieldLifePoint: o.fieldLifePoint, elements: rc02EnvelopeElements(o as Parameters<typeof rc02EnvelopeElements>[0]), summaries: o.summaries, perf: perf.find(row => row.fieldLifePoint === o.fieldLifePoint) })), platforms: platformsRow(runs) } }
    },
  },
  'RC-47': {
    points: rc47Points, scenario: rc47ScenarioPath,
    run: async ({ scenario, points }) => rc47Outcome(scenario, points, runRc47Point),
  },
  'RC-52': {
    scenario: rc47ScenarioPath,
    run: async ({ scenario, option }) => rc52Outcome(scenario, rc52EndsOf(option('end')), runRc52End),
  },
  // interfaces-rc53 §16: the S2 transient cases through tools/run-case-s2-transient.ts.
  'RC-53': { scenario: rc47ScenarioPath, run: async ({ scenario }) => transientOutcome(scenario, transientCase('RC-53'), ['rf1']) },
  'RC-14': { points: rc14Points, scenario: rc47ScenarioPath, run: async ({ scenario, points, option }) => transientOutcome(scenario, transientCase('RC-14', { traceOut: option('trace-out'), testing: rc14Testing(option) }), points) },
  ...Object.fromEntries(rangeEndCases.map(caseId => [caseId, { scenario: rc47ScenarioPath, run: context => rangeEndOutcome(caseId, context) } satisfies CaseEntry])),
}

/** RC-47 over its points with `runPoint` (kernel/case/rc47.ts, or a test double), each point timed on its own. A
 * validity event at a point (start, run or steady solve) stops that point only: the case did not run there, its keys
 * are absent with the event's reason. An unsupported (unbuilt) or any other error aborts the whole run. */
export const rc47Outcome = async (scenario: { items: unknown[]; config: unknown }, points: ReadonlyArray<string>, runPoint: RunRc47Point): Promise<CaseOutcome> => {
  const { waivers, ...compiled } = await compileRc47(scenario)
  const runs: Array<Rc47PointRun | Rc47StoppedPoint> = [], wall: number[] = [], cpu: number[] = []
  for (const pointId of points) {
    const cpu0 = cpuUsage(), wall0 = performance.now()
    try {
      runs.push(runPoint({ ...compiled, pointId }, () => cpuSeconds({ user: 0, system: 0 })))
    } catch (error) {
      if (!(error instanceof ValidityEvent)) throw error
      runs.push(rc47Stopped(pointId, error))
    }
    wall.push((performance.now() - wall0) / MS_PER_S)
    cpu.push(cpuSeconds(cpu0))
  }
  const { fidelity, keys, perf, diagnostics, ...fields } = rc47ReceiptFields(runs, wall, cpu)
  return { runs: [], end_s: perf.simulated_s, keys, diagnostics, receipt: { fidelity, perf, tables: rc47Tables(runs.flatMap(run => ('stopped' in run ? [] : [run.tableSha256]))), fields: { waivers, ...fields } } }
}

/** RC-52 over its ends with `runEnd` (kernel/case/rc52.ts, or a test double), each timed; a validity event stops its end
 * only. An end the owner ruled not to run (rc52EndsNotRun, D2-56) is never run, asked for or not, and is recorded with its ruling
 * (`notRunEnds`: the ruling table; a test of two run ends passes none). */
export const rc52Outcome = async (scenario: { items: unknown[]; config: unknown }, ends: ReadonlyArray<Parameters<typeof runRc52End>[1]>, runEnd: (input: Parameters<typeof runRc52End>[0], end: Parameters<typeof runRc52End>[1], cpu_s: () => number) => Rc52EndRun, notRunEnds: typeof rc52EndsNotRun = rc52EndsNotRun): Promise<CaseOutcome> => {
  const { waivers, ...compiled } = await compileRc47(scenario)
  const outcomes: Rc52EndOutcome[] = []
  for (const end of rc52Ends.filter(e => ends.includes(e) || notRunEnds[e] !== undefined)) {
    const notRun = notRunEnds[end]
    if (notRun !== undefined) { outcomes.push({ end, run: { notRun }, wall_s: 0, cpu_s: 0 }); continue }
    const cpu0 = cpuUsage(), wall0 = performance.now()
    let run: Rc52EndRun | ValidityEvent
    try { run = runEnd(compiled, end, () => cpuSeconds({ user: 0, system: 0 })) } catch (error) { if (!(error instanceof ValidityEvent)) throw error; run = error }
    outcomes.push({ end, run, wall_s: (performance.now() - wall0) / MS_PER_S, cpu_s: cpuSeconds(cpu0) })
  }
  const { fidelity, keys, perf, tables, fields, diagnostics } = rc52ReceiptFields(outcomes)
  return { runs: [], end_s: perf.simulated_s, keys, diagnostics, receipt: { fidelity, perf, tables, fields: { waivers, ...fields } } }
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
  const entry = caseRegistry[caseId]
  if (entry === undefined) throw new Error(`unsupported: case ${caseId} is not built in this run`)
  const substeps = Number(arg('substeps', '1'))
  if (substeps !== 1 && !(entry.substeps ?? []).includes(substeps)) throw new Error('unsupported: --substeps 2 is the RC-03 convergence diagnostic only')
  const points = process.argv.includes('--point') ? arg('point').split(',') : entry.points?.slice(0, 1) ?? []
  if (points.some(point => !(entry.points ?? []).includes(point))) throw new Error(`unsupported: --point ${points.join(',')} for ${caseId}; it admits ${(entry.points ?? []).join(', ') || 'no point'}`)
  const scenario = await Bun.file(arg('scenario', entry.scenario ?? defaultScenarioPath)).json()
  const git = (...args: string[]) => { const out = Bun.spawnSync(['git', ...args], { cwd: blocksDir }); if (out.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${out.stderr.toString()}`); return out.stdout.toString().trim() }
  const commit = git('rev-parse', 'HEAD')
  // SE-R04 (D2-32: receipts come from the final commit): uncommitted pack code refuses the receipt unless --scratch.
  const dirty = git('status', '--porcelain', '--', new URL('../../../', import.meta.url).pathname) // apps/world/src
  if (dirty !== '' && !process.argv.includes('--scratch')) throw new Error(`refused: uncommitted pack code, a receipt names ${commit} (give --scratch for a run that is not pin-valid):\n${dirty}`)
  const option = (name: string) => (process.argv.includes(`--${name}`) ? arg(name) : undefined)
  // TRIAL: `--trial newton=100,flash=10,step=1,blend=1000,lowDrop=100,halfLine=1` (rc47.ts), any of them, never pin-valid.
  const trial = option('trial')
  if (trial !== undefined) {
    if (!process.argv.includes('--scratch')) throw new Error('refused: --trial needs --scratch; its receipt is never pin-valid')
    const names = ['newton', 'flash', 'step', 'blend', 'lowDrop', 'halfLine'], given = trial.split(',').map(item => item.split('='))
    if (given.some(([name, value]) => !names.includes(name!) || !(Number(value) > 0))) throw new Error(`unsupported: --trial ${trial}; it takes ${names.join(', ')}, each with a number above 0`)
    setTrialF2Settings(Object.fromEntries(given.map(([name, value]) => [name, Number(value)])))
  }
  // Row 11's sensitivity runs (1e-15, 1e-13): the split's lower limit, set before any field is built and written to the receipt.
  const traceLimit = option('trace-limit')
  if (traceLimit !== undefined) setTraceLimit(Number(traceLimit))
  const { runs, end_s, keys, diagnostics, inputFiles = [], receipt } = await entry.run({ scenario, substeps, points, option, commit })
  const perf = perfOf(runs, end_s)
  const total = (name: 'simulated_s' | 'wall_s' | 'cpu_s' | 'scans' | 'restarts') => perf.reduce((sum, row) => sum + row[name], 0)
  const pages = new Map<string, string>()
  // SE-28: the fields the run built name the table they ran on; it is the pin's table artefact (petroKB path, sha256),
  // and the run consumed its owner page with it. An S2 case names its own (rc47Tables).
  const tables = [...new Set(runs.map(run => run.field.properties.tableSha256))]
  if (tables.some(sha256 => sha256 !== phasePropertiesTableS1Meta.tableSha256)) throw new Error(`the run's fields name property tables ${tables.join(', ')}, not the pin's ${phasePropertiesTableS1Meta.tableSha256}`)
  const table = receipt?.tables.slice() ?? [{ page: op01PropertyMethod.meta.page, pageSha256: op01PropertyMethod.meta.pageSha256 }, { page: phasePropertiesTableS1Meta.tablePath, pageSha256: phasePropertiesTableS1Meta.tableSha256 }]
  table.push(...inputFiles)
  for (const meta of [...read.values(), ...table]) {
    if ((pages.get(meta.page) ?? meta.pageSha256) !== meta.pageSha256) throw new Error(`${meta.page} read at two page hashes`)
    pages.set(meta.page, meta.pageSha256)
  }
  const pins = [...new Set([...read.values()].map(meta => meta.pin))]
  if (pins.length !== 1) throw new Error(`the run read blocks at ${pins.length} pins: ${pins.join(', ')}`)
  console.log(JSON.stringify(caseReceiptSchema.passthrough().parse({
    case: caseId.replace(/-envelope$/, ''),
    pin: pins[0],
    leitbild: { commit, ...(dirty === '' && trial === undefined ? {} : { dirty: true as const }) },
    fidelity: receipt?.fidelity ?? runs[0]!.field.fidelity,
    consumedPages: [...pages].sort().map(([page, sha256]) => ({ page, sha256 })),
    commands: rc01Commands,
    keys,
    ...(receipt === undefined ? { waivers: runs[0]!.waivers } : {}),
    perf: receipt?.perf ?? { simulated_s: total('simulated_s'), wall_s: total('wall_s'), cpu_s: total('cpu_s'), scans: total('scans'), restarts: total('restarts') },
    ...receipt?.fields,
    traceRule: { ...traceRule(), ruled: traceLimit === undefined },
    ...(trial === undefined ? {} : { trial }),
    diagnostics,
  }), null, 2))
}
if (import.meta.main) await main()
