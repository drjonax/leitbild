// RC-01 inside Leitbild (LB, plumbing; LB-10): the case scenario compiled through World's scenario compiler, a paused
// World Run with the petroleum runtime behind the Runtime Hub (the skeleton test's set-up), a scripted operator client
// (a `human` actor with the stable client id of W-03) issuing the case's command list at its times and advancing at
// maximum pace, then reading `world.petroleum.stream-flows` through the Run's Capability path. The same rc01 functions
// run over that answer and over the headless run (run-case.ts), and every value and element error is compared.
// RC-47 (`--case RC-47`, rf1 only; wire-rc47-leitbild): the connected RF-1 at F2 built at connect, advanced by the
// operator at maximum pace through rc47.ts's 60 s window, then `world.petroleum.field-closure` read; each segment's and
// the field's mass and energy closure (and the four keys over them) is compared with a headless runRc47Point.
// bun run src/packs/petroleum/tools/run-case-leitbild.ts [--case RC-01|RC-47] [--run-length <s>] [--scenario <json>]
import { accessContextSchema, newRequestId, newWorkspaceId } from '@leitbild/contracts'
import { cpuUsage } from 'node:process'
import { createWorldApplicationAssembly } from '../../../app-assembly.ts'
import { buildSimulationRunActorForAccess } from '../../../core/api/simulation-run-routes.ts'
import type { IsoTimestamp, SimulationRunEvent, SimulationRunId } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import { createSimulationClock } from '../../../core/model/time.ts'
import { compileScenarioDefinition } from '../../../core/scenarios/compiler.ts'
import { createSimulationRunRuntime } from '../../../core/simulation-runs/runtime.ts'
import { createSimulationRunStateStore, type SimulationRunStateSnapshot } from '../../../core/simulation-runs/state-store.ts'
import { createDirectRoutingAdapter } from '../../../routing/direct-adapter.ts'
import { worldCoreCapabilities } from '../../../simulation/core-capabilities.ts'
import { createRuntimeHub } from '../../../simulation/runtime-hub.ts'
import type { CaseKeyResult } from '../kernel/case/keys.ts'
import { rc47PreRun_s, runRc47Point, type closure } from '../kernel/case/rc47.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { fieldClosureQueryId, petroleumRuntimeId, streamFlowsQueryId } from '../runtime/ids.ts'
import type { answerFieldClosure, StreamFlows } from '../runtime/queries.ts'
import { cpuSeconds, defaultScenarioPath, measureRc01, platformsOf, rc01Commands, runHeadless, trainFeed } from './run-case.ts'
import { compileRc47, rc47ScenarioPath } from './run-case-rc47.ts'

export const scriptedOperatorClientId = 'xbuild-scripted-operator'
const startsAt = '2026-12-09T00:00:00.000Z'
const at = (seconds: number) => new Date(Date.parse(startsAt) + seconds * MS_PER_S).toISOString() as IsoTimestamp

/** A paused World Run of the case scenario with the registered assembly's petroleum runtime; persistence in memory. */
const startRun = async (scenario: { items: Array<Record<string, unknown>>; config: unknown }) => {
  const routing = createDirectRoutingAdapter()
  const assembly = createWorldApplicationAssembly({ routing })
  const adapter = assembly.runtimeAdapters.find(candidate => candidate.id === petroleumRuntimeId)!
  const compiled = await compileScenarioDefinition({
    id: 'petroleum-rf1-rc01',
    title: 'OP-01 RF-1 RC-01',
    packs: [{ id: 'petroleum', config: scenario.config, items: scenario.items.map(({ pack: _pack, ...item }) => item) }],
    world: { startsAt, environment: {} },
    view: { map: { center: scenario.items[0]!.location, zoom: 9 } }, // xbuild:literal map zoom, authoring only
  }, assembly.packs, { routing })
  const runClock = createSimulationClock({ currentTime: compiled.world.startsAt, updatedAt: nowIso(), paused: true })
  const stateStore = createSimulationRunStateStore()
  stateStore.hydrate({ objects: compiled.initialObjects, seq: 0 })
  const id = 'run-petroleum-rc01' as SimulationRunId
  let saved: unknown = null
  const connection = await createRuntimeHub([adapter]).connect({
    simulationRunId: id, runClock, objectById: stateStore.getObject,
    scenario: {
      scenarioId: compiled.id, runtimeIds: [adapter.id], world: compiled.world, initialObjects: compiled.initialObjects,
      connections: [], runtimeConfigByRuntimeId: { [adapter.id]: compiled.packConfigs.petroleum }, runtimeConfig: {},
    },
    runtimeStateStores: { [adapter.id]: { load: async () => saved, save: async value => { saved = structuredClone(value) } } },
  })
  const journal: SimulationRunEvent[] = []
  let snapshot: SimulationRunStateSnapshot | null = null
  const run = await createSimulationRunRuntime({
    id, runtimeConnection: connection, stateStore, runClock, startPaused: true,
    eventLog: {
      appendMany: async batch => { journal.push(...batch) },
      readAll: async () => journal,
      readAfter: async seq => journal.filter(event => event.seq > seq),
      readLast: async () => journal.at(-1) ?? null,
      readLastSeq: async () => journal.at(-1)?.seq ?? 0,
      sizeBytes: async () => JSON.stringify(journal).length,
    },
    snapshotStore: { load: async () => snapshot, save: async next => { snapshot = next }, quarantine: async () => undefined },
    scenario: { id: compiled.id, startsAt: compiled.world.startsAt, agentRestrictions: compiled.agentRestrictions },
    packs: assembly.packs.filter(pack => pack.descriptor.id === 'petroleum'),
    runtimeCapabilities: [
      ...adapter.capabilities.map(capability => ({ packId: 'petroleum', runtimeId: adapter.id, capability })),
      ...worldCoreCapabilities.map(capability => ({ packId: 'world', runtimeId: 'world.core', capability })),
    ],
    runtimeStateLoaders: { [adapter.id]: async () => saved },
  })
  return { run, objects: compiled.initialObjects.filter(object => object.packId === 'petroleum') }
}

/** The scripted operator client (W-03): a `human` actor with the stable client id. */
const scriptedOperator = () => buildSimulationRunActorForAccess(accessContextSchema.parse({
  workspaceId: newWorkspaceId(), requestId: newRequestId(),
  actor: { kind: 'human', id: scriptedOperatorClientId }, client: { id: scriptedOperatorClientId, kind: 'api' },
}))

/** Per key: status and reason agreement, the largest absolute difference of the value and of each element error. */
export const compareKeys = (inLeitbild: ReadonlyArray<CaseKeyResult>, headless: ReadonlyArray<CaseKeyResult>) => {
  if (inLeitbild.map(k => k.key).join() !== headless.map(k => k.key).join()) throw new Error('the two runs report different key sets')
  return inLeitbild.map((a, i) => {
    const b = headless[i]!
    if (a.status === 'absent' || b.status === 'absent') return { key: a.key, status: `${a.status}/${b.status}`, agree: a.status === b.status && JSON.stringify(a) === JSON.stringify(b) }
    const names = (key: typeof a) => key.elements.map(e => `${e.element}@${e.fieldLifePoint}`)
    if (names(a).join() !== names(b).join()) return { key: a.key, status: 'measured', agree: false, reason: 'element sets differ' }
    const elements = Object.fromEntries(names(a).map((name, j) => [name, Math.abs(a.elements[j]!.error - b.elements[j]!.error)]))
    const valueDifference = Math.abs(a.value - b.value)
    const largestElementDifference = Math.max(...Object.values(elements))
    return { key: a.key, status: 'measured', agree: valueDifference === 0 && largestElementDifference === 0, valueDifference, largestElementDifference, elements }
  })
}

/** RC-01 to end_s inside a World Run, compared with the headless run of the same scenario. */
export const runRc01InLeitbild = async (scenario: { items: Array<Record<string, unknown>>; config: unknown }, end_s: number) => {
  const headless = await runHeadless(scenario, end_s)
  const { run, objects } = await startRun(scenario)
  const operator = scriptedOperator()
  try {
    const cpu0 = cpuUsage()
    const wall0 = performance.now()
    const pace = async (seconds: number) => {
      if ((await run.runMaximumPace(at(seconds), { shouldStop: () => false })).stoppedEarly) throw new Error(`the Run stopped before ${seconds} s: ${run.failure()}`)
    }
    const commandResults: Array<Awaited<ReturnType<typeof run.invokeCapability>>> = []
    for (const command of rc01Commands) {
      await pace(command.t_s)
      commandResults.push(await run.invokeCapability(operator, { capabilityId: command.command, input: command.input }))
    }
    await pace(end_s)
    const feed = trainFeed(platformsOf(objects))
    const outcome = await run.invokeCapability(operator, { capabilityId: streamFlowsQueryId, input: { objectId: feed.plantId } })
    if (outcome.kind !== 'query') throw new Error(`${streamFlowsQueryId} answered as a ${outcome.kind}`)
    const flows = outcome.result as StreamFlows
    const wall_s = (performance.now() - wall0) / MS_PER_S
    const cpu_s = cpuSeconds(cpu0)
    if (flows.time_s !== end_s) throw new Error(`the stream flows are at ${flows.time_s} s, not ${end_s} s`)
    const toMap = (record: Record<string, number[]>) => new Map(Object.entries(record).map(([id, n]) => [id, Float64Array.from(n)]))
    const leitbild = measureRc01({ streams: toMap(flows.streams), boundaries: toMap(flows.boundaries), entry: Float64Array.from(flows.entry), imposed: flows.imposed }, feed)
    const keys = compareKeys(leitbild.keys, headless.keys)
    const diagnosticsAgree = JSON.stringify(leitbild.diagnostics) === JSON.stringify(headless.diagnostics)
    return {
      case: 'RC-01',
      client: { actorId: operator.id, role: operator.role, clientId: scriptedOperatorClientId },
      runLength_s: end_s,
      simulationTime: flows.simulationTime,
      commands: rc01Commands.map((command, i) => ({ ...command, result: commandResults[i] })),
      pass: diagnosticsAgree && keys.every(key => key.agree),
      differences: { keys, diagnosticsAgree },
      leitbild: { keys: leitbild.keys, perf: { simulated_s: end_s, wall_s, cpu_s } },
      headless: { keys: headless.keys, perf: { simulated_s: end_s, wall_s: headless.wall_s, cpu_s: headless.cpu_s, scans: headless.report.scans } },
    }
  } finally { await run.close() }
}

type Closure = ReturnType<typeof closure>
/** Per element (segment or field) and per key (the largest element, as rc47.ts forms it): Leitbild, headless, |difference|. */
export const compareClosure = (inLeitbild: Closure, headless: Closure) => {
  if (inLeitbild.map(e => e.element).join() !== headless.map(e => e.element).join()) throw new Error('the two runs report different closure elements')
  const value = (name: string, a: number, b: number) => ({ value: name, leitbild: a, headless: b, difference: Math.abs(a - b) })
  const keyOf = (c: Closure, pick: (e: Closure[number]) => number, field: boolean) => Math.max(...c.filter(e => (e.element === 'field') === field).map(pick))
  const keys = ([['rc47FieldMassClosureError_fraction', 'mass_fraction', true], ['rc47FieldEnergyClosureError_K', 'energy_K', true], ['rc47SegmentMassClosureError_fraction', 'mass_fraction', false], ['rc47SegmentEnergyClosureError_K', 'energy_K', false]] as const)
    .map(([key, q, field]) => value(key, keyOf(inLeitbild, e => e[q], field), keyOf(headless, e => e[q], field)))
  const elements = inLeitbild.flatMap((a, i) => [value(`${a.element} mass_fraction`, a.mass_fraction, headless[i]!.mass_fraction), value(`${a.element} energy_K`, a.energy_K, headless[i]!.energy_K)])
  return { keys, elements }
}

/** RC-47 at rf1 inside a World Run, compared with a headless runRc47Point of the same scenario on the same commit. */
export const runRc47InLeitbild = async (scenario: { items: Array<Record<string, unknown>>; config: unknown }) => {
  const cpuHeadless0 = cpuUsage(), wallHeadless0 = performance.now()
  const headless = runRc47Point({ ...(await compileRc47(scenario)), pointId: 'rf1' }, () => cpuSeconds({ user: 0, system: 0 }))
  const headlessPerf = { wall_s: (performance.now() - wallHeadless0) / MS_PER_S, cpu_s: cpuSeconds(cpuHeadless0) }
  const cpu0 = cpuUsage(), wall0 = performance.now()
  const { run } = await startRun(scenario)
  const operator = scriptedOperator()
  try {
    if ((await run.runMaximumPace(at(rc47PreRun_s), { shouldStop: () => false })).stoppedEarly) throw new Error(`the Run stopped before ${rc47PreRun_s} s: ${run.failure()}`)
    const outcome = await run.invokeCapability(operator, { capabilityId: fieldClosureQueryId, input: {} })
    if (outcome.kind !== 'query') throw new Error(`${fieldClosureQueryId} answered as a ${outcome.kind}`)
    const read = outcome.result as ReturnType<typeof answerFieldClosure>
    if (read.time_s !== rc47PreRun_s) throw new Error(`the closure is at ${read.time_s} s, not ${rc47PreRun_s} s`)
    const perf = { wall_s: (performance.now() - wall0) / MS_PER_S, cpu_s: cpuSeconds(cpu0) }
    const differences = compareClosure(read.elements as Closure, (headless.diagnostics as { closure: Closure }).closure)
    return {
      case: 'RC-47', pointId: 'rf1', client: { actorId: operator.id, role: operator.role, clientId: scriptedOperatorClientId }, simulationTime: read.simulationTime,
      steadiness: { leitbild: { steady: read.steady, maxScaledResidual: read.maxScaledResidual, iterations: read.iterations }, headless: headless.steadiness },
      pass: [...differences.keys, ...differences.elements].every(v => v.difference === 0), differences,
      perf: { leitbild: { simulated_s: rc47PreRun_s, ...perf }, headless: { simulated_s: rc47PreRun_s, ...headlessPerf, phases: headless.phases } },
    }
  } finally { await run.close() }
}

if (import.meta.main) {
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined }
  const caseId = arg('case') ?? 'RC-01'
  if (caseId !== 'RC-01' && caseId !== 'RC-47') throw new Error(`run-case-leitbild runs RC-01 and RC-47 (rf1), not ${caseId}`)
  const scenario = await Bun.file(arg('scenario') ?? (caseId === 'RC-47' ? rc47ScenarioPath : defaultScenarioPath)).json()
  const runLength = arg('run-length')
  console.log(JSON.stringify(caseId === 'RC-47' ? await runRc47InLeitbild(scenario) : await runRc01InLeitbild(scenario, runLength === undefined ? scenario.runLength_s : Number(runLength)), null, 2))
}
