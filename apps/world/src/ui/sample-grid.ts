/**
 * A view's periodic samples, at the instants a `setInterval` begun when the
 * view mounted fires: `originMs + k · periodMs` for k ≥ 1, with the mount
 * itself as sample 0. A view that needs a sample only now and then wakes at
 * one of these instants instead of at every one, so what it shows changes at
 * the same moments as with the interval.
 */
export interface SampleGrid {
  /** Sample 0: the view's mount. */
  readonly originMs: number
  /** The latest sample at or before `atMs`; the origin before the first sample. */
  readonly latestAt: (atMs: number) => number
  /** The first sample at or after `atMs`. */
  readonly firstFrom: (atMs: number) => number
  /** The first sample after `atMs`. */
  readonly nextAfter: (atMs: number) => number
}

export const createSampleGrid = (originMs: number, periodMs: number): SampleGrid => {
  if (!Number.isFinite(originMs) || !(periodMs > 0)) throw new Error('A sample grid needs a finite origin and a positive period')
  const latestAt = (atMs: number): number => originMs + Math.max(0, Math.floor((atMs - originMs) / periodMs)) * periodMs
  return {
    originMs,
    latestAt,
    firstFrom: atMs => originMs + Math.max(1, Math.ceil((atMs - originMs) / periodMs)) * periodMs,
    nextAfter: atMs => latestAt(atMs) + periodMs,
  }
}

/** The wall clock and one-shot timers a sampled view runs on: the browser's, or a test's. */
export interface SampleTimers {
  readonly now: () => number
  /** Runs `run` once after `delayMs`; the returned function cancels it. */
  readonly after: (delayMs: number, run: () => void) => () => void
}

export const browserSampleTimers: SampleTimers = {
  now: () => Date.now(),
  after: (delayMs, run) => {
    const timer = setTimeout(run, delayMs)
    return () => { clearTimeout(timer) }
  },
}

/**
 * Calls `sample` at every instant of the grid after now until the returned
 * function stops it: an interval that can stop and start again without its
 * samples moving off the grid.
 */
export const sampleEvery = (grid: SampleGrid, sample: () => void, timers: SampleTimers = browserSampleTimers): (() => void) => {
  let cancel = (): void => {}
  let stopped = false
  const next = (): void => {
    const now = timers.now()
    cancel = timers.after(grid.nextAfter(now) - now, () => {
      if (stopped) return
      next()
      sample()
    })
  }
  next()
  return () => {
    stopped = true
    cancel()
  }
}
