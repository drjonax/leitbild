import { describe, expect, test } from 'bun:test'
import { createSharedPoll } from '../src/ui/app/shared-run-poll.ts'
import { SHARED_READ_SLACK_MS, sharedRunRead } from '../src/ui/app/shared-run-read.ts'
import { createSharedRunSocket, type RunSocket, type SharedRunSocketPorts } from '../src/ui/app/shared-run-socket.ts'

// The pages of one browser that show one Run share its live connection: one WebSocket, its messages passed on.
const URL = 'wss://world.test/api/workspaces/w/world/ws?simulationRun=run-ext-a'

class FakeSocket implements RunSocket {
  readyState = 0
  bufferedAmount = 0
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { readonly data: string }) => void) | null = null
  send(data: string): void { this.sent.push(data) }
  close(): void { this.closed = true; this.readyState = 3 }
  open(): void { this.readyState = 1; this.onopen?.() }
  receive(message: Record<string, unknown>): void { this.onmessage?.({ data: JSON.stringify(message) }) }
  drop(): void { this.readyState = 3; this.onclose?.() }
}

/** One browser: its pages' channels deliver to every other page's channel of the same name, its locks queue. */
const browser = () => {
  const channels = new Map<string, Set<{ onmessage: ((event: { readonly data: unknown }) => void) | null }>>()
  const locks = new Map<string, Array<{ granted: () => Promise<void>; signal: AbortSignal; settle: () => void; fail: (error: Error) => void }>>()
  const sockets: FakeSocket[] = []
  const run = (name: string): void => {
    const queue = locks.get(name)!
    const head = queue[0]
    if (head === undefined) return
    void head.granted().then(() => { queue.shift(); head.settle(); run(name) })
  }
  const page = (): SharedRunSocketPorts & { leave: () => void } => {
    const leaving = new Set<() => void>()
    return {
      openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket },
      channel: name => {
        const set = channels.get(name) ?? new Set()
        channels.set(name, set)
        const self = {
          onmessage: null as ((event: { readonly data: unknown }) => void) | null,
          postMessage: (message: unknown) => { for (const other of [...set]) if (other !== self) queueMicrotask(() => other.onmessage?.({ data: structuredClone(message) })) },
          close: () => { set.delete(self) },
        }
        set.add(self)
        return self
      },
      lock: (name, signal, granted) => new Promise<void>((settle, fail) => {
        const queue = locks.get(name) ?? []
        locks.set(name, queue)
        const entry = { granted, signal, settle, fail }
        queue.push(entry)
        signal.addEventListener('abort', () => {
          const at = queue.indexOf(entry)
          if (at > 0) { queue.splice(at, 1); fail(new Error('aborted')) }
        })
        if (queue.length === 1) run(name)
      }),
      onPageLeave: left => { leaving.add(left); return () => leaving.delete(left) },
      leave: () => { for (const left of [...leaving]) left() },
    }
  }
  return { page, sockets }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve() }

const watch = (socket: RunSocket) => {
  const seen: string[] = []
  socket.onopen = () => { seen.push('open') }
  socket.onclose = () => { seen.push('close') }
  socket.onmessage = event => { seen.push((JSON.parse(event.data) as { readonly type: string }).type) }
  return seen
}

describe('a Run\'s pages in one browser share its live connection', () => {
  test('the first page opens the one WebSocket; a page that comes later is told the ready and hears every message', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const firstSeen = watch(first)
    await settle()
    expect(sockets).toHaveLength(1)
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'realtime.ready', snapshotSeq: 3 })
    const second = createSharedRunSocket(URL, page())
    const secondSeen = watch(second)
    await settle()
    expect(sockets).toHaveLength(1)
    expect(second.readyState).toBe(1)
    sockets[0]!.receive({ type: 'simulation-run.events' })
    await settle()
    expect(firstSeen).toEqual(['open', 'realtime.ready', 'simulation-run.events'])
    expect(secondSeen).toEqual(['open', 'realtime.ready', 'simulation-run.events'])
  })

  test('a page that started before the connection opened hears the ready as it comes', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const second = createSharedRunSocket(URL, page())
    watch(first)
    const secondSeen = watch(second)
    await settle()
    expect(sockets).toHaveLength(1)
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'realtime.ready' })
    await settle()
    expect(secondSeen).toEqual(['open', 'realtime.ready'])
  })

  test('only the page holding the connection sends on it', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const second = createSharedRunSocket(URL, page())
    await settle()
    sockets[0]!.open()
    await settle()
    first.send('{"type":"runtime.input"}')
    expect(sockets[0]!.sent).toEqual(['{"type":"runtime.input"}'])
    expect(() => second.send('{}')).toThrow('shares its Run\'s live connection')
  })

  test('when the connection drops, every page\'s socket closes once and the next page to open one holds the new connection', async () => {
    const { page, sockets } = browser()
    const pages = [page(), page()]
    const first = createSharedRunSocket(URL, pages[0]!)
    const second = createSharedRunSocket(URL, pages[1]!)
    const firstSeen = watch(first), secondSeen = watch(second)
    await settle()
    sockets[0]!.open()
    await settle()
    sockets[0]!.drop()
    await settle()
    expect(firstSeen).toEqual(['open', 'close'])
    expect(secondSeen).toEqual(['open', 'close'])
    // Each controller reconnects with a socket of its own; one of them holds the connection, the other listens.
    const again = [createSharedRunSocket(URL, pages[1]!), createSharedRunSocket(URL, pages[0]!)]
    await settle()
    expect(sockets).toHaveLength(2)
    sockets[1]!.open()
    await settle()
    expect(again.map(socket => socket.readyState)).toEqual([1, 1])
  })

  test('the page holding the connection leaving closes the others, which open the next one', async () => {
    const { page, sockets } = browser()
    const holderPage = page()
    const first = createSharedRunSocket(URL, holderPage)
    const second = createSharedRunSocket(URL, page())
    watch(first)
    const secondSeen = watch(second)
    await settle()
    sockets[0]!.open()
    await settle()
    holderPage.leave()
    await settle()
    expect(sockets[0]!.closed).toBe(true)
    expect(secondSeen).toEqual(['open', 'close'])
    expect(first.readyState).toBe(3)
  })

  test('a listening page whose holder went without a word closes when the lock comes to it', async () => {
    const { page, sockets } = browser()
    const holderPorts = page()
    // The holder's page is gone at once (a crash): its lock is released, nothing is posted.
    let releaseHolder = (): void => {}
    const silent: SharedRunSocketPorts = { ...holderPorts, lock: (name, signal, granted) => holderPorts.lock(name, signal, async () => {
      void granted()
      await new Promise<void>(resolve => { releaseHolder = resolve })
    }) }
    createSharedRunSocket(URL, silent)
    const listener = createSharedRunSocket(URL, page())
    const seen = watch(listener)
    await settle()
    sockets[0]!.open()
    await settle()
    releaseHolder()
    await settle()
    expect(seen).toEqual(['open', 'close'])
    expect(sockets).toHaveLength(1)
  })
})

describe('a shared connection rests only while every page that shares it is out of sight', () => {
  const rests = (socket: FakeSocket): boolean[] => socket.sent.map(data => JSON.parse(data) as { readonly type: string; readonly resting: boolean }).filter(message => message.type === 'rest').map(message => message.resting)

  test('the Run is told to rest when the last page rests, and awake when the first is in sight again', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const second = createSharedRunSocket(URL, page())
    await settle()
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'realtime.ready' })
    await settle()
    first.rest!(true)
    await settle()
    expect(rests(sockets[0]!)).toEqual([])
    second.rest!(true)
    await settle()
    expect(rests(sockets[0]!)).toEqual([true])
    second.rest!(false)
    await settle()
    expect(rests(sockets[0]!)).toEqual([true, false])
    second.rest!(true)
    first.rest!(true)
    await settle()
    expect(rests(sockets[0]!)).toEqual([true, false, true])
  })

  test('a page that rests before the connection opens says so once it is open; one that comes later wakes it', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const second = createSharedRunSocket(URL, page())
    first.rest!(true)
    second.rest!(true)
    await settle()
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'realtime.ready' })
    await settle()
    expect(rests(sockets[0]!)).toEqual([true])
    createSharedRunSocket(URL, page())
    await settle()
    expect(rests(sockets[0]!)).toEqual([true, false])
  })

  test('a page in sight that goes lets the others rest', async () => {
    const { page, sockets } = browser()
    const first = createSharedRunSocket(URL, page())
    const leavingPage = page()
    createSharedRunSocket(URL, leavingPage)
    await settle()
    sockets[0]!.open()
    sockets[0]!.receive({ type: 'realtime.ready' })
    await settle()
    first.rest!(true)
    await settle()
    expect(rests(sockets[0]!)).toEqual([])
    leavingPage.leave()
    await settle()
    expect(rests(sockets[0]!)).toEqual([true])
  })
})

describe('a Run\'s pages in one browser share its periodic reads', () => {
  const sharedPollBrowser = () => {
    const base = browser()
    let now = 0
    const ticks = new Set<() => void>()
    const timers = { every: (callback: () => void) => { ticks.add(callback); return () => ticks.delete(callback) }, now: () => now }
    const tick = async (): Promise<void> => { now += 1_000; for (const callback of [...ticks]) callback(); await settle() }
    return { ...base, timers, tick }
  }

  test('one page asks while any page in sight wants it; every page applies the answer', async () => {
    const { page, timers, tick } = sharedPollBrowser()
    let reads = 0
    const applied: Array<[string, number]> = []
    const wants = { a: true, b: true }
    const polls = (['a', 'b'] as const).map(name => createSharedPoll({
      name: 'w:run-ext-a:execution', everyMs: 1_000, read: async () => ++reads,
      apply: value => { applied.push([name, value]) }, wanted: () => wants[name], ports: page(), timers,
    }))
    await settle()
    await tick()
    expect(reads).toBe(1)
    expect(applied).toEqual([['a', 1], ['b', 1]])
    // The holder goes out of sight; the other still wants answers and gets them.
    wants.a = false
    await tick()
    await tick()
    expect(reads).toBe(3)
    // Both out of sight: nobody asks once the last want has run out.
    wants.b = false
    await tick(); await tick(); await tick()
    const before = reads
    await tick()
    expect(reads).toBe(before)
    for (const poll of polls) poll.stop()
  })

  test('when the holder stops, the next page holds the read', async () => {
    const { page, timers, tick } = sharedPollBrowser()
    let reads = 0
    const seen: number[] = []
    const first = createSharedPoll({ name: 'w:r:execution', everyMs: 1_000, read: async () => ++reads, apply: () => {}, wanted: () => true, ports: page(), timers })
    const second = createSharedPoll({ name: 'w:r:execution', everyMs: 1_000, read: async () => ++reads, apply: value => { seen.push(value) }, wanted: () => true, ports: page(), timers })
    await settle()
    first.stop()
    await settle()
    await tick()
    expect(reads).toBe(1)
    expect(seen).toEqual([1])
    second.stop()
  })
})

describe('a Run\'s pages in one browser that join at once take one read of it', () => {
  test('pages asking together get the one answer; the server is asked once', async () => {
    const { page } = browser()
    let reads = 0
    const read = async (): Promise<string> => { reads += 1; await settle(); return '{"id":"run-ext-a"}' }
    const texts = await Promise.all([0, 1, 2].map(() => sharedRunRead({ name: 'w:run-ext-a:join', read, ports: page(), now: () => 0 })))
    expect(texts).toEqual(['{"id":"run-ext-a"}', '{"id":"run-ext-a"}', '{"id":"run-ext-a"}'])
    expect(reads).toBe(1)
  })

  test('a page asking well after the read began reads the Run itself', async () => {
    const { page } = browser()
    let clock = 0, reads = 0
    let finishFirst = (): void => {}
    const first = sharedRunRead({ name: 'w:r:join', ports: page(), now: () => clock, read: () => new Promise(resolve => { reads += 1; finishFirst = () => resolve('old') }) })
    await settle()
    clock = SHARED_READ_SLACK_MS + 1
    const later = sharedRunRead({ name: 'w:r:join', ports: page(), now: () => clock, read: async () => { reads += 1; return 'new' } })
    await settle()
    finishFirst()
    expect(await first).toBe('old')
    expect(await later).toBe('new')
    expect(reads).toBe(2)
  })

  test('a refusal is not shared: the holder fails, the next page asks for itself', async () => {
    const { page } = browser()
    let reads = 0
    const failing = sharedRunRead({ name: 'w:f:join', ports: page(), now: () => 0, read: async () => { reads += 1; await settle(); throw new Error('simulation run not found') } })
    const next = sharedRunRead({ name: 'w:f:join', ports: page(), now: () => 0, read: async () => { reads += 1; return 'joined' } })
    await expect(failing).rejects.toThrow('simulation run not found')
    expect(await next).toBe('joined')
    expect(reads).toBe(2)
  })
})
