import { describe, expect, test } from 'bun:test'
import {
  createChunkFailureWatch,
  isOperated,
  OPERATED_FOR_MS,
  OPERATED_RECHECK_MS,
  RELOAD_SPREAD_MS,
  SERVED_RETRY_MS,
  type OperationSignals,
} from './chunk-failure.ts'

// The Host page after a chunk failed to load (chunk-failure.ts), on a fake clock: it says so at once; nobody
// operating it, it reloads within the spread once the Host serves it; someone operating it, it waits for them.

const idle: OperationSignals = { lastInputAtMs: null, dialogOpen: false, unsentText: false }

const hostPage = (options: { readonly random?: () => number; readonly served?: () => boolean } = {}) => {
  let now = 2_000_000
  let timers: Array<{ readonly at: number; readonly run: () => void; readonly id: number }> = []
  let ids = 0
  let signals: OperationSignals = idle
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
    served: async () => {
      const served = options.served?.() ?? true
      log.push(`served? ${served}`)
      return served
    },
    reload: () => { reloads.push(now) },
    onStale: () => { log.push('notice shown') },
  })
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
    set: (next: Partial<OperationSignals>) => { signals = { ...signals, ...next } },
    input: () => { signals = { ...signals, lastInputAtMs: now } },
  }
}

describe('a Host page whose chunk failed to load', () => {
  test('nobody operating it, it says so at once and reloads at its moment in the spread', async () => {
    const page = hostPage({ random: () => 0.25 })
    const failed = page.at()
    page.watch.failed()
    page.watch.failed()
    expect(page.log).toEqual(['notice shown'])
    await page.advance(RELOAD_SPREAD_MS)
    expect(page.reloads).toEqual([failed + RELOAD_SPREAD_MS / 4])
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

  test('Reload reloads at once; while the Host cannot be reached it waits and tries again', async () => {
    const pressed = hostPage()
    pressed.set({ dialogOpen: true })
    pressed.watch.failed()
    pressed.watch.reloadNow()
    expect(pressed.reloads).toEqual([pressed.at()])
    let up = false
    const restarting = hostPage({ random: () => 0, served: () => up })
    restarting.watch.failed()
    await restarting.advance(SERVED_RETRY_MS * 2)
    expect(restarting.reloads).toEqual([])
    expect(restarting.log.filter(line => line === 'served? false')).toHaveLength(3)
    up = true
    await restarting.advance(SERVED_RETRY_MS)
    expect(restarting.reloads).toHaveLength(1)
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
