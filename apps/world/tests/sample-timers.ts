import type { SampleTimers } from '../src/ui/sample-grid.ts'

/**
 * A test's wall clock and timers: time moves only when the test advances it,
 * and due timers run in order of their instant and then of their setting, as
 * a browser runs them. `fired` counts every timer that ran: the page's wakes.
 */
export const createTestTimers = (startMs: number) => {
  let now = startMs
  let serial = 0
  let fired = 0
  const pending = new Map<number, { readonly at: number; readonly run: () => void }>()
  const timers: SampleTimers = {
    now: () => now,
    after: (delayMs, run) => {
      const id = ++serial
      pending.set(id, { at: now + Math.max(0, delayMs), run })
      return () => { pending.delete(id) }
    },
  }
  return {
    timers,
    /** A `setInterval` begun now. */
    every: (periodMs: number, run: () => void): void => {
      let at = now
      const arm = (): void => {
        at += periodMs
        timers.after(at - now, () => { arm(); run() })
      }
      arm()
    },
    advanceTo: (atMs: number): void => {
      for (;;) {
        let due: number | undefined
        for (const [id, timer] of pending) if (timer.at <= atMs && (due === undefined || timer.at < pending.get(due)!.at)) due = id
        if (due === undefined) break
        const timer = pending.get(due)!
        pending.delete(due)
        now = timer.at
        fired += 1
        timer.run()
      }
      now = atMs
    },
    fired: (): number => fired,
  }
}
