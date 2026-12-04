import { describe, expect, test } from 'bun:test'
import {
  createChunkFailureWatch,
  isOperated,
  LOOK_RETRY_MAX_MS,
  LOOK_RETRY_MS,
  OPERATED_FOR_MS,
  OPERATED_RECHECK_MS,
  RELOAD_SPREAD_MS,
  servedPageOf,
  type OperationSignals,
  type ServedPage,
} from './chunk-failure.ts'

// The Host page after a chunk failed to load (chunk-failure.ts), on a fake clock: it says so at once and reads the HTML
// its address serves. Other code there: nobody operating it, it reloads within the spread; someone operating it, it
// waits for them. Its own code there: it never reloads by itself.

const idle: OperationSignals = { lastInputAtMs: null, dialogOpen: false, unsentText: false }

const hostPage = (options: { readonly random?: () => number; readonly served?: ServedPage } = {}) => {
  let now = 2_000_000
  let timers: Array<{ readonly at: number; readonly run: () => void; readonly id: number }> = []
  let ids = 0
  let signals: OperationSignals = idle
  let served: ServedPage = options.served ?? 'other'
  const log: string[] = []
  const reloads: number[] = []
  const watch = createChunkFailureWatch({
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
      log.push(`read ${served}`)
      return served
    },
    reload: () => { reloads.push(now) },
    onStale: failure => { log.push(`notice: ${failure}`) },
  })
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
    set: (next: Partial<OperationSignals>) => { signals = { ...signals, ...next } },
    input: () => { signals = { ...signals, lastInputAtMs: now } },
  }
}

describe('a Host page whose chunk failed to load', () => {
  test('its address names other code: nobody operating it, it says Leitbild was updated and reloads at its moment in the spread', async () => {
    const page = hostPage({ random: () => 0.25 })
    const failed = page.at()
    page.watch.failed()
    page.watch.failed()
    expect(page.log).toEqual(['notice: part'])
    await page.advance(RELOAD_SPREAD_MS)
    expect(page.log).toEqual(['notice: part', 'read other', 'notice: release', 'read other'])
    expect(page.reloads).toEqual([failed + RELOAD_SPREAD_MS / 4])
  })

  test('its address names its own code: the notice offers Reload, and it never reloads by itself', async () => {
    const page = hostPage({ served: 'own' })
    page.watch.failed()
    await page.advance(60 * 60_000)
    page.watch.failed()
    await page.advance(60 * 60_000)
    expect(page.log).toEqual(['notice: part', 'read own', 'read own'])
    expect(page.reloads).toEqual([])
    expect(page.pending()).toBe(0)
    page.watch.reloadNow()
    expect(page.reloads).toHaveLength(1)
  })

  test('input in the last 2 minutes holds it until 2 minutes after the last input', async () => {
    const page = hostPage({ random: () => 0 })
    page.input()
    const lastInput = page.at()
    page.watch.failed()
    await page.advance(OPERATED_FOR_MS - 1)
    expect(page.reloads).toEqual([])
    await page.advance(1)
    expect(page.reloads).toEqual([lastInput + OPERATED_FOR_MS])
  })

  test('an open dialog or unsent text holds it however long', async () => {
    const page = hostPage({ random: () => 0 })
    page.set({ dialogOpen: true, unsentText: true })
    page.watch.failed()
    await page.advance(60 * 60_000)
    expect(page.reloads).toEqual([])
    page.set({ dialogOpen: false })
    await page.advance(10 * 60_000)
    expect(page.reloads).toEqual([])
    page.set({ unsentText: false })
    await page.advance(OPERATED_RECHECK_MS)
    expect(page.reloads).toHaveLength(1)
  })

  test('Reload reloads at once; while its address cannot be read it reads it again, at growing intervals', async () => {
    const pressed = hostPage()
    pressed.set({ dialogOpen: true })
    pressed.watch.failed()
    pressed.watch.reloadNow()
    expect(pressed.reloads).toEqual([pressed.at()])
    const restarting = hostPage({ random: () => 0, served: 'unread' })
    restarting.watch.failed()
    // 5, 10, 20, 40 and 60 s.
    await restarting.advance(LOOK_RETRY_MS + 2 * LOOK_RETRY_MS + 4 * LOOK_RETRY_MS + 8 * LOOK_RETRY_MS + LOOK_RETRY_MAX_MS)
    expect(restarting.reloads).toEqual([])
    expect(restarting.log).toEqual(['notice: part', ...Array(6).fill('read unread')])
    restarting.serve('other')
    await restarting.advance(LOOK_RETRY_MAX_MS)
    expect(restarting.reloads).toHaveLength(1)
  })

  test('its own code back when its moment comes (a release rolled back): it says only that a part did not load', async () => {
    const page = hostPage({ random: () => 0.5 })
    page.watch.failed()
    await page.advance(1_000)
    page.serve('own')
    await page.advance(RELOAD_SPREAD_MS)
    expect(page.log).toEqual(['notice: part', 'read other', 'notice: release', 'read own', 'notice: part'])
    expect(page.reloads).toEqual([])
  })

  test('someone operates it with recent input, an open dialog or unsent text', () => {
    const now = 9_000_000
    expect(isOperated(idle, now)).toBe(false)
    expect(isOperated({ ...idle, lastInputAtMs: now - OPERATED_FOR_MS + 1 }, now)).toBe(true)
    expect(isOperated({ ...idle, lastInputAtMs: now - OPERATED_FOR_MS }, now)).toBe(false)
    expect(isOperated({ ...idle, dialogOpen: true }, now)).toBe(true)
    expect(isOperated({ ...idle, unsentText: true }, now)).toBe(true)
  })
})

describe('the code the Host page\'s HTML names', () => {
  const at = 'https://leitbild.test/workspaces'
  const built = (entry: string) => `<script type="module" crossorigin src="${entry}"></script><link rel="modulepreload" href="/assets/host/x.js">`
  test('its own entry, another, or no module script', () => {
    expect(servedPageOf(built('/assets/host/main-Own1.js'), at, '/assets/host/main-Own1.js')).toBe('own')
    expect(servedPageOf(built('/assets/host/main-New1.js'), at, '/assets/host/main-Own1.js')).toBe('other')
    expect(servedPageOf('<html>502 Bad Gateway</html>', at, '/assets/host/main-Own1.js')).toBe('unread')
  })
})
