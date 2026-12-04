import { describe, expect, test } from 'bun:test'
import {
  createReleaseWatch,
  isOperated,
  OPERATED_FOR_MS,
  OPERATED_RECHECK_MS,
  RELOAD_SPREAD_MS,
  SERVED_RETRY_MS,
  type OperationSignals,
} from '../src/ui/release/release-watch.ts'

// What a page does when World serves another UI build, or a part of it no longer loads (ui/release/release-watch.ts),
// on a fake clock: nothing while it is current; a page nobody operates reloads within the spread; a page someone
// operates keeps its notice and reloads only once they stop.

const own = '/assets/world/main-Own00001.js'
const next = '/assets/world/main-Next0001.js'
const idle: OperationSignals = { lastInputAtMs: null, dialogOpen: false, unsentText: false, screenInUse: false }

const page = (options: { readonly random?: () => number; readonly served?: () => boolean } = {}) => {
  let now = 1_000_000
  let timers: Array<{ readonly at: number; readonly run: () => void; readonly id: number }> = []
  let ids = 0
  let signals: OperationSignals = idle
  const log: string[] = []
  const reloads: number[] = []
  const watch = createReleaseWatch(own, {
    now: () => now,
    random: options.random ?? (() => 0.5),
    schedule: (run, delayMs) => {
      const id = ++ids
      timers.push({ at: now + delayMs, run, id })
      return () => { timers = timers.filter(timer => timer.id !== id) }
    },
    signals: () => signals,
    served: async () => {
      const served = options.served?.() ?? true
      log.push(`served? ${served}`)
      return served
    },
    reload: () => { reloads.push(now) },
    onStale: stale => { log.push(stale ? 'notice shown' : 'notice gone') },
  })
  /** Moves the clock on by `ms`, running each timer due on the way at its own moment, and what it awaits. */
  const advance = async (ms: number): Promise<void> => {
    const until = now + ms
    for (;;) {
      const due = timers.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (due === undefined) break
      timers = timers.filter(timer => timer !== due)
      now = due.at
      due.run()
      for (let flush = 0; flush < 5; flush += 1) await Promise.resolve()
    }
    now = until
  }
  return {
    watch, log, reloads, advance,
    at: () => now,
    pending: () => timers.length,
    set: (next: Partial<OperationSignals>) => { signals = { ...signals, ...next } },
    input: () => { signals = { ...signals, lastInputAtMs: now } },
  }
}

describe('a page that learns which UI World serves', () => {
  test('does nothing while World serves the build it runs', async () => {
    const tab = page()
    tab.watch.served(own)
    tab.watch.served(own)
    await tab.advance(10 * 60_000)
    expect(tab.log).toEqual([])
    expect(tab.reloads).toEqual([])
    expect(tab.pending()).toBe(0)
    expect(tab.watch.staleReason()).toBeNull()
  })

  test('nobody operating it, it says so at once and reloads at its moment in the spread, once World serves it', async () => {
    const tab = page({ random: () => 0.9 })
    const learnt = tab.at()
    tab.watch.served(next)
    expect(tab.log).toEqual(['notice shown'])
    expect(tab.watch.staleReason()).toBe('release')
    await tab.advance(Math.floor(0.9 * RELOAD_SPREAD_MS) - 1)
    expect(tab.reloads).toEqual([])
    await tab.advance(1)
    expect(tab.log).toEqual(['notice shown', 'served? true'])
    expect(tab.reloads).toEqual([learnt + 4_500])
    // Another ready of the new World, during or after the reload, changes nothing.
    tab.watch.served(next)
    await tab.advance(60_000)
    expect(tab.reloads).toHaveLength(1)
  })

  test('the screens of one browser reload spread over 0 to 5 s, not at once', async () => {
    let seed = 7
    const random = () => { seed = (seed * 16_807) % 2_147_483_647; return (seed - 1) / 2_147_483_646 }
    const delays: number[] = []
    for (let screen = 0; screen < 16; screen += 1) {
      const tab = page({ random })
      const learnt = tab.at()
      tab.watch.served(next)
      await tab.advance(RELOAD_SPREAD_MS)
      expect(tab.reloads).toHaveLength(1)
      delays.push(tab.reloads[0]! - learnt)
    }
    expect(delays.every(delay => delay >= 0 && delay < RELOAD_SPREAD_MS)).toBe(true)
    expect(new Set(delays).size).toBe(16)
    expect(Math.max(...delays) - Math.min(...delays)).toBeGreaterThan(RELOAD_SPREAD_MS / 2)
    // The bounds of the spread: the first moment and the last.
    const first = page({ random: () => 0 })
    first.watch.served(next)
    await first.advance(0)
    expect(first.reloads).toEqual([first.at()])
    const last = page({ random: () => 0.999_999 })
    const learnt = last.at()
    last.watch.served(next)
    await last.advance(RELOAD_SPREAD_MS)
    expect(last.reloads).toEqual([learnt + RELOAD_SPREAD_MS - 1])
  })

  test('input in the last 2 minutes holds it: the notice stays, and it reloads 2 minutes after the last input', async () => {
    const tab = page({ random: () => 0 })
    tab.input()
    const lastInput = tab.at()
    await tab.advance(30_000)
    tab.watch.served(next)
    expect(tab.log).toEqual(['notice shown'])
    await tab.advance(OPERATED_FOR_MS - 30_000 - 1)
    expect(tab.reloads).toEqual([])
    await tab.advance(1)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS])
  })

  test('input that goes on keeps it from reloading; it reloads 2 minutes after the person stops', async () => {
    const tab = page({ random: () => 0 })
    tab.watch.served(next)
    tab.input()
    // The person works on for ten minutes, a key or a click every 40 s.
    for (let minute = 0; minute < 15; minute += 1) { await tab.advance(40_000); tab.input() }
    expect(tab.reloads).toEqual([])
    const lastInput = tab.at()
    await tab.advance(OPERATED_FOR_MS)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS])
  })

  for (const [held, signal] of [['an open dialog', { dialogOpen: true }], ['unsent text', { unsentText: true }], ['the framing site\'s use', { screenInUse: true }]] as const) {
    test(`${held} holds it however long; once it ends the page reloads as an idle one`, async () => {
      const tab = page({ random: () => 0 })
      tab.set(signal)
      tab.watch.served(next)
      await tab.advance(60 * 60_000)
      expect(tab.reloads).toEqual([])
      expect(tab.log).toEqual(['notice shown'])
      tab.set({ dialogOpen: false, unsentText: false, screenInUse: false })
      const ended = tab.at()
      await tab.advance(OPERATED_RECHECK_MS)
      expect(tab.reloads).toHaveLength(1)
      expect(tab.reloads[0]! - ended).toBeLessThanOrEqual(OPERATED_RECHECK_MS)
    })
  }

  test('someone who begins to operate it during the spread keeps it', async () => {
    const tab = page({ random: () => 0.8 })
    tab.watch.served(next)
    await tab.advance(1_000)
    tab.input()
    const lastInput = tab.at()
    await tab.advance(RELOAD_SPREAD_MS)
    expect(tab.reloads).toEqual([])
    await tab.advance(OPERATED_FOR_MS)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS + Math.floor(0.8 * RELOAD_SPREAD_MS)])
  })

  test('Reload reloads at once, operated or not', () => {
    const tab = page()
    tab.set({ dialogOpen: true, unsentText: true })
    tab.input()
    tab.watch.served(next)
    tab.watch.reloadNow()
    expect(tab.reloads).toEqual([tab.at()])
    expect(tab.pending()).toBe(0)
  })

  test('while World cannot be reached it does not reload onto an error page; it tries again', async () => {
    let up = false
    const tab = page({ random: () => 0, served: () => up })
    tab.watch.partStale()
    await tab.advance(0)
    expect(tab.reloads).toEqual([])
    await tab.advance(SERVED_RETRY_MS * 3)
    expect(tab.log.filter(line => line === 'served? false')).toHaveLength(4)
    up = true
    await tab.advance(SERVED_RETRY_MS)
    expect(tab.reloads).toHaveLength(1)
  })

  test('a part that failed to load keeps it stale whatever World names next', async () => {
    const tab = page({ random: () => 0 })
    tab.input()
    tab.watch.partStale()
    tab.watch.served(own)
    expect(tab.watch.staleReason()).toBe('part')
    tab.watch.served(next)
    expect(tab.watch.staleReason()).toBe('part')
    expect(tab.log).toEqual(['notice shown'])
    await tab.advance(OPERATED_FOR_MS)
    expect(tab.reloads).toHaveLength(1)
  })

  test('a World that says it serves no pages makes it stale; it reloads only once World serves its address again', async () => {
    let up = false
    const tab = page({ random: () => 0, served: () => up })
    tab.watch.served(null)
    expect(tab.watch.staleReason()).toBe('release')
    expect(tab.log).toEqual(['notice shown'])
    await tab.advance(3 * SERVED_RETRY_MS)
    expect(tab.reloads).toEqual([])
    expect(tab.log.filter(line => line === 'served? false')).toHaveLength(4)
    up = true
    await tab.advance(SERVED_RETRY_MS)
    expect(tab.reloads).toHaveLength(1)
  })

  test('a World that serves no pages, then the build it runs again, makes it current again', async () => {
    const tab = page({ served: () => false })
    tab.watch.served(null)
    tab.watch.served(own)
    expect(tab.log).toEqual(['notice shown', 'notice gone'])
    expect(tab.watch.staleReason()).toBeNull()
    await tab.advance(10 * 60_000)
    expect(tab.reloads).toEqual([])
  })

  test('World back on the build it runs (a release rolled back) makes it current again', async () => {
    const tab = page()
    tab.set({ dialogOpen: true })
    tab.watch.served(next)
    tab.watch.served(own)
    expect(tab.log).toEqual(['notice shown', 'notice gone'])
    expect(tab.watch.staleReason()).toBeNull()
    expect(tab.pending()).toBe(0)
    tab.set({ dialogOpen: false })
    await tab.advance(10 * 60_000)
    expect(tab.reloads).toEqual([])
  })
})

describe('someone operates a page', () => {
  const now = 10_000_000
  test('with input in the last 2 minutes, an open dialog, unsent text or the framing site\'s use', () => {
    expect(isOperated(idle, now)).toBe(false)
    expect(isOperated({ ...idle, lastInputAtMs: now - OPERATED_FOR_MS + 1 }, now)).toBe(true)
    expect(isOperated({ ...idle, lastInputAtMs: now - OPERATED_FOR_MS }, now)).toBe(false)
    expect(isOperated({ ...idle, dialogOpen: true }, now)).toBe(true)
    expect(isOperated({ ...idle, unsentText: true }, now)).toBe(true)
    expect(isOperated({ ...idle, screenInUse: true }, now)).toBe(true)
  })
})
