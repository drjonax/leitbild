import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { createSimulationRunRealtimeManager, type ClientPerspective } from '../src/core/api/realtime.ts'
import type { SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import type { SimulationRunEventNotification } from '../src/core/simulation-runs/runtime.ts'
import type { RunRoles, SimulationRunId } from '../src/core/model/index.ts'
import type { PackRuntimeRealtimeMessage } from '../src/simulation/protocol.ts'

// Every batch of a Run was encoded once per connection (JSON.stringify of about 70 kB per socket per step), though
// connections that see the same receive the same text. A batch is now encoded once for each view and epoch, and its
// members are sent that one string, byte for byte the text each was sent before.

type Event = SimulationRunEventNotification['events'][number]
const runId = 'run-batch-text' as SimulationRunId
const upsert = (id: string, audience?: ReadonlyArray<string> | 'public'): Event =>
  ({ type: 'object.upserted', object: { id, revision: 1, ...(audience === undefined ? {} : { audience }) } }) as unknown as Event
const motion: PackRuntimeRealtimeMessage = { type: 'test.motion', at: 't1', payload: { packId: 'p', x: 1 } } as unknown as PackRuntimeRealtimeMessage

const sidedRoles: RunRoles = {
  roles: [
    { id: 'blue-crew', label: 'Blue crew', class: 'operator', sees: ['blue'] },
    { id: 'red-crew', label: 'Red crew', class: 'operator', sees: ['red'] },
    { id: 'control', label: 'Control', class: 'controller', sees: 'all' },
  ],
  presets: [],
  sides: [{ id: 'blue', label: 'Blue', colour: '#0000ff' }, { id: 'red', label: 'Red', colour: '#ff0000' }],
}
const openRoles: RunRoles = { roles: [{ id: 'crew', label: 'Crew', class: 'operator' }], presets: [] }

interface Screen { readonly name: string; readonly perspective: ClientPerspective | null }
const screen = (name: string, roleIds?: ReadonlyArray<string>, epoch = 1): Screen =>
  ({ name, perspective: roleIds === undefined ? null : { roleIds, epoch } })

const run = (roles: RunRoles | null) => {
  let handler: ((notification: SimulationRunEventNotification) => void) | null = null
  const runtime = {
    subscribe: (next: typeof handler) => { handler = next; return () => { handler = null } },
    snapshot: () => ({ seq: 4, scenario: { scenarioId: 'scenario-batch-text' }, objects: [] }),
    roles: () => roles,
    packs: () => [],
  }
  const registry = {
    workspaceId: 'workspace-batch-text',
    get: (id: SimulationRunId) => (id === runId ? runtime : undefined),
    acquireLease: () => () => {},
    screenJoined: async () => {},
    watching: () => {},
    loadedCompiledScenario: () => null,
  } as unknown as SimulationRunRegistry
  const sent = new Map<string, string[]>()
  const realtime = createSimulationRunRealtimeManager<Screen>({
    registry,
    send: (client, text) => { sent.set(client.name, [...(sent.get(client.name) ?? []), text]) },
    sendReady: () => {},
    perspectiveOf: client => client.perspective,
  })
  const emit = (events: Event[], realtimeMessages?: ReadonlyArray<PackRuntimeRealtimeMessage>): void => {
    handler!({ type: 'event.notification', events, ...(realtimeMessages === undefined ? {} : { realtimeMessages }) })
  }
  return { realtime, emit, sent: (name: string) => sent.get(name) ?? [] }
}

const context = { workspaceId: 'workspace-batch-text', simulationRunId: runId, scenarioId: 'scenario-batch-text', snapshotSeq: 4 }

// How many batch texts one emission encodes; the spy passes every call through unchanged.
let stringify: ReturnType<typeof spyOn> | null = null
const countEncodings = (action: () => void): number => {
  stringify = spyOn(JSON, 'stringify')
  action()
  const calls = stringify.mock.calls.length
  stringify.mockRestore()
  stringify = null
  return calls
}
afterEach(() => { stringify?.mockRestore(); stringify = null })

describe('a realtime batch is encoded once per group of connections that see the same', () => {
  test('a Run without roles encodes each batch once and sends every connection the same text as before', () => {
    const { realtime, emit, sent } = run(null)
    const screens = ['a', 'b', 'c', 'd'].map(name => screen(name))
    for (const each of screens) realtime.addClient(runId, each)
    const events = [upsert('plant:a'), upsert('plant:b')]
    expect(countEncodings(() => emit(events, [motion]))).toBe(2)
    const expected = [
      JSON.stringify({ type: 'events', ...context, events }),
      JSON.stringify({ type: 'runtime.realtime', ...context, messages: [motion] }),
    ]
    for (const each of screens) expect(sent(each.name)).toEqual(expected)
    // One string, not equal copies.
    expect(sent('b')[0]).toBe(sent('a')[0]!)
  })

  test('a role Run without sides encodes once per epoch: the epoch stamped on the text is the only difference', () => {
    const { realtime, emit, sent } = run(openRoles)
    const first = screen('first', ['crew'], 1), second = screen('second', ['crew'], 1), switched = screen('switched', ['crew'], 2)
    for (const each of [first, second, switched]) realtime.addClient(runId, each)
    const events = [upsert('plant:a')]
    expect(countEncodings(() => emit(events))).toBe(2)
    expect(sent('first')).toEqual([JSON.stringify({ type: 'events', ...context, events, epoch: 1 })])
    expect(sent('second')[0]).toBe(sent('first')[0]!)
    expect(sent('switched')).toEqual([JSON.stringify({ type: 'events', ...context, events, epoch: 2 })])
  })

  test('a sided Run encodes each view once: each side and the truth view get their own text, members of one share it', () => {
    const { realtime, emit, sent } = run(sidedRoles)
    const screens = [
      screen('blue-1', ['blue-crew']), screen('blue-2', ['blue-crew']),
      screen('red-1', ['red-crew']),
      screen('truth-1', ['control']), screen('truth-2', ['control']),
    ]
    for (const each of screens) realtime.addClient(runId, each)
    const blueUnit = upsert('unit:blue', ['blue']), redUnit = upsert('unit:red', ['red']), site = upsert('site', 'public')
    // Three event views, plus the runtime message to the truth view alone.
    expect(countEncodings(() => emit([blueUnit, redUnit, site], [motion]))).toBe(4)
    expect(sent('blue-1')).toEqual([JSON.stringify({ type: 'events', ...context, events: [blueUnit, site], epoch: 1 })])
    expect(sent('red-1')).toEqual([JSON.stringify({ type: 'events', ...context, events: [redUnit, site], epoch: 1 })])
    expect(sent('truth-1')).toEqual([
      JSON.stringify({ type: 'events', ...context, events: [blueUnit, redUnit, site], epoch: 1 }),
      JSON.stringify({ type: 'runtime.realtime', ...context, messages: [motion], epoch: 1 }),
    ])
    expect(sent('blue-2')[0]).toBe(sent('blue-1')[0]!)
    expect(sent('truth-2')).toEqual(sent('truth-1'))
    expect(sent('truth-2')[0]).toBe(sent('truth-1')[0]!)
  })

  test('a resting member of a group is not sent the group\'s text and hears its fold on waking, in its own epoch', () => {
    const { realtime, emit, sent } = run(openRoles)
    const awake = screen('awake', ['crew'], 1), resting = screen('resting', ['crew'], 1)
    realtime.addClient(runId, awake)
    realtime.addClient(runId, resting)
    realtime.rest(runId, resting, true)
    const events = [upsert('plant:a')]
    expect(countEncodings(() => emit(events))).toBe(1)
    expect(sent('awake')).toHaveLength(1)
    expect(sent('resting')).toEqual([])
    realtime.rest(runId, resting, false)
    expect(sent('resting')).toEqual([JSON.stringify({ type: 'events', ...context, events, epoch: 1 })])
  })
})
