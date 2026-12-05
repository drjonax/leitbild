import { describe, expect, test } from 'bun:test'
import { createRestFold, createSimulationRunRealtimeManager, REST_FOLD_MAX, type RealtimeOutboundMessage } from '../src/core/api/realtime.ts'
import type { SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import type { SimulationRunEventNotification } from '../src/core/simulation-runs/runtime.ts'
import type { SimulationRunId } from '../src/core/model/index.ts'
import type { PackRuntimeRealtimeMessage } from '../src/simulation/protocol.ts'

// Six screens of one Run out of sight still received its every event batch (60 kB/s for the off-site power item:
// four plant objects upserted whole every second). A connection whose screens are all out of sight rests: the Run
// folds what happens and sends the fold when one is in sight again.

type Event = SimulationRunEventNotification['events'][number]
const upsert = (id: string, revision: number): Event => ({ type: 'object.upserted', object: { id, revision } }) as unknown as Event
const deleted = (id: string): Event => ({ type: 'object.deleted', objectId: id }) as unknown as Event
const clock = (at: string): Event => ({ type: 'clock.updated', clock: { at } }) as unknown as Event
const signal = (n: number): Event => ({ type: 'interaction.signal.received', signal: { n } }) as unknown as Event
const runId = 'run-rest' as SimulationRunId
const packChanged = (revision: number): PackRuntimeRealtimeMessage => ({ type: 'pack.data.changed', at: 't2', payload: { packId: 'p', revision } }) as unknown as PackRuntimeRealtimeMessage

const run = () => {
  let handler: ((notification: SimulationRunEventNotification) => void) | null = null
  let loaded = true
  const watches: Array<readonly [SimulationRunId, boolean]> = []
  let seq = 1
  const runtime = {
    subscribe: (next: typeof handler) => { handler = next; return () => { handler = null } },
    snapshot: () => ({ seq, scenario: { scenarioId: 'scenario-rest' }, objects: [] }),
    roles: () => null,
    packs: () => [],
  }
  const registry = {
    workspaceId: 'workspace-rest',
    get: (id: SimulationRunId) => (id === runId && loaded ? runtime : undefined),
    acquireLease: () => () => {},
    screenJoined: async () => {},
    watching: (id: SimulationRunId, watched: boolean) => { watches.push([id, watched]) },
    loadedCompiledScenario: () => null,
  } as unknown as SimulationRunRegistry
  const sent = new Map<string, RealtimeOutboundMessage[]>()
  const realtime = createSimulationRunRealtimeManager<string>({
    registry,
    send: (client, text) => { sent.set(client, [...(sent.get(client) ?? []), JSON.parse(text) as RealtimeOutboundMessage]) },
    sendReady: () => {},
    perspectiveOf: () => null,
  })
  const emit = (events: Event[], realtimeMessages?: SimulationRunEventNotification['realtimeMessages']): void => {
    seq += 1
    handler!({ type: 'event.notification', events, ...(realtimeMessages === undefined ? {} : { realtimeMessages }) })
  }
  return { realtime, emit, sent: (client: string) => sent.get(client) ?? [], seq: () => seq, watches, setLoaded: (next: boolean) => { loaded = next } }
}

describe('a resting connection hears what it missed, folded, when it wakes', () => {
  test('nothing is sent at rest; waking sends each object\'s last state, the last clock and every other event in order', () => {
    const { realtime, emit, sent, seq } = run()
    realtime.addClient(runId, 'resting')
    realtime.addClient(runId, 'awake')
    realtime.rest(runId, 'resting', true)
    emit([upsert('plant:a', 1), upsert('plant:b', 1), clock('t1')])
    emit([signal(1), upsert('plant:a', 2), clock('t2')])
    emit([deleted('plant:b'), upsert('plant:c', 1)], [packChanged(1), packChanged(2)])
    expect(sent('resting')).toEqual([])
    expect(sent('awake')).toHaveLength(4)
    realtime.rest(runId, 'resting', false)
    const [events, messages] = sent('resting')
    expect(events).toMatchObject({ type: 'events', simulationRunId: runId, snapshotSeq: seq(), events: [signal(1), upsert('plant:a', 2), clock('t2'), deleted('plant:b'), upsert('plant:c', 1)] })
    expect(messages).toMatchObject({ type: 'runtime.realtime', messages: [{ type: 'pack.data.changed', payload: { packId: 'p', revision: 2 } }] })
    // awake again, it hears every batch as it comes
    emit([upsert('plant:a', 3)])
    expect(sent('resting')).toHaveLength(3)
  })

  test('a rest with nothing missed sends nothing on waking; waking awake, or resting when not attached, changes nothing', () => {
    const { realtime, emit, sent } = run()
    realtime.addClient(runId, 'screen')
    realtime.rest(runId, 'screen', false)
    realtime.rest(runId, 'stranger', true)
    realtime.rest(runId, 'screen', true)
    realtime.rest(runId, 'screen', false)
    expect(sent('screen')).toEqual([])
    emit([upsert('plant:a', 1)])
    expect(sent('screen')).toHaveLength(1)
  })

  test('a fold that outgrows its bound wakes the connection by itself', () => {
    const { realtime, emit, sent } = run()
    realtime.addClient(runId, 'screen')
    realtime.rest(runId, 'screen', true)
    for (let n = 0; n < REST_FOLD_MAX; n++) emit([signal(n)])
    expect(sent('screen')).toEqual([])
    emit([signal(REST_FOLD_MAX)])
    expect(sent('screen')).toHaveLength(1)
    expect((sent('screen')[0] as unknown as { readonly events: Event[] }).events).toHaveLength(REST_FOLD_MAX + 1)
    emit([signal(-1)])
    expect(sent('screen')).toHaveLength(2)
  })

  test('a connection that leaves at rest leaves its fold', () => {
    const { realtime, emit, sent } = run()
    realtime.addClient(runId, 'screen')
    realtime.rest(runId, 'screen', true)
    emit([upsert('plant:a', 1)])
    realtime.removeClient(runId, 'screen')
    realtime.addClient(runId, 'screen')
    realtime.rest(runId, 'screen', false)
    expect(sent('screen')).toEqual([])
  })
})

describe('the Run hears whether any screen of it is in sight', () => {
  test('in sight while any connection is awake; told on each change only, and again for each Run it loads', () => {
    const { realtime, watches, setLoaded } = run()
    realtime.addClient(runId, 'a')
    realtime.addClient(runId, 'b')
    realtime.rest(runId, 'a', true)
    expect(watches).toEqual([[runId, true]])
    realtime.rest(runId, 'b', true)
    realtime.rest(runId, 'b', true)
    expect(watches).toEqual([[runId, true], [runId, false]])
    realtime.rest(runId, 'a', false)
    expect(watches.at(-1)).toEqual([runId, true])
    // The last awake connection leaves: none in sight.
    realtime.removeClient(runId, 'a')
    expect(watches.at(-1)).toEqual([runId, false])
    realtime.removeClient(runId, 'b')
    expect(watches).toHaveLength(4)
    // A Run closed and loaded again under its connections is told afresh.
    realtime.addClient(runId, 'c')
    expect(watches.at(-1)).toEqual([runId, true])
    setLoaded(false)
    realtime.reconcile()
    setLoaded(true)
    realtime.reconcile()
    expect(watches.slice(-2)).toEqual([[runId, true], [runId, true]])
  })
})

describe('the fold', () => {
  test('an object deleted and upserted again stands at its last place', () => {
    const fold = createRestFold()
    fold.addEvents([upsert('a', 1), upsert('b', 1), deleted('a'), signal(1), upsert('a', 2)])
    expect(fold.events()).toEqual([upsert('b', 1), signal(1), upsert('a', 2)])
    expect(fold.size()).toBe(3)
  })
})
