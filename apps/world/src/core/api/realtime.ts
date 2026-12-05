import type { SimulationRunRegistry } from '../simulation-runs/registry.ts'
import type { SimulationRunEventNotification } from '../simulation-runs/runtime.ts'
import type { SimulationRunStateSnapshot } from '../simulation-runs/state-store.ts'
import { eventVisibleTo } from '../simulation-runs/event-audience.ts'
import { pageEventsOf, pageObjectsOf } from '../packs/page-objects.ts'
import { sideViewOfCompiledScenario, sideViewOfSnapshot } from '../simulation-runs/side-view.ts'
import { isSideView, seesForRoleSet, type CompiledScenario, type ObjectAudience, type ObjectId, type RoleSees, type RunRoles, type SimulationRunId, type SimulationClockState } from '../model/index.ts'
import type { PackRuntimeRealtimeMessage } from '../../simulation/protocol.ts'
import type { WorkspaceId } from '@leitbild/contracts'

type RealtimeMessageContext = Omit<RealtimeReadyMessage, 'type' | 'clock' | 'epoch' | 'roleIds' | 'snapshot' | 'compiledScenario'>

/**
 * A role-Run connection's perspective: the role set it holds and the epoch
 * that set began. Every message it receives carries that epoch, so a screen
 * can tell messages of its current role set from late ones of an older set.
 * A connection to a Run without roles has no perspective epoch.
 */
export interface ClientPerspective {
  readonly roleIds: ReadonlyArray<string>
  readonly epoch: number
}

interface RealtimeSubscription {
  readonly runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>
  readonly unsubscribe: () => void
  context: RealtimeMessageContext
}

interface SubscriptionReconciliation {
  readonly runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>> | null
  readonly changed: boolean
}

export interface RealtimeStatus {
  readonly websocketClientCount: number
  readonly subscribedSimulationRunCount: number
  readonly simulationRuns: ReadonlyArray<{
    readonly id: SimulationRunId
    readonly websocketClientCount: number
  }>
}

export interface RealtimeReadyMessage {
  readonly type: 'realtime.ready'
  readonly workspaceId: WorkspaceId
  readonly simulationRunId: SimulationRunId
  readonly scenarioId?: string
  readonly snapshotSeq: number
  readonly clock?: SimulationClockState
  /**
   * Role Runs only: the perspective epoch, its role set, and a fresh snapshot
   * and Compiled Scenario that replace every Run store the screen keeps.
   */
  readonly epoch?: number
  readonly roleIds?: ReadonlyArray<string>
  readonly snapshot?: SimulationRunStateSnapshot
  readonly compiledScenario?: CompiledScenario
}

export interface RealtimeEventBatchMessage {
  readonly type: 'events'
  readonly workspaceId: WorkspaceId
  readonly simulationRunId: SimulationRunId
  readonly scenarioId?: string
  readonly snapshotSeq: number
  readonly events: SimulationRunEventNotification['events']
  readonly epoch?: number
}

export interface RealtimeRuntimeMessageBatch {
  readonly type: 'runtime.realtime'
  readonly workspaceId: WorkspaceId
  readonly simulationRunId: SimulationRunId
  readonly scenarioId?: string
  readonly snapshotSeq: number
  readonly messages: ReadonlyArray<PackRuntimeRealtimeMessage>
  readonly epoch?: number
}

export type RealtimeOutboundMessage = RealtimeEventBatchMessage | RealtimeRuntimeMessageBatch

export interface SimulationRunRealtimeManager<Client> {
  readonly addClient: (simulationRunId: SimulationRunId, client: Client) => void
  readonly removeClient: (simulationRunId: SimulationRunId, client: Client) => void
  /** Answers a connection whose perspective just changed with a fresh ready snapshot in its new epoch. */
  readonly sendReady: (simulationRunId: SimulationRunId, client: Client) => void
  /**
   * A connection whose screens are all out of sight rests: what the Run does meanwhile is folded (createRestFold)
   * instead of sent, and waking sends the fold at once. A fold that outgrows REST_FOLD_MAX wakes the connection.
   */
  readonly rest: (simulationRunId: SimulationRunId, client: Client, resting: boolean) => void
  /** How many connections hold each role, for the public presence route. */
  readonly roleHolders: (simulationRunId: SimulationRunId) => Readonly<Record<string, number>>
  readonly reconcile: () => void
  readonly status: () => RealtimeStatus
  readonly stop: () => void
}

export const emptyRealtimeStatus = (): RealtimeStatus => ({
  websocketClientCount: 0,
  subscribedSimulationRunCount: 0,
  simulationRuns: [],
})

const realtimeStatusFromClients = <Client>(
  clientsBySimulationRun: ReadonlyMap<SimulationRunId, ReadonlySet<Client>>,
  subscribedSimulationRunCount: number,
): RealtimeStatus => {
  const simulationRuns = [...clientsBySimulationRun.entries()]
    .map(([id, clients]) => ({ id, websocketClientCount: clients.size }))
    .sort((left, right) => left.id.localeCompare(right.id))
  return {
    websocketClientCount: simulationRuns.reduce((count, item) => count + item.websocketClientCount, 0),
    subscribedSimulationRunCount,
    simulationRuns,
  }
}

/** The entries a resting connection's fold holds at most before it wakes by itself. */
export const REST_FOLD_MAX = 2_000

/**
 * What a resting connection missed, in the order it would have heard it, folded: an object's last upsert or its
 * deletion stands for every change of it before (each upsert carries the whole object), the last clock for every
 * clock before, and a runtime message for every earlier one of its type and Pack; every other event is kept.
 */
export const createRestFold = () => {
  type Event = SimulationRunEventNotification['events'][number]
  const events = new Map<string, Event>()
  const messages = new Map<string, PackRuntimeRealtimeMessage>()
  let kept = 0
  const put = <Value>(map: Map<string, Value>, key: string, value: Value): void => {
    map.delete(key)
    map.set(key, value)
  }
  const eventKey = (event: Event): string => {
    if (event.type === 'object.upserted') return `object:${event.object.id}`
    if (event.type === 'object.deleted') return `object:${event.objectId}`
    if (event.type === 'clock.updated') return 'clock'
    kept += 1
    return `event:${kept}`
  }
  const messageKey = (message: PackRuntimeRealtimeMessage): string => {
    const payload = message.payload as { readonly packId?: unknown } | null
    return `${message.type}:${typeof payload === 'object' && payload !== null && typeof payload.packId === 'string' ? payload.packId : ''}`
  }
  return {
    addEvents: (batch: ReadonlyArray<Event>): void => { for (const event of batch) put(events, eventKey(event), event) },
    addMessages: (batch: ReadonlyArray<PackRuntimeRealtimeMessage>): void => { for (const message of batch) put(messages, messageKey(message), message) },
    size: (): number => events.size + messages.size,
    events: (): ReadonlyArray<Event> => [...events.values()],
    messages: (): ReadonlyArray<PackRuntimeRealtimeMessage> => [...messages.values()],
  }
}

type RestFold = ReturnType<typeof createRestFold>

/**
 * One batch's wire text, encoded once for each epoch it is sent in: every connection that receives this batch in the
 * same epoch (or without one) gets the same string. Text only differs where the epoch stamped on it does.
 */
const createBatchText = (message: RealtimeOutboundMessage): ((epoch: number | null) => string) => {
  const texts = new Map<number | null, string>()
  return epoch => {
    const known = texts.get(epoch)
    if (known !== undefined) return known
    const text = JSON.stringify(epoch === null ? message : { ...message, epoch })
    texts.set(epoch, text)
    return text
  }
}

type BatchText = ReturnType<typeof createBatchText>

export const createSimulationRunRealtimeManager = <Client>(config: {
  readonly registry: SimulationRunRegistry
  /** Sends a connection a batch's wire text; connections that receive the same batch in the same epoch share one string. */
  readonly send: (client: Client, text: string) => void
  readonly sendReady: (client: Client, message: RealtimeReadyMessage, runtime: RealtimeSubscription['runtime']) => void
  readonly perspectiveOf: (client: Client) => ClientPerspective | null
}): SimulationRunRealtimeManager<Client> => {
  const clientsBySimulationRun = new Map<SimulationRunId, Set<Client>>()
  const subscriptionsBySimulationRun = new Map<SimulationRunId, RealtimeSubscription>()
  const releasesByClient = new Map<Client, { readonly simulationRunId: SimulationRunId; readonly release: () => void }>()
  // The connections at rest, with what each missed so far.
  const restingClients = new Map<Client, { readonly simulationRunId: SimulationRunId; fold: RestFold }>()
  // What each Run's registry was last told of its screens (`watching`), with the loaded Run it was told for.
  const watchTold = new Map<SimulationRunId, { readonly runtime: RealtimeSubscription['runtime'] | null; readonly watched: boolean }>()

  /**
   * The registry hears whether a Run is in sight: while any connection to it is awake. A connection rests when every
   * page it carries is out of sight (shared-run-socket.ts), so a Run nobody looks at holds its clock (registry
   * `watching`, shared-screens Runs only). It is told again for each Run it loads, as a Run not loaded is not held.
   */
  const noteWatch = (simulationRunId: SimulationRunId): void => {
    const clients = clientsBySimulationRun.get(simulationRunId)
    const watched = clients !== undefined && [...clients].some(client => !restingClients.has(client))
    const runtime = subscriptionsBySimulationRun.get(simulationRunId)?.runtime ?? null
    const told = watchTold.get(simulationRunId)
    if (clients === undefined) {
      // Its last connection left: out of sight, unless it was so already.
      watchTold.delete(simulationRunId)
      if (told?.watched !== false) config.registry.watching(simulationRunId, false)
      return
    }
    if (told !== undefined && told.watched === watched && told.runtime === runtime) return
    watchTold.set(simulationRunId, { runtime, watched })
    config.registry.watching(simulationRunId, watched)
  }

  const releaseClientLease = (client: Client): void => {
    const lease = releasesByClient.get(client)
    if (!lease) return
    lease.release()
    releasesByClient.delete(client)
  }

  const ensureClientLease = (simulationRunId: SimulationRunId, client: Client): void => {
    const lease = releasesByClient.get(client)
    if (lease?.simulationRunId === simulationRunId) return
    lease?.release()
    releasesByClient.set(client, {
      simulationRunId,
      release: config.registry.acquireLease(simulationRunId, 'realtime'),
    })
  }

  const messageContextForRuntime = (
    simulationRunId: SimulationRunId,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
  ): RealtimeMessageContext => {
    const snapshot = runtime.snapshot()
    return {
      workspaceId: config.registry.workspaceId,
      simulationRunId,
      ...(snapshot.scenario?.scenarioId === undefined ? {} : { scenarioId: snapshot.scenario.scenarioId }),
      snapshotSeq: snapshot.seq,
    }
  }

  const epochOf = (client: Client): number | null => config.perspectiveOf(client)?.epoch ?? null

  /** What a connection missed at rest, sent when it wakes: the folded events, then the folded runtime messages. */
  const sendFold = (simulationRunId: SimulationRunId, client: Client, fold: RestFold): void => {
    const runtime = subscriptionsBySimulationRun.get(simulationRunId)?.runtime
    if (runtime === undefined) return
    const context = messageContextForRuntime(simulationRunId, runtime)
    const events = fold.events(), messages = fold.messages()
    if (events.length > 0) config.send(client, createBatchText({ type: 'events', ...context, events })(epochOf(client)))
    if (messages.length > 0) config.send(client, createBatchText({ type: 'runtime.realtime', ...context, messages })(epochOf(client)))
  }

  /** A message to one connection: its batch's text sent, or the message folded while it rests. */
  const deliver = (client: Client, message: RealtimeOutboundMessage, text: BatchText): void => {
    const resting = restingClients.get(client)
    if (resting === undefined) {
      config.send(client, text(epochOf(client)))
      return
    }
    if (message.type === 'events') resting.fold.addEvents(message.events)
    else resting.fold.addMessages(message.messages)
    if (resting.fold.size() <= REST_FOLD_MAX) return
    restingClients.delete(client)
    sendFold(resting.simulationRunId, client, resting.fold)
  }

  /**
   * What a connection to a sided Run sees: its role set's union. A sided Run
   * admits connections only with a role set; one without would see nothing.
   */
  const seesOf = (declaration: RunRoles, client: Client): RoleSees => {
    const perspective = config.perspectiveOf(client)
    return perspective === null ? [] : seesForRoleSet(declaration, perspective.roleIds)
  }

  /** The audience of an object an event names: from this batch first, then the committed projection. */
  const audienceResolver = (
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
    events: SimulationRunEventNotification['events'],
  ): ((objectId: ObjectId) => ObjectAudience | undefined) => {
    let committed: ReadonlyMap<ObjectId, ObjectAudience | undefined> | null = null
    const inBatch = new Map<ObjectId, ObjectAudience | undefined>()
    for (const event of events) if (event.type === 'object.upserted') inBatch.set(event.object.id, event.object.audience)
    return objectId => {
      if (inBatch.has(objectId)) return inBatch.get(objectId)
      committed ??= new Map(runtime.snapshot().objects.map(object => [object.id, object.audience]))
      return committed.get(objectId)
    }
  }

  /**
   * A sided Run sends each distinct view its own batch, filtered once per
   * view and encoded once per epoch within it: truth views everything, side
   * views the events their sides see and no runtime realtime messages. An
   * empty batch is not sent.
   */
  const broadcastBySide = (
    declaration: RunRoles,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
    clients: ReadonlySet<Client>,
    messageContext: RealtimeMessageContext,
    notification: SimulationRunEventNotification,
  ): void => {
    const groups = new Map<string, { readonly sees: RoleSees; readonly clients: Client[] }>()
    for (const client of clients) {
      const sees = seesOf(declaration, client)
      const key = sees === 'all' ? '*' : sees.join(',')
      const group = groups.get(key) ?? { sees, clients: [] }
      group.clients.push(client)
      groups.set(key, group)
    }
    const audienceOf = audienceResolver(runtime, notification.events)
    for (const { sees, clients: members } of groups.values()) {
      const events = sees === 'all' ? notification.events : notification.events.filter(event => eventVisibleTo(event, sees, audienceOf))
      if (events.length > 0) {
        const message: RealtimeEventBatchMessage = { type: 'events', ...messageContext, events }
        const text = createBatchText(message)
        for (const client of members) deliver(client, message, text)
      }
      if (isSideView(sees) || !notification.realtimeMessages || notification.realtimeMessages.length === 0) continue
      const message: RealtimeRuntimeMessageBatch = { type: 'runtime.realtime', ...messageContext, messages: notification.realtimeMessages }
      const text = createBatchText(message)
      for (const client of members) deliver(client, message, text)
    }
  }

  const broadcastToSimulationRun = (
    simulationRunId: SimulationRunId,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
    runNotification: SimulationRunEventNotification,
  ): void => {
    const subscription = subscriptionsBySimulationRun.get(simulationRunId)
    if (subscription?.runtime !== runtime) return
    const clients = clientsBySimulationRun.get(simulationRunId)
    if (!clients) return
    // Pages receive each upserted object in its page form, as their Run read carries it.
    const notification = { ...runNotification, events: pageEventsOf(runtime.packs(), runNotification.events) }
    const messageContext = notification.events.length > 0
      ? messageContextForRuntime(simulationRunId, runtime)
      : subscription.context
    subscription.context = messageContext
    const declaration = runtime.roles()
    if (declaration?.sides !== undefined) {
      broadcastBySide(declaration, runtime, clients, messageContext, notification)
      return
    }
    if (notification.events.length > 0) {
      const message: RealtimeEventBatchMessage = {
        type: 'events',
        ...messageContext,
        events: notification.events,
      }
      const text = createBatchText(message)
      for (const client of clients) deliver(client, message, text)
    }
    if (notification.realtimeMessages && notification.realtimeMessages.length > 0) {
      const message: RealtimeRuntimeMessageBatch = {
        type: 'runtime.realtime',
        ...messageContext,
        messages: notification.realtimeMessages,
      }
      const text = createBatchText(message)
      for (const client of clients) deliver(client, message, text)
    }
  }

  const pageSnapshot = (runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>, view: SimulationRunStateSnapshot): SimulationRunStateSnapshot =>
    ({ ...view, objects: pageObjectsOf(runtime.packs(), view.objects) })

  const readyMessageForRuntime = (
    simulationRunId: SimulationRunId,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
    client: Client,
  ): RealtimeReadyMessage => {
    const snapshot = runtime.snapshot()
    const perspective = config.perspectiveOf(client)
    const declaration = runtime.roles()
    // A side view's ready carries only its allow-listed picture.
    const sees = declaration === null || perspective === null ? 'all' : seesForRoleSet(declaration, perspective.roleIds)
    const compiledScenario = perspective === null ? null : config.registry.loadedCompiledScenario(simulationRunId)
    return {
      type: 'realtime.ready',
      ...messageContextForRuntime(simulationRunId, runtime),
      ...(snapshot.clock === undefined ? {} : { clock: snapshot.clock }),
      ...(perspective === null || compiledScenario === null ? {} : {
        epoch: perspective.epoch,
        roleIds: perspective.roleIds,
        snapshot: pageSnapshot(runtime, isSideView(sees) ? sideViewOfSnapshot(snapshot, sees) : snapshot),
        compiledScenario: isSideView(sees) ? sideViewOfCompiledScenario(compiledScenario, sees) : compiledScenario,
      }),
    }
  }

  const sendReadyToSimulationRun = (
    simulationRunId: SimulationRunId,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
  ): void => {
    const clients = clientsBySimulationRun.get(simulationRunId)
    if (!clients) return
    for (const client of clients) sendReadyToClient(simulationRunId, runtime, client)
  }

  const sendReadyToClient = (
    simulationRunId: SimulationRunId,
    runtime: NonNullable<ReturnType<SimulationRunRegistry['get']>>,
    client: Client,
  ): void => {
    // A ready starts the connection afresh: what it missed at rest before is superseded.
    const resting = restingClients.get(client)
    if (resting !== undefined) resting.fold = createRestFold()
    config.sendReady(client, readyMessageForRuntime(simulationRunId, runtime, client), runtime)
  }

  /**
   * A screen holding roles is attached: a new Run that waits for its first
   * one starts playing (`registry.screenJoined`). A failure to start it is
   * logged and the Run stays paused, still waiting: the next screen that joins
   * retries, and the Host can play it.
   */
  const noteScreens = (simulationRunId: SimulationRunId, clients: ReadonlySet<Client>): void => {
    if (![...clients].some(client => (config.perspectiveOf(client)?.roleIds.length ?? 0) > 0)) return
    const start = async (): Promise<void> => {
      try {
        await config.registry.screenJoined(simulationRunId)
      } catch (error) {
        console.error(`Simulation Run ${simulationRunId} could not start for its first screen`, error)
      }
    }
    void start()
  }

  const reconcileSimulationRunSubscription = (simulationRunId: SimulationRunId): SubscriptionReconciliation => {
    const clients = clientsBySimulationRun.get(simulationRunId)
    const existing = subscriptionsBySimulationRun.get(simulationRunId)
    if (!clients || clients.size === 0) {
      existing?.unsubscribe()
      subscriptionsBySimulationRun.delete(simulationRunId)
      return { runtime: null, changed: existing !== undefined }
    }
    const runtime = config.registry.get(simulationRunId)
    if (!runtime) {
      existing?.unsubscribe()
      subscriptionsBySimulationRun.delete(simulationRunId)
      return { runtime: null, changed: existing !== undefined }
    }
    for (const client of clients) ensureClientLease(simulationRunId, client)
    noteScreens(simulationRunId, clients)
    if (existing?.runtime === runtime) return { runtime, changed: false }
    existing?.unsubscribe()
    const unsubscribe = runtime.subscribe(event => broadcastToSimulationRun(simulationRunId, runtime, event))
    subscriptionsBySimulationRun.set(simulationRunId, {
      runtime,
      unsubscribe,
      context: messageContextForRuntime(simulationRunId, runtime),
    })
    return { runtime, changed: true }
  }

  return {
    addClient: (simulationRunId, client): void => {
      const clients = clientsBySimulationRun.get(simulationRunId) ?? new Set<Client>()
      clients.add(client)
      clientsBySimulationRun.set(simulationRunId, clients)
      const { runtime } = reconcileSimulationRunSubscription(simulationRunId)
      if (runtime) sendReadyToClient(simulationRunId, runtime, client)
      noteWatch(simulationRunId)
    },
    sendReady: (simulationRunId, client): void => {
      if (!clientsBySimulationRun.get(simulationRunId)?.has(client)) throw new Error(`realtime client is not attached to ${simulationRunId}`)
      const { runtime, changed } = reconcileSimulationRunSubscription(simulationRunId)
      if (!runtime) throw new Error(`Simulation Run is not loaded: ${simulationRunId}`)
      if (changed) sendReadyToSimulationRun(simulationRunId, runtime)
      else sendReadyToClient(simulationRunId, runtime, client)
      noteWatch(simulationRunId)
    },
    rest: (simulationRunId, client, resting): void => {
      if (!clientsBySimulationRun.get(simulationRunId)?.has(client)) return
      const held = restingClients.get(client)
      if (resting) {
        if (held === undefined) restingClients.set(client, { simulationRunId, fold: createRestFold() })
      } else if (held !== undefined) {
        restingClients.delete(client)
        sendFold(simulationRunId, client, held.fold)
      }
      noteWatch(simulationRunId)
    },
    roleHolders: (simulationRunId) => {
      const holders: Record<string, number> = {}
      for (const client of clientsBySimulationRun.get(simulationRunId) ?? []) {
        for (const roleId of config.perspectiveOf(client)?.roleIds ?? []) holders[roleId] = (holders[roleId] ?? 0) + 1
      }
      return holders
    },
    removeClient: (simulationRunId, client): void => {
      const clients = clientsBySimulationRun.get(simulationRunId)
      if (!clients) return
      clients.delete(client)
      restingClients.delete(client)
      releaseClientLease(client)
      if (clients.size === 0) clientsBySimulationRun.delete(simulationRunId)
      reconcileSimulationRunSubscription(simulationRunId)
      noteWatch(simulationRunId)
    },
    reconcile: (): void => {
      for (const simulationRunId of clientsBySimulationRun.keys()) {
        const { runtime, changed } = reconcileSimulationRunSubscription(simulationRunId)
        if (runtime && changed) sendReadyToSimulationRun(simulationRunId, runtime)
        noteWatch(simulationRunId)
      }
    },
    status: () => realtimeStatusFromClients(clientsBySimulationRun, subscriptionsBySimulationRun.size),
    stop: (): void => {
      for (const { unsubscribe } of subscriptionsBySimulationRun.values()) unsubscribe()
      for (const client of [...releasesByClient.keys()]) releaseClientLease(client)
      subscriptionsBySimulationRun.clear()
      clientsBySimulationRun.clear()
      restingClients.clear()
      watchTold.clear()
    },
  }
}
