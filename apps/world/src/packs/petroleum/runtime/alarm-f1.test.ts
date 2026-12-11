// The alarm emission path at F1 through a World Run (D-29): RF-1 compiled with `fidelity: 'F1'`, the petroleum runtime
// behind the Runtime Hub, a scripted operator on the Run's Capability path at maximum pace. 20LIC1001 in manual at a low
// output lets 20VA001's oil bay rise to its LAH (output 0.1, LAH near 38 s; fix-split-f1); the annunciation is a Run
// signal; the operator acknowledges it and puts the loop back in auto, and it returns to normal. Output 0 then drives
// the downstream network to its validity event, which still publishes `petroleum.validity.event` at F1 (D-24).
import { accessContextSchema, newRequestId, newWorkspaceId } from '@leitbild/contracts'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createWorldApplicationAssembly } from '../../../app-assembly.ts'
import { buildSimulationRunActorForAccess } from '../../../core/api/simulation-run-routes.ts'
import type { CommandResult, InteractionSignal, IsoTimestamp, ObjectId, SimulationRunEvent, SimulationRunId } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import { createSimulationClock } from '../../../core/model/time.ts'
import { compileScenarioDefinition } from '../../../core/scenarios/compiler.ts'
import { createSimulationRunRuntime, type SimulationRunRuntime } from '../../../core/simulation-runs/runtime.ts'
import { createSimulationRunStateStore } from '../../../core/simulation-runs/state-store.ts'
import { createDirectRoutingAdapter } from '../../../routing/direct-adapter.ts'
import { worldCoreCapabilities } from '../../../simulation/core-capabilities.ts'
import { createRuntimeHub } from '../../../simulation/runtime-hub.ts'
import { op01Icss } from '../blocks/op01-icss.ts'
import rf1Case from '../kernel/case/rf1-case.json'
import { MS_PER_S } from './clock.ts'
import { acknowledgeAlarmCommandId, petroleumRuntimeId, platformStateQueryId, setLoopModeCommandId } from './ids.ts'
import type { PlatformState } from './queries.ts'

const silvia = 'plant:rf1-silvia' as ObjectId
const startsAt = '2026-12-09T00:00:00.000Z'
const at = (seconds: number) => new Date(Date.parse(startsAt) + seconds * MS_PER_S).toISOString() as IsoTimestamp
const scanPeriod_s = op01Icss.get('controlNodeScanPeriod_s')
const lah = 'OP01.S.ALM.20VA001-oil-bay-LAH'
const loopTag = '20LIC1001'

const routing = createDirectRoutingAdapter()
const assembly = createWorldApplicationAssembly({ routing })
const adapter = assembly.runtimeAdapters.find(candidate => candidate.id === petroleumRuntimeId)!
const definition = {
  id: 'petroleum-rf1-f1-alarm',
  title: 'OP-01 RF-1 at F1: the alarm emission path',
  packs: [{ id: 'petroleum', config: { ...rf1Case.config, fidelity: 'F1' }, items: rf1Case.items.map(({ pack: _pack, ...item }) => item) }],
  world: { startsAt, environment: {} },
  view: { map: { center: rf1Case.items[0]!.location, zoom: 9 } },
}
const operator = buildSimulationRunActorForAccess(accessContextSchema.parse({
  workspaceId: newWorkspaceId(), requestId: newRequestId(), actor: { kind: 'human', id: 'scripted-operator' },
}))

let run: SimulationRunRuntime
let now = 0
const journal: SimulationRunEvent[] = []
const query = async (): Promise<PlatformState> => {
  const outcome = await run.invokeCapability(operator, { capabilityId: platformStateQueryId, input: { objectId: silvia } })
  if (outcome.kind !== 'query') throw new Error('not a query')
  return outcome.result as PlatformState
}
const command = async (capabilityId: string, input: object): Promise<CommandResult> => {
  const outcome = await run.invokeCapability(operator, { capabilityId, input: { objectId: silvia, ...input } })
  if (outcome.kind !== 'command') throw new Error('not a command')
  return outcome.result
}
const pace = async (seconds: number) => { now = seconds; return run.runMaximumPace(at(seconds), { shouldStop: () => false }) }
type Payload = { readonly alarmId?: string; readonly phase?: string; readonly time_s: number }
const signals = (prefix: string): Array<InteractionSignal & { readonly payload: Payload }> => journal.flatMap(event => (event.type === 'interaction.signal.received' && event.signal.type.startsWith(prefix) ? [event.signal as InteractionSignal & { readonly payload: Payload }] : []))
const phaseOf = async () => (await query()).alarms.find(alarm => alarm.alarmId === lah)!.phase
/** Paces one second at a time until `done`, at most `limit_s` more. */
const paceUntil = async (done: () => boolean | Promise<boolean>, limit_s: number) => {
  const end = now + limit_s
  while (!(await done()) && now < end) await pace(now + 1)
}

beforeAll(async () => {
  const compiled = await compileScenarioDefinition(definition, assembly.packs, { routing })
  const runClock = createSimulationClock({ currentTime: compiled.world.startsAt, updatedAt: nowIso(), paused: true })
  const stateStore = createSimulationRunStateStore()
  stateStore.hydrate({ objects: compiled.initialObjects, seq: 0 })
  const simulationRunId = 'run-petroleum-f1-alarm' as SimulationRunId
  const scenario = {
    scenarioId: compiled.id, runtimeIds: [adapter.id], world: compiled.world, initialObjects: compiled.initialObjects,
    connections: [], runtimeConfigByRuntimeId: { [adapter.id]: compiled.packConfigs.petroleum }, runtimeConfig: {},
  }
  const connection = await createRuntimeHub([adapter]).connect({
    simulationRunId, runClock, objectById: stateStore.getObject, scenario,
    runtimeStateStores: { [adapter.id]: { load: async () => null, save: async () => { throw new Error('an F1 field saves no checkpoint (RC-40)') } } },
  })
  run = await createSimulationRunRuntime({
    id: simulationRunId, runtimeConnection: connection, stateStore, runClock, startPaused: true,
    eventLog: {
      appendMany: async batch => { journal.push(...batch) }, readAll: async () => journal, readAfter: async seq => journal.filter(event => event.seq > seq),
      readLast: async () => journal.at(-1) ?? null, readLastSeq: async () => journal.at(-1)?.seq ?? 0, sizeBytes: async () => JSON.stringify(journal).length,
    },
    snapshotStore: { load: async () => null, save: async () => undefined, quarantine: async () => undefined },
    scenario: { id: compiled.id, startsAt: compiled.world.startsAt, agentRestrictions: compiled.agentRestrictions },
    packs: assembly.packs.filter(pack => pack.descriptor.id === 'petroleum'),
    runtimeCapabilities: [
      ...adapter.capabilities.map(capability => ({ packId: 'petroleum', runtimeId: adapter.id, capability })),
      ...worldCoreCapabilities.map(capability => ({ packId: 'world', runtimeId: 'world.core', capability })),
    ],
    runtimeStateLoaders: { [adapter.id]: async () => null },
  })
})
afterAll(async () => { await run.close() })

describe('OP-01 F1 alarm emission path through a World Run (D-29)', () => {
  test('manual 20LIC1001 → oil-bay LAH annunciated → acknowledged → auto → normal', async () => {
    expect(await phaseOf()).toBe('normal')
    expect(await command(acknowledgeAlarmCommandId, { alarmId: lah })).toMatchObject({ ok: false, code: 'not-unacknowledged' })
    expect(await command(setLoopModeCommandId, { loopTag: '20PIC1001', mode: 'manual' })).toMatchObject({ ok: false, code: 'mode-not-allowed' })
    expect(await command(setLoopModeCommandId, { loopTag, mode: 'manual', output: 1.5 })).toMatchObject({ ok: false, code: 'out-of-range' })
    expect((await command(setLoopModeCommandId, { loopTag, mode: 'manual', output: 0.1 })).ok).toBe(true)
    await paceUntil(() => signals('petroleum.alarm.').some(signal => signal.payload.alarmId === lah), 120)
    const [annunciated] = signals('petroleum.alarm.')
    expect(annunciated).toMatchObject({ type: 'petroleum.alarm.annunciated', payload: { alarmId: lah, plantId: silvia, active: true, phase: 'activeUnacknowledged' } })
    const annunciated_s = annunciated!.payload.time_s
    expect(annunciated_s).toBeGreaterThan(30)
    expect(annunciated_s).toBeLessThan(45)
    expect(await phaseOf()).toBe('activeUnacknowledged')

    const ack = await command(acknowledgeAlarmCommandId, { alarmId: lah })
    expect(ack.ok).toBe(true)
    expect(await command(acknowledgeAlarmCommandId, { alarmId: lah })).toMatchObject({ ok: false, code: 'not-unacknowledged' })
    await pace(now + 2 * scanPeriod_s)
    expect(await phaseOf()).toBe('activeAcknowledged')
    expect(signals('petroleum.alarm.').at(-1)).toMatchObject({ type: 'petroleum.alarm.acknowledged', causationId: ack.commandId, payload: { alarmId: lah, active: true, phase: 'activeAcknowledged' } })

    expect((await command(setLoopModeCommandId, { loopTag, mode: 'auto' })).ok).toBe(true)
    await paceUntil(async () => (await phaseOf()) === 'normal', 600)
    expect(await phaseOf()).toBe('normal')
    expect(signals('petroleum.alarm.').filter(signal => signal.payload.alarmId === lah).map(signal => [signal.type, signal.payload.phase]))
      .toEqual([['petroleum.alarm.annunciated', 'activeUnacknowledged'], ['petroleum.alarm.acknowledged', 'activeAcknowledged'], ['petroleum.alarm.returned', 'normal']])
    const times = signals('petroleum.alarm.').filter(signal => signal.payload.alarmId === lah).map(signal => `${signal.payload.phase} ${Number(signal.payload.time_s).toFixed(1)} s`)
    console.log(`wire-rc03: ${lah}: ${times.join(' → ')}`)
  }, 120_000)

  test('a validity event at F1 still publishes petroleum.validity.event and commands are refused with its reason id', async () => {
    // 20LIC1001 shut: the downstream network has no fixed point (fix-split-f1), the kernel's event stops the step.
    expect((await command(setLoopModeCommandId, { loopTag, mode: 'manual', output: 0 })).ok).toBe(true)
    await paceUntil(() => signals('petroleum.validity.').length > 0, 60)
    expect(signals('petroleum.validity.')).toEqual([expect.objectContaining({ type: 'petroleum.validity.event', payload: expect.objectContaining({ reasonId: 'network-not-converged' }) })])
    expect(await command(acknowledgeAlarmCommandId, { alarmId: lah })).toMatchObject({ ok: false, code: 'network-not-converged' })
  }, 60_000)
})
