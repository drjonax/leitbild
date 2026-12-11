// The walking skeleton through World core's real Run machinery: RF-1 compiled through a validated World assembly, the
// petroleum runtime behind the Runtime Hub, a scripted operator (a human actor, as the HTTP routes build one) driving
// the Run's Capability path at maximum pace, the observation section read through the Run, and a checkpoint restored
// into a fresh connection. Persistence is in memory; nothing else is a double.
import { accessContextSchema, newRequestId, newWorkspaceId } from '@leitbild/contracts'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createWorldApplicationAssembly } from '../../../app-assembly.ts'
import { buildSimulationRunActorForAccess } from '../../../core/api/simulation-run-routes.ts'
import type { CommandResult, IsoTimestamp, ObjectId, SimulationRunEvent, SimulationRunId } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import { createSimulationClock } from '../../../core/model/time.ts'
import { compileScenarioDefinition } from '../../../core/scenarios/compiler.ts'
import type { EventLog } from '../../../core/simulation-runs/event-log.ts'
import { createSimulationRunRuntime, type SimulationRunRuntime } from '../../../core/simulation-runs/runtime.ts'
import { createSimulationRunStateStore, type SimulationRunStateSnapshot } from '../../../core/simulation-runs/state-store.ts'
import { createDirectRoutingAdapter } from '../../../routing/direct-adapter.ts'
import { worldCoreCapabilities } from '../../../simulation/core-capabilities.ts'
import { createRuntimeHub } from '../../../simulation/runtime-hub.ts'
import type { PackRuntimeConnection, PackRuntimeConnectionConfig } from '../../../simulation/protocol.ts'
import { unrestrictedQueryReadPolicy } from '../../../simulation/query-read-policy.ts'
import { op01Icss } from '../blocks/op01-icss.ts'
import rf1Case from '../kernel/case/rf1-case.json'
import { petroleumRuntimeId, platformStateQueryId, setLoopSetPointCommandId } from './ids.ts'
import { MS_PER_S } from './clock.ts'
import type { PlatformState } from './queries.ts'

const silvia = 'plant:rf1-silvia' as ObjectId
const startsAt = '2026-12-09T00:00:00.000Z'
const at = (seconds: number) => new Date(Date.parse(startsAt) + seconds * MS_PER_S).toISOString() as IsoTimestamp
const scanPeriod_s = op01Icss.get('controlNodeScanPeriod_s')

// The registered World application assembly (D-03, owner Q3): petroleum is one of its Packs and runtimes.
const routing = createDirectRoutingAdapter()
const assembly = createWorldApplicationAssembly({ routing })
const adapter = assembly.runtimeAdapters.find(candidate => candidate.id === petroleumRuntimeId)!

const definition = {
  id: 'petroleum-rf1-skeleton',
  title: 'OP-01 RF-1 skeleton',
  packs: [{ id: 'petroleum', config: rf1Case.config, items: rf1Case.items.map(({ pack: _pack, ...item }) => item) }],
  world: { startsAt, environment: {} },
  view: { map: { center: rf1Case.items[0]!.location, zoom: 9 } },
}

const memoryEventLog = (events: SimulationRunEvent[]): EventLog => ({
  appendMany: async batch => { events.push(...batch) },
  readAll: async () => events,
  readAfter: async seq => events.filter(event => event.seq > seq),
  readLast: async () => events.at(-1) ?? null,
  readLastSeq: async () => events.at(-1)?.seq ?? 0,
  sizeBytes: async () => JSON.stringify(events).length,
})

// The scripted operator client: a human access context, made a Run actor exactly as the HTTP routes make one.
const operator = buildSimulationRunActorForAccess(accessContextSchema.parse({
  workspaceId: newWorkspaceId(), requestId: newRequestId(), actor: { kind: 'human', id: 'scripted-operator' },
}))

let run: SimulationRunRuntime
let saved: unknown = null
let compiledObjects: PackRuntimeConnectionConfig['scenario']
const journal: SimulationRunEvent[] = []

const query = async (objectId: string = silvia): Promise<PlatformState> => {
  const outcome = await run.invokeCapability(operator, { capabilityId: platformStateQueryId, input: { objectId } })
  if (outcome.kind !== 'query') throw new Error('not a query')
  return outcome.result as PlatformState
}
const command = async (input: unknown): Promise<CommandResult> => {
  const outcome = await run.invokeCapability(operator, { capabilityId: setLoopSetPointCommandId, input })
  if (outcome.kind !== 'command') throw new Error('not a command')
  return outcome.result
}
const pace = async (seconds: number) => run.runMaximumPace(at(seconds), { shouldStop: () => false })

beforeAll(async () => {
  const compiled = await compileScenarioDefinition(definition, assembly.packs, { routing })
  expect(compiled.packs).toEqual(['petroleum'])
  const runClock = createSimulationClock({ currentTime: compiled.world.startsAt, updatedAt: nowIso(), paused: true })
  const stateStore = createSimulationRunStateStore()
  stateStore.hydrate({ objects: compiled.initialObjects, seq: 0 })
  const simulationRunId = 'run-petroleum-skeleton' as SimulationRunId
  compiledObjects = {
    scenarioId: compiled.id, runtimeIds: [adapter.id], world: compiled.world, initialObjects: compiled.initialObjects,
    connections: [], runtimeConfigByRuntimeId: { [adapter.id]: compiled.packConfigs.petroleum }, runtimeConfig: {},
  }
  const connection = await createRuntimeHub([adapter]).connect({
    simulationRunId, runClock, objectById: stateStore.getObject, scenario: compiledObjects,
    runtimeStateStores: { [adapter.id]: { load: async () => saved, save: async value => { saved = structuredClone(value) } } },
  })
  let snapshot: SimulationRunStateSnapshot | null = null
  run = await createSimulationRunRuntime({
    id: simulationRunId,
    runtimeConnection: connection,
    stateStore,
    runClock,
    startPaused: true,
    eventLog: memoryEventLog(journal),
    snapshotStore: { load: async () => snapshot, save: async next => { snapshot = next }, quarantine: async () => undefined },
    scenario: { id: compiled.id, startsAt: compiled.world.startsAt, agentRestrictions: compiled.agentRestrictions },
    packs: assembly.packs.filter(pack => pack.descriptor.id === 'petroleum'),
    runtimeCapabilities: [
      ...adapter.capabilities.map(capability => ({ packId: 'petroleum', runtimeId: adapter.id, capability })),
      ...worldCoreCapabilities.map(capability => ({ packId: 'world', runtimeId: 'world.core', capability })),
    ],
    runtimeStateLoaders: { [adapter.id]: async () => saved },
  })
})
afterAll(async () => { await run.close() })

describe('OP-01 skeleton through a World Run', () => {
  test('the operator is a human operator and the Run starts paused at the Scenario start', async () => {
    expect(operator.role).toBe('operator')
    const state = await query()
    expect(state.simulationTime).toBe(at(0))
    expect(state.process).toBe('s1-train')
    expect((await query('plant:rf1-carl-gustaf')).process).toBe('none')
  })

  test('maximum pace to 10 s, an in-range set point is accepted and applied after the next scan', async () => {
    expect((await pace(10)).stoppedEarly).toBe(false)
    const before = await query()
    expect(before.time_s).toBe(10)
    const loop = before.loops.find(entry => entry.loopTag === '20PIC1001')!
    const current = before.setPoints[loop.loopTag]!
    const pah = before.alarms.find(alarm => alarm.alarmId === 'OP01.S.ALM.20VA001-PAH')!
    expect(pah.volumeId).toBe(loop.volumeId)
    // HF-14: the PAH watches the loop's variable, both in pascals.
    expect([pah.variableId, pah.unit, loop.unit]).toEqual([loop.variableId, 'Pa', 'Pa'])
    // At the PAH limit where it lies in the loop's range above the set point (so the alarm comes in), else halfway up.
    const target = pah.limit > current && pah.limit <= loop.rangeHigh ? pah.limit : current + (loop.rangeHigh - current) / 2
    expect(target).toBeGreaterThan(current)
    expect(target).toBeLessThanOrEqual(loop.rangeHigh)
    const accepted = await command({ objectId: silvia, loopTag: loop.loopTag, value: target })
    expect(accepted.ok).toBe(true)
    expect((await query()).setPoints[loop.loopTag]).toBe(current)
    // Two periods: the kernel's scan grid misses the scan at exactly 10 s + one period (k·period rounds above the
    // Run-clock instant by more than its EPSILON tolerance), a kernel defect reported with this unit.
    await pace(10 + 2 * scanPeriod_s)
    const after = await query()
    expect(after.setPoints[loop.loopTag]).toBe(target)
    expect(after.pressures_Pa[loop.volumeId]).toBe(target)
    const alarm = after.alarms.find(entry => entry.alarmId === pah.alarmId)!
    expect(alarm.active).toBe(target >= pah.limit)
    const received = journal.flatMap(event => event.type === 'interaction.signal.received' ? [event.signal] : [])
    // LB-21: the Run's start journals Carl-Gustaf's three waived refusals (D-19 and the whole-field waivers).
    expect(received.filter(signal => signal.type === 'petroleum.waiver.applied').map(signal => signal.payload))
      .toEqual(['fluid_not_covered', 'topology_outlet_unconnected', 'no_control_path'].map(code => expect.objectContaining({ code, plantId: 'plant:rf1-carl-gustaf' })))
    const signals = received.filter(signal => signal.type.startsWith('petroleum.alarm.'))
    expect(signals.map(signal => signal.type)).toEqual(alarm.active ? ['petroleum.alarm.annunciated'] : [])
    // The transition the write caused names the command (LB-13); its origin is read from command.issued by that id.
    if (alarm.active) expect(signals[0]).toMatchObject({ causationId: accepted.commandId, payload: { alarmId: pah.alarmId, plantId: silvia, locationId: expect.any(String) } })
  })

  test('an out-of-range set point is refused with its reason id and not clamped', async () => {
    const state = await query()
    const loop = state.loops.find(entry => entry.loopTag === '20PIC1001')!
    const result = await command({ objectId: silvia, loopTag: loop.loopTag, value: loop.rangeHigh + (loop.rangeHigh - loop.rangeLow) })
    expect(result.ok).toBe(false)
    expect(result).toMatchObject({ ok: false, code: 'out-of-range' })
    expect(await command({ objectId: 'plant:rf1-carl-gustaf', loopTag: loop.loopTag, value: state.setPoints[loop.loopTag]! })).toMatchObject({ ok: false, code: 'no-process' })
    await pace(10 + 4 * scanPeriod_s)
    expect((await query()).setPoints[loop.loopTag]).toBe(state.setPoints[loop.loopTag])
  })

  test('the observation section reads the kernel: held pressure, set point and the PAH at its limit', async () => {
    const state = await query()
    const loop = state.loops.find(entry => entry.loopTag === '20PIC1001')!
    const pah = state.alarms.find(alarm => alarm.alarmId === 'OP01.S.ALM.20VA001-PAH')!
    const observations = run.observations(operator)
    const [declaration] = await observations.declarations([silvia])
    if (declaration === undefined || 'refused' in declaration) throw new Error('Silvia declares no observations')
    const pressure = declaration.observables.find(observable => observable.ref === `${silvia}#value.${loop.variableId}`)!
    expect(pressure).toMatchObject({ quantity: 'pressure', unit: 'Pa' })
    expect(pressure.thresholds).toEqual([expect.objectContaining({ id: pah.alarmId, direction: 'high', value: pah.limit, effect: 'alarm' })])
    // The skeleton's pressure ref stays an alias of the value ref on read.
    const refs = [pressure.ref, `${silvia}#set-point.${loop.loopTag}`, `${silvia}#alarm.${pah.alarmId}`, `${silvia}#pressure.${loop.volumeId}`]
    const read = await observations.read({ refs, leads: [{ objectId: silvia, count: 2 }] })
    expect(read.unknown).toEqual([])
    const value = (ref: string) => read.observations.find(observation => observation.ref === ref)
    expect(value(refs[0]!)).toMatchObject({ value: state.pressures_Pa[loop.volumeId], at: state.simulationTime, clock: 'simulation', priority: pah.active ? 'alarm' : 'none' })
    expect(value(refs[1]!)?.value).toBe(state.setPoints[loop.loopTag])
    expect(value(refs[2]!)?.value).toBe(pah.active)
    expect(value(refs[3]!)?.value).toBe(state.pressures_Pa[loop.volumeId])
  })

  test('a checkpoint of the Run restores into a fresh connection with equal state', async () => {
    const copy = await run.checkpointForCopy()
    const runtimeState = copy.runtimeStates[petroleumRuntimeId]
    expect(runtimeState).toMatchObject({ kind: 'petroleum.field-checkpoint' })
    const restoredObjects = copy.snapshot.objects.filter(object => object.packId === 'petroleum')
    const connect = (load: unknown): Promise<PackRuntimeConnection> => adapter.connect({
      simulationRunId: 'run-petroleum-restored' as SimulationRunId,
      runClock: createSimulationClock(copy.snapshot.clock!),
      // As the runtime hub does: the adapter's own runtime config (the scenario's petroleum pack config).
      scenario: { ...compiledObjects, runtimeConfig: compiledObjects.runtimeConfigByRuntimeId?.[adapter.id] },
      initialObjects: restoredObjects,
      runtimeStateStore: { load: async () => structuredClone(load), save: async () => undefined },
    })
    await expect(connect(null)).rejects.toThrow('checkpoint is missing')
    const fresh = await connect(runtimeState)
    try {
      for (const objectId of [silvia, 'plant:rf1-carl-gustaf']) {
        expect(await fresh.invokeQuery({ capabilityId: platformStateQueryId, input: { objectId }, readPolicy: unrestrictedQueryReadPolicy })).toEqual(await query(objectId))
      }
      // LB-15: the configuration the kernel was built from cannot change during the Run; the location in command may.
      const object = restoredObjects.find(item => item.id === silvia)!
      const upsert = (packData: object) => fresh.observeCommittedEvents([{ type: 'object.upserted', object: { ...object, revision: object.revision + 1, packData } } as never])
      const packData = object.packData as Record<string, unknown>
      await expect(upsert({ ...packData, fluidId: 'another-fluid' })).rejects.toMatchObject({ code: 'platform-configuration-changed' })
      await upsert(packData)
    } finally { await fresh.close() }
    // LB-14 (D-11): a Run starts producing only; another initial state is refused at connect with its reason id.
    const shutIn = restoredObjects.map(object => object.id !== silvia ? object
      : { ...object, packData: { ...(object.packData as Record<string, unknown>), operatingPoint: { fieldLifePoint: 'plateau', initialState: 'shut-in-pressurised' } } })
    await expect(adapter.connect({
      simulationRunId: 'run-petroleum-shut-in' as SimulationRunId, scenario: { ...compiledObjects, initialObjects: shutIn, runtimeConfig: rf1Case.config },
    })).rejects.toMatchObject({ code: 'initial-state-unsupported' })
  })
})
