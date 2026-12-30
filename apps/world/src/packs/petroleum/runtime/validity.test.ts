// Boundary tests of the petroleum runtime adapter's AR-11 V6 path (LB-19, LB-20), its start journal of owner waivers
// (LB-21), its refusal of a version 1 checkpoint (SE-27), the kernel-stated alarm change after an F0 restore (LB-22),
// the runtime's own refusal ids (LB-25) and the connected S2 scenario at connect (LB-01). The connection is driven directly, as the runtime hub
// drives it; the field builder is the real kernel, wrapped by a test double where a validity event must be raised.
import { describe, expect, test } from 'bun:test'
import { nowIso } from '../../../core/model/index.ts'
import { createSimulationClock } from '../../../core/model/time.ts'
import type { CommandEnvelope, InteractionSignal, IsoTimestamp, OperationalObject, SimulationRunId } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import type { PackRuntimeConnection, PackRuntimeEmission, PackRuntimeEvent } from '../../../simulation/protocol.ts'
import { op01Icss } from '../blocks/op01-icss.ts'
import { fieldFromPlatforms } from '../kernel/case/field.ts'
import type { connectedFieldAt } from '../kernel/case/rc47.ts'
import rf1Case from '../kernel/case/rf1-case.json'
import rf1S2Case from '../kernel/case/rf1-s2-case.json'
import { UnsupportedError } from '../kernel/unsupported.ts'
import { createWorldApplicationAssembly } from '../../../app-assembly.ts'
import { compileScenarioDefinition } from '../../../core/scenarios/compiler.ts'
import { createDirectRoutingAdapter } from '../../../routing/direct-adapter.ts'
import { loadPropertyTable } from '../kernel/properties/table-reader.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { petroleumScenarioSupport } from '../scenario/index.ts'
import { createPetroleumPackRuntimeAdapter } from './adapter.ts'
import { MS_PER_S } from './clock.ts'
import { acknowledgeAlarmCommandId, platformStateQueryId, setLoopSetPointCommandId } from './ids.ts'
import type { PlatformState } from './queries.ts'
import { unrestrictedQueryReadPolicy } from '../../../simulation/query-read-policy.ts'

const startsAt = '2026-12-09T00:00:00.000Z'
const at = (seconds: number) => new Date(Date.parse(startsAt) + seconds * MS_PER_S).toISOString() as IsoTimestamp
const scanPeriod_s = op01Icss.get('controlNodeScanPeriod_s')
const silvia = 'plant:rf1-silvia'

const objects = async (): Promise<OperationalObject[]> => {
  const context = { at: startsAt, packConfigs: { petroleum: rf1Case.config } } as unknown as PackScenarioExpansionContext
  const all: OperationalObject[] = []
  for (const item of rf1Case.items) all.push(...(await petroleumScenarioSupport.expandItem(item as never, context)).objects)
  return all
}

const connect = async (buildField: typeof fieldFromPlatforms, extra: object = {}): Promise<PackRuntimeConnection> =>
  createPetroleumPackRuntimeAdapter({ buildField }).connect({
    simulationRunId: 'run-petroleum-validity' as SimulationRunId,
    scenario: {
      scenarioId: 'petroleum-validity', runtimeIds: ['petroleum.local'], world: { startsAt: startsAt as IsoTimestamp, environment: {} },
      initialObjects: await objects(), connections: [], runtimeConfig: rf1Case.config,
    },
    ...extra,
  })

const clockAt = (seconds: number) => ({ currentTime: at(seconds), paused: true, updatedAt: at(0) })
const signalsOf = (emissions: PackRuntimeEmission[]): InteractionSignal[] =>
  emissions.flatMap(emission => emission.events.flatMap(event => (event.type === 'interaction.signal' ? [event.signal] : [])))

describe('a validity event during advance (AR-11 V6, LB-19)', () => {
  // Test double: the real field, whose step raises split-not-converged at the third scan after leaving the field at
  // the second, as the kernel does (IC-13).
  const raiseAt_s = 3 * scanPeriod_s
  const raising: typeof fieldFromPlatforms = (platforms, options) => {
    const field = fieldFromPlatforms(platforms, options)
    return {
      ...field,
      advance: to_s => {
        if (to_s < raiseAt_s) return field.advance(to_s)
        field.advance(raiseAt_s - scanPeriod_s)
        throw new ValidityEvent('split-not-converged', 'test double: the split at 20VA001 did not converge')
      },
    }
  }

  test('is published with its reason id, the kernel stops advancing, commands are refused with the reason id', async () => {
    const connection = await connect(raising)
    const emissions: PackRuntimeEmission[] = []
    connection.subscribe(emission => { emissions.push(emission) })
    const state = async () => (await connection.invokeQuery({ capabilityId: platformStateQueryId, input: { objectId: silvia }, readPolicy: unrestrictedQueryReadPolicy })) as { time_s: number }
    try {
      await connection.advanceTo!(clockAt(10))
      const validity = signalsOf(emissions).filter(signal => signal.type === 'petroleum.validity.event')
      expect(validity).toHaveLength(1)
      expect(validity[0]).toMatchObject({ at: at(raiseAt_s - scanPeriod_s), payload: { reasonId: 'split-not-converged', time_s: raiseAt_s - scanPeriod_s } })
      expect((await state()).time_s).toBe(raiseAt_s - scanPeriod_s)
      // The Run moves on; the kernel does not, and publishes nothing more.
      const published = emissions.length
      await connection.advanceTo!(clockAt(20))
      expect(emissions).toHaveLength(published)
      expect((await state()).time_s).toBe(raiseAt_s - scanPeriod_s)
      // A validity event is model behaviour, not a runtime failure.
      expect(connection.health!()[0]!.state).toBe('ready')
      const command = { id: 'command-1', kind: setLoopSetPointCommandId, payload: { objectId: silvia, loopTag: '20PIC1001', value: 1 } } as unknown as CommandEnvelope
      expect(await connection.sendCommand(command, {} as never)).toMatchObject({ ok: false, code: 'split-not-converged' })
    } finally { await connection.close() }
  })
})

describe('an edge the kernel goes on over', () => {
  test('is published as a warning with its place, and the Run goes on', async () => {
    // Test double: the real F0 field, whose advance also gives one kernel warning.
    const connection = await connect((platforms, options) => {
      const field = fieldFromPlatforms(platforms, options), handlers: Array<(event: never) => void> = []
      return { ...field, subscribe: handler => { handlers.push(handler as never); return field.subscribe(handler) }, advance: to_s => {
        const report = field.advance(to_s)
        for (const h of handlers) h({ kind: 'warning', t_s: to_s, last_s: to_s, reasonId: 'layer-lost', volumeId: 'OP01.S.20VA005', subject: 'aqueous', message: 'test double', notShown: 'gas blow-by', standing: true } as never)
        return report
      } }
    })
    const emissions: PackRuntimeEmission[] = []
    connection.subscribe(emission => { emissions.push(emission) })
    try {
      await connection.advanceTo!(clockAt(1))
      expect(signalsOf(emissions).filter(signal => signal.type.startsWith('petroleum.validity.'))).toEqual([expect.objectContaining({
        type: 'petroleum.validity.warning', at: at(1), payload: { reasonId: 'layer-lost', volumeId: 'OP01.S.20VA005', subject: 'aqueous', message: 'test double', notShown: 'gas blow-by', standing: true, time_s: 1 },
      })])
      expect(connection.health!()[0]!.state).toBe('ready')
    } finally { await connection.close() }
  })
})

describe('a start outside the property table (LB-20)', () => {
  test('is refused with code = reasonId', async () => {
    const table = loadPropertyTable()
    // Test double: the pin's table with its pressure grid moved far above every hot-reference state.
    const shifted = { ...table, layout: { ...table.layout, grid: { ...table.layout.grid, pressure_Pa: table.layout.grid.pressure_Pa.map(p => p * 1e3) } } }
    await expect(connect((platforms, options) => fieldFromPlatforms(platforms, { ...options, propertyTable: shifted }))).rejects.toMatchObject({ code: 'outside-table' })
  })
})

describe('owner waivers at Run start (LB-21) and restore (SE-27)', () => {
  test('each waived entry is journaled with its plantId and scope with the first emission of a fresh Run', async () => {
    const connection = await connect(fieldFromPlatforms)
    const emissions: PackRuntimeEmission[] = []
    connection.subscribe(emission => { emissions.push(emission) })
    try {
      await connection.advanceTo!(clockAt(scanPeriod_s))
      const waivers = signalsOf(emissions).filter(signal => signal.type === 'petroleum.waiver.applied')
      expect(waivers.map(signal => signal.payload)).toEqual([
        expect.objectContaining({ code: 'fluid_not_covered', rule: 'AR-11', plantId: 'plant:rf1-carl-gustaf', scope: 'instance' }),
        expect.objectContaining({ code: 'topology_outlet_unconnected', rule: 'AR-01', plantId: 'plant:rf1-carl-gustaf', scope: 'field' }),
        expect.objectContaining({ code: 'no_control_path', rule: 'AR-10', plantId: 'plant:rf1-carl-gustaf', scope: 'field' }),
      ])
      expect(waivers.every(signal => signal.at === at(0))).toBe(true)
      await connection.advanceTo!(clockAt(2 * scanPeriod_s))
      expect(signalsOf(emissions).filter(signal => signal.type === 'petroleum.waiver.applied')).toHaveLength(3)
    } finally { await connection.close() }
  })

  test('a version 1 checkpoint is refused: create a new run', async () => {
    const v1 = { kind: 'petroleum.field-checkpoint', version: 1, fidelity: 'F0', time_s: 0, integrator: { id: 'scan-grid', state: [] }, subsystems: {} }
    await expect(connect(fieldFromPlatforms, {
      initialObjects: await objects(),
      runtimeStateStore: { load: async () => v1, save: async () => undefined },
    })).rejects.toThrow('Create a new run')
  })
})

const commandOf = (id: string, kind: string, payload: object) => ({ id, kind, payload }) as unknown as CommandEnvelope
const stateOf = async (connection: PackRuntimeConnection) => (await connection.invokeQuery({ capabilityId: platformStateQueryId, input: { objectId: silvia }, readPolicy: unrestrictedQueryReadPolicy })) as PlatformState

describe('an alarm return after an F0 restore (LB-22)', () => {
  test('is published as returned: the kernel states the change, the adapter infers nothing', async () => {
    let saved: unknown = null
    const first = await connect(fieldFromPlatforms, { runtimeStateStore: { load: async () => null, save: async (value: unknown) => { saved = structuredClone(value) } } })
    let pah: PlatformState['alarms'][number], loop: PlatformState['loops'][number]
    try {
      await first.advanceTo!(clockAt(scanPeriod_s))
      const state = await stateOf(first)
      pah = state.alarms.find(alarm => alarm.alarmId === 'OP01.S.ALM.20VA001-PAH')!
      loop = state.loops.find(entry => entry.loopTag === '20PIC1001')!
      expect([pah.unit, loop.unit, pah.variableId, pah.active]).toEqual(['Pa', 'Pa', loop.variableId, false])
      await first.checkpoint!()
    } finally { await first.close() }
    // Test double: the saved checkpoint with the PAH active (its limit lies above the loop's range, so no write raises it).
    const withActive = structuredClone(saved) as { subsystems: Record<string, { logic: { alarms: Array<{ alarmId: string; active: boolean; since_s?: number }> } }> }
    Object.assign(withActive.subsystems[silvia]!.logic.alarms.find(alarm => alarm.alarmId === pah.alarmId)!, { active: true, since_s: 0 })
    const fresh = await connect(fieldFromPlatforms, { initialObjects: await objects(), runtimeStateStore: { load: async () => structuredClone(withActive), save: async () => undefined } })
    const emissions: PackRuntimeEmission[] = []
    fresh.subscribe(emission => { emissions.push(emission) })
    try {
      expect((await stateOf(fresh)).alarms.find(alarm => alarm.alarmId === pah.alarmId)!.active).toBe(true)
      expect(await fresh.sendCommand(commandOf('command:lower', setLoopSetPointCommandId, { objectId: silvia, loopTag: loop.loopTag, value: loop.rangeLow }), {} as never)).toMatchObject({ ok: true })
      await fresh.advanceTo!(clockAt(4 * scanPeriod_s))
      expect(signalsOf(emissions).filter(signal => signal.type.startsWith('petroleum.alarm.'))).toEqual([expect.objectContaining({
        type: 'petroleum.alarm.returned',
        payload: expect.objectContaining({ alarmId: pah.alarmId, variableId: 'pressure.20VA001', unit: 'Pa', active: false, limit: pah.limit }),
      })])
    } finally { await fresh.close() }
  })
})

describe('the runtime\'s own refusal ids through sendCommand (LB-25)', () => {
  const cases: ReadonlyArray<{ code: string; kind: string; payload: object }> = [
    { code: 'unknown-command', kind: 'world.petroleum.no-such-command', payload: { objectId: silvia } },
    { code: 'invalid-command', kind: setLoopSetPointCommandId, payload: { objectId: silvia, loopTag: '20PIC1001', value: 'high' } },
    { code: 'unknown-platform', kind: setLoopSetPointCommandId, payload: { objectId: 'plant:nowhere', loopTag: '20PIC1001', value: 1 } },
    { code: 'no-process', kind: acknowledgeAlarmCommandId, payload: { objectId: 'plant:rf1-carl-gustaf', alarmId: 'OP01.S.ALM.20VA001-PAH' } },
    { code: 'acknowledgement-not-built', kind: acknowledgeAlarmCommandId, payload: { objectId: silvia, alarmId: 'OP01.S.ALM.20VA001-PAH' } },
  ]
  test('each refusal carries its id as the result code (F0)', async () => {
    const connection = await connect(fieldFromPlatforms)
    try {
      for (const c of cases) expect(await connection.sendCommand(commandOf(`command:${c.code}`, c.kind, c.payload), {} as never)).toMatchObject({ ok: false, code: c.code })
    } finally { await connection.close() }
  })
  test('kernel-advance-failed: an advance that raises other than a validity event', async () => {
    // Test double: the real field, whose advance raises a plain error.
    const failing: typeof fieldFromPlatforms = (platforms, options) => ({ ...fieldFromPlatforms(platforms, options), advance: () => { throw new Error('test double: advance failed') } })
    const connection = await connect(failing)
    try {
      expect(await connection.sendCommand(commandOf('command:failed', setLoopSetPointCommandId, { objectId: silvia, loopTag: '20PIC1001', value: 1 }), {} as never)).toMatchObject({ ok: false, code: 'kernel-advance-failed' })
    } finally { await connection.close() }
  })
})

describe('the connected RF-1 (stage S2) at connect (LB-01)', () => {
  const compile = async (items: typeof rf1S2Case.items) => {
    const routing = createDirectRoutingAdapter()
    const { packs } = createWorldApplicationAssembly({ routing })
    return compileScenarioDefinition({
      id: 'petroleum-rf1-s2', title: 'OP-01 RF-1 S2', world: { startsAt, environment: {} }, view: { map: { center: rf1S2Case.items[0]!.location!, zoom: 9 } },
      packs: [{ id: 'petroleum', config: rf1S2Case.config, items: items.map(({ pack: _pack, ...item }) => item) }],
    }, packs, { routing })
  }
  // Test double: records what the adapter builds the connected field from and stops there (the real start runs minutes).
  const built: Array<Parameters<typeof connectedFieldAt>[0]> = []
  const recording: typeof connectedFieldAt = input => { built.push(input); throw new Error('double: built') }
  const connectTo = async (compiled: Awaited<ReturnType<typeof compile>>) => createPetroleumPackRuntimeAdapter({ buildConnectedField: recording }).connect({
    simulationRunId: 'run-petroleum-rf1-s2' as SimulationRunId,
    scenario: { scenarioId: compiled.id, runtimeIds: ['petroleum.local'], world: compiled.world, initialObjects: compiled.initialObjects, connections: [], runtimeConfig: compiled.packConfigs.petroleum },
  }).then(() => undefined, (refused: unknown) => refused as Error)
  test('compiled through World, its connection objects are told apart from its platforms and build the connected field at rf1 (case-RC-47 Leitbild run)', async () => {
    expect((await connectTo(await compile(rf1S2Case.items)))?.message).toBe('double: built')
    expect(built.map(input => [input.pointId, input.platforms.map(p => p.plantId).sort(), input.connections.map(c => c.connectionKind).sort(), input.alarmIds])).toEqual([
      ['rf1', ['plant:rf1-carl-gustaf', 'plant:rf1-silvia'], ['chemical-umbilical', 'multiphase-pipeline', 'power-and-fibre-cable', 'water-injection-line'], []]])
  })
  test('a Run with shutdown logic arms its field, saves it, and a restored Run puts a new field at the saved point without arming it', async () => {
    const compiled = await compile(rf1S2Case.items), calls: unknown[] = []
    let held: unknown = null
    const point = { kind: 'petroleum.f2-restore-point', version: 1, state: { y: Float64Array.of(1) } }
    // Test double: the connected field's face to the adapter (a real one starts in a minute).
    const field = { fidelity: 'F2', subsystems: [], time_s: () => 0, subscribe: () => () => {}, advance: () => {}, arm: (a: { commands: unknown[] }) => { calls.push(['arm', a.commands]) }, restorePoint: () => point, restore: (p: { state: { y: Float64Array } }) => { calls.push(['restore', [...p.state.y]]) } }
    const connect = (restored: boolean, runtimeConfig: unknown) => createPetroleumPackRuntimeAdapter({ buildConnectedField: ((_: unknown, h: { mpPressureHeld?: true }) => { calls.push(['built', h?.mpPressureHeld]); return { field } }) as unknown as typeof connectedFieldAt }).connect({
      simulationRunId: 'run-petroleum-rf1-s2' as SimulationRunId, runtimeStateStore: { load: async () => JSON.parse(JSON.stringify(held)), save: async s => { held = s } }, ...(restored ? { initialObjects: compiled.initialObjects } : {}),
      scenario: { scenarioId: compiled.id, runtimeIds: ['petroleum.local'], world: compiled.world, initialObjects: compiled.initialObjects, connections: [], runtimeConfig: runtimeConfig as never },
    })
    const config = { ...(compiled.packConfigs.petroleum as object), shutdownLogic: true }
    await (await connect(false, config)).close()
    await (await connect(true, config)).close()
    expect(calls).toEqual([['built', true], ['arm', []], ['built', true], ['restore', [1]]])
    calls.length = 0; held = null
    await (await connect(false, compiled.packConfigs.petroleum)).close()
    expect(calls).toEqual([['built', undefined]])
  })
  test('a Run with the separation as parts builds the field so, and a restored one journals where a part of another version found another value', async () => {
    const compiled = await compile(rf1S2Case.items), chosen: unknown[] = [], signals: PackRuntimeEvent[] = []
    let held: unknown = null
    const point = { kind: 'petroleum.f2-restore-point', version: 1, state: {} }, jump = { partId: '20VA002', variableId: 'level.OP01.S.20VA002', unit: 'm', saved: 1.36, loaded: 1.42 }
    // Test double: the connected field's face to the adapter.
    const field = { fidelity: 'F2', subsystems: [], time_s: () => 0, subscribe: () => () => {}, advance: () => {}, arm: () => {}, restorePoint: () => point, restore: () => {}, loadJumps: () => [jump] }
    const config = { ...(compiled.packConfigs.petroleum as object), shutdownLogic: true, separation: 'simple' }
    const connect = (restored: boolean, runtimeConfig: unknown = config) => createPetroleumPackRuntimeAdapter({ buildConnectedField: ((_: unknown, h: { separation?: unknown }) => { chosen.push(h.separation); return { field } }) as unknown as typeof connectedFieldAt }).connect({
      simulationRunId: 'run-petroleum-rf1-s2' as SimulationRunId, runtimeStateStore: { load: async () => JSON.parse(JSON.stringify(held)), save: async s => { held = s } }, ...(restored ? { initialObjects: compiled.initialObjects } : {}),
      scenario: { scenarioId: compiled.id, runtimeIds: ['petroleum.local'], world: compiled.world, initialObjects: compiled.initialObjects, connections: [], runtimeConfig: runtimeConfig as never },
    })
    await (await connect(false)).close()
    const run = await connect(true)
    run.subscribe(event => { if (event.type === 'event.emission') signals.push(...event.events) })
    await run.advanceTo!(createSimulationClock({ currentTime: compiled.world.startsAt, updatedAt: nowIso(), paused: false }).read())
    await run.close()
    expect(chosen).toEqual([{ mpSeparator: 'simple' }, { mpSeparator: 'simple' }])
    expect(signals.map(e => (e as { signal: { type: string; payload: unknown } }).signal).map(({ type, payload }) => ({ type, payload }))).toEqual([{ type: 'petroleum.restore.jump', payload: { ...jump, time_s: 0 } }])
    await expect(connect(false, { ...config, shutdownLogic: undefined })).rejects.toThrow('separation needs shutdownLogic')
    chosen.length = 0; await (await connect(false, { ...config, blowdown: 'simple' })).close()
    expect(chosen).toEqual([{ mpSeparator: 'simple', blowdown: 'simple' }])
    for (const separation of [undefined, 'detailed']) await expect(connect(false, { ...config, separation, blowdown: 'simple' })).rejects.toThrow("blowdown needs separation 'simple'")
  })
  test('a connected field at a template range end is refused by name (a Run builds RF-1 at rf1)', async () => {
    const items = rf1S2Case.items.map(item => (item.id === 'plant:rf1-carl-gustaf' ? { ...item, parameters: { producers_count: 2 } } : item))
    const error = await connectTo(await compile(items as typeof rf1S2Case.items))
    expect(error).toBeInstanceOf(UnsupportedError)
    expect((error as UnsupportedError).unit).toBe('case-RC-48 to RC-50 in a Run')
  })
})
