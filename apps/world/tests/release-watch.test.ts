import { describe, expect, test } from 'bun:test'
import {
  createReleaseWatch,
  isOperated,
  LOOK_RETRY_MAX_MS,
  LOOK_RETRY_MS,
  OPERATED_FOR_MS,
  OPERATED_RECHECK_MS,
  RELOAD_SPREAD_MS,
  type OperationSignals,
  type ServedPage,
} from '../src/ui/release/release-watch.ts'

// What a page does when Leitbild may have been updated (ui/release/release-watch.ts), on a fake clock: it reads the
// HTML its own address serves; while that names its own entry nothing happens; once it names another, a page nobody
// operates reloads within the spread, after reading it once more, and a page someone operates keeps its notice until
// they stop. A part that failed to load while the HTML names the page's own code never makes it reload by itself.

const idle: OperationSignals = { lastInputAtMs: null, dialogOpen: false, unsentText: false, screenInUse: false }

const page = (options: { readonly random?: () => number; readonly served?: ServedPage } = {}) => {
  let now = 1_000_000
  let timers: Array<{ readonly at: number; readonly run: () => void; readonly id: number }> = []
  let ids = 0
  let signals: OperationSignals = idle
  let served: ServedPage = options.served ?? 'own'
  // Runs while the page's HTML is being read, before the read answers.
  let duringRead: (() => void) | null = null
  const log: string[] = []
  const reloads: number[] = []
  const watch = createReleaseWatch({
    now: () => now,
    random: options.random ?? (() => 0.5),
    schedule: (run, delayMs) => {
      const id = ++ids
      timers.push({ at: now + delayMs, run, id })
      return () => { timers = timers.filter(timer => timer.id !== id) }
    },
    signals: () => signals,
    servedPage: async () => {
      await Promise.resolve()
      duringRead?.()
      log.push(`read ${served}`)
      return served
    },
    reload: () => { reloads.push(now) },
    onStale: reason => { log.push(reason === null ? 'notice gone' : `notice: ${reason}`) },
  })
  /** Moves the clock on by `ms`, running each timer due on the way at its own moment, and what it awaits. */
  const settled = async (): Promise<void> => { for (let flush = 0; flush < 10; flush += 1) await Promise.resolve() }
  const advance = async (ms: number): Promise<void> => {
    await settled()
    const until = now + ms
    for (;;) {
      const due = timers.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (due === undefined) break
      timers = timers.filter(timer => timer !== due)
      now = due.at
      due.run()
      await settled()
    }
    now = until
  }
  return {
    watch, log, reloads, advance,
    at: () => now,
    pending: () => timers.length,
    serve: (next: ServedPage) => { served = next },
    whileReading: (run: (() => void) | null) => { duringRead = run },
    set: (next: Partial<OperationSignals>) => { signals = { ...signals, ...next } },
    input: () => { signals = { ...signals, lastInputAtMs: now } },
  }
}

describe('a page that reads which code its address serves', () => {
  test('does nothing while its address names the entry it runs', async () => {
    const tab = page()
    tab.watch.look()
    await tab.advance(0)
    tab.watch.look()
    await tab.advance(10 * 60_000)
    expect(tab.log).toEqual(['read own', 'read own'])
    expect(tab.reloads).toEqual([])
    expect(tab.pending()).toBe(0)
  })

  test('its address names other code: it says so at once and, nobody operating it, reloads at its moment in the spread after reading it once more', async () => {
    const tab = page({ random: () => 0.9, served: 'other' })
    const learnt = tab.at()
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['read other', 'notice: release'])
    await tab.advance(Math.floor(0.9 * RELOAD_SPREAD_MS) - 1)
    expect(tab.reloads).toEqual([])
    await tab.advance(1)
    expect(tab.log).toEqual(['read other', 'notice: release', 'read other'])
    expect(tab.reloads).toEqual([learnt + 27_000])
    // A look after the reload began changes nothing.
    tab.watch.look()
    await tab.advance(60_000)
    expect(tab.reloads).toHaveLength(1)
    expect(tab.log).toHaveLength(3)
  })

  test('the screens of every browser reload spread over 0 to 30 s, not at once', async () => {
    let seed = 7
    const random = () => { seed = (seed * 16_807) % 2_147_483_647; return (seed - 1) / 2_147_483_646 }
    const delays: number[] = []
    for (let screen = 0; screen < 16; screen += 1) {
      const tab = page({ random, served: 'other' })
      const learnt = tab.at()
      tab.watch.look()
      await tab.advance(RELOAD_SPREAD_MS)
      expect(tab.reloads).toHaveLength(1)
      delays.push(tab.reloads[0]! - learnt)
    }
    expect(delays.every(delay => delay >= 0 && delay < RELOAD_SPREAD_MS)).toBe(true)
    expect(new Set(delays).size).toBe(16)
    expect(Math.max(...delays) - Math.min(...delays)).toBeGreaterThan(RELOAD_SPREAD_MS / 2)
    const last = page({ random: () => 0.999_999, served: 'other' })
    const learnt = last.at()
    last.watch.look()
    await last.advance(RELOAD_SPREAD_MS)
    expect(last.reloads).toEqual([learnt + RELOAD_SPREAD_MS - 1])
  })

  test('input in the last 2 minutes holds it: the notice stays, and it reloads 2 minutes after the last input', async () => {
    const tab = page({ random: () => 0, served: 'other' })
    tab.input()
    const lastInput = tab.at()
    await tab.advance(30_000)
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['read other', 'notice: release'])
    await tab.advance(OPERATED_FOR_MS - 30_000 - 1)
    expect(tab.reloads).toEqual([])
    await tab.advance(1)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS])
  })

  test('input that goes on keeps it from reloading; it reloads 2 minutes after the person stops', async () => {
    const tab = page({ random: () => 0, served: 'other' })
    tab.watch.look()
    tab.input()
    for (let step = 0; step < 15; step += 1) { await tab.advance(40_000); tab.input() }
    expect(tab.reloads).toEqual([])
    const lastInput = tab.at()
    await tab.advance(OPERATED_FOR_MS)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS])
  })

  for (const [held, signal] of [['an open dialog', { dialogOpen: true }], ['unsent text', { unsentText: true }], ['the framing site\'s use', { screenInUse: true }]] as const) {
    test(`${held} holds it however long; once it ends the page reloads as an idle one`, async () => {
      const tab = page({ random: () => 0, served: 'other' })
      tab.set(signal)
      tab.watch.look()
      await tab.advance(60 * 60_000)
      expect(tab.reloads).toEqual([])
      expect(tab.log).toEqual(['read other', 'notice: release'])
      tab.set({ dialogOpen: false, unsentText: false, screenInUse: false })
      const ended = tab.at()
      await tab.advance(OPERATED_RECHECK_MS)
      expect(tab.reloads).toHaveLength(1)
      expect(tab.reloads[0]! - ended).toBeLessThanOrEqual(OPERATED_RECHECK_MS)
    })
  }

  test('someone who begins to operate it during the spread keeps it', async () => {
    const tab = page({ random: () => 0.8, served: 'other' })
    tab.watch.look()
    await tab.advance(1_000)
    tab.input()
    const lastInput = tab.at()
    await tab.advance(RELOAD_SPREAD_MS)
    expect(tab.reloads).toEqual([])
    await tab.advance(OPERATED_FOR_MS)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS + Math.floor(0.8 * RELOAD_SPREAD_MS)])
  })

  test('someone who begins to operate it while it reads its address before reloading keeps it', async () => {
    const tab = page({ random: () => 0.5, served: 'other' })
    tab.watch.look()
    await tab.advance(0)
    tab.whileReading(() => { tab.input() })
    await tab.advance(RELOAD_SPREAD_MS / 2)
    expect(tab.reloads).toEqual([])
    tab.whileReading(null)
    const lastInput = tab.at()
    await tab.advance(OPERATED_FOR_MS + RELOAD_SPREAD_MS)
    expect(tab.reloads).toEqual([lastInput + OPERATED_FOR_MS + RELOAD_SPREAD_MS / 2])
  })

  test('Reload reloads at once, operated or not', async () => {
    const tab = page({ served: 'other' })
    tab.set({ dialogOpen: true, unsentText: true })
    tab.input()
    tab.watch.look()
    await tab.advance(0)
    tab.watch.reloadNow()
    expect(tab.reloads).toEqual([tab.at()])
    expect(tab.pending()).toBe(0)
  })

  test('an address it cannot read now is read again, at growing intervals, until it can', async () => {
    const tab = page({ served: 'unread' })
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['read unread'])
    // 5, 10, 20, 40 and 60 s, then every minute.
    await tab.advance(LOOK_RETRY_MS + 2 * LOOK_RETRY_MS + 4 * LOOK_RETRY_MS + 8 * LOOK_RETRY_MS + LOOK_RETRY_MAX_MS + LOOK_RETRY_MAX_MS)
    expect(tab.log).toEqual(Array(7).fill('read unread'))
    tab.serve('other')
    await tab.advance(LOOK_RETRY_MAX_MS)
    expect(tab.log.slice(7)).toEqual(['read other', 'notice: release'])
  })

  test('an address it cannot read when its moment comes keeps it from reloading onto an error page', async () => {
    const tab = page({ random: () => 0.5, served: 'other' })
    tab.watch.look()
    await tab.advance(0)
    tab.serve('unread')
    await tab.advance(5 * 60_000)
    expect(tab.reloads).toEqual([])
    expect(tab.log.filter(line => line === 'read unread').length).toBeGreaterThan(3)
    tab.serve('other')
    await tab.advance(LOOK_RETRY_MAX_MS + RELOAD_SPREAD_MS)
    expect(tab.reloads).toHaveLength(1)
  })

  test('its address naming its own entry again (a release rolled back) makes it current again', async () => {
    const tab = page({ served: 'other' })
    tab.set({ dialogOpen: true })
    tab.watch.look()
    await tab.advance(0)
    tab.serve('own')
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['read other', 'notice: release', 'read own', 'notice gone'])
    expect(tab.pending()).toBe(0)
    tab.set({ dialogOpen: false })
    await tab.advance(10 * 60_000)
    expect(tab.reloads).toEqual([])
  })

  test('so does reading its own entry again when its moment comes', async () => {
    const tab = page({ random: () => 0.5, served: 'other' })
    tab.watch.look()
    await tab.advance(1_000)
    tab.serve('own')
    await tab.advance(RELOAD_SPREAD_MS)
    expect(tab.log).toEqual(['read other', 'notice: release', 'read own', 'notice gone'])
    expect(tab.reloads).toEqual([])
  })

  test('a part that failed to load while its address names its own code: the notice offers Reload, and it never reloads by itself', async () => {
    const tab = page()
    tab.watch.partFailed()
    expect(tab.log).toEqual(['notice: part'])
    await tab.advance(60 * 60_000)
    expect(tab.log).toEqual(['notice: part', 'read own'])
    expect(tab.reloads).toEqual([])
    expect(tab.pending()).toBe(0)
    // Another failure reads again, and still does not reload.
    tab.watch.partFailed()
    await tab.advance(60 * 60_000)
    expect(tab.reloads).toEqual([])
    tab.watch.reloadNow()
    expect(tab.reloads).toHaveLength(1)
  })

  test('a part that failed because its address names other code: it reloads as after a release', async () => {
    const tab = page({ random: () => 0, served: 'other' })
    tab.watch.partFailed()
    await tab.advance(0)
    expect(tab.log).toEqual(['notice: part', 'read other', 'notice: release', 'read other'])
    expect(tab.reloads).toHaveLength(1)
  })

  test('a later look that finds other code makes a page whose part failed reload', async () => {
    const tab = page({ random: () => 0 })
    tab.watch.partFailed()
    await tab.advance(10 * 60_000)
    expect(tab.reloads).toEqual([])
    tab.serve('other')
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['notice: part', 'read own', 'read other', 'notice: release', 'read other'])
    expect(tab.reloads).toHaveLength(1)
  })

  test('a frame that runs code its address no longer names makes it reload, once its own address answers', async () => {
    const tab = page({ random: () => 0 })
    tab.watch.frameStale()
    expect(tab.log).toEqual(['notice: frame'])
    await tab.advance(0)
    expect(tab.log).toEqual(['notice: frame', 'read own'])
    expect(tab.reloads).toHaveLength(1)
  })

  test('its own address naming its own code does not take a frame\'s report back', async () => {
    const tab = page({ random: () => 0.5 })
    tab.set({ unsentText: true })
    tab.watch.frameStale()
    tab.watch.look()
    await tab.advance(60_000)
    expect(tab.log).toEqual(['notice: frame', 'read own'])
    tab.set({ unsentText: false })
    await tab.advance(OPERATED_RECHECK_MS + RELOAD_SPREAD_MS)
    expect(tab.reloads).toHaveLength(1)
  })

  test('a look asked for while it reads reads once more after that read', async () => {
    const tab = page()
    tab.watch.look()
    tab.watch.look()
    tab.watch.look()
    await tab.advance(0)
    expect(tab.log).toEqual(['read own', 'read own'])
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
