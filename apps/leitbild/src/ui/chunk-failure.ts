// When a part of the Host page's code fails to load (Vite's `vite:preloadError`: a release replaced the chunk the page
// asked for), the page says Leitbild was updated and offers Reload. A page nobody operates then reloads itself, at a
// moment spread over RELOAD_SPREAD_MS so the screens of one browser do not all reload together, and only once the Host
// serves the page again (it may be restarting). A page someone operates never reloads by itself: its notice stays
// until the person presses Reload, or until they stop operating it, when it reloads as a page nobody operates would.
// Pure: time, chance, timers, the page's signals and the reload are ports (chunk-failure-page.svelte.ts gives them).

/** Input this recent means someone operates the page. */
export const OPERATED_FOR_MS = 120_000
/** A page nobody operates reloads at a moment drawn evenly from [0, RELOAD_SPREAD_MS) after a chunk failed. */
export const RELOAD_SPREAD_MS = 5_000
/** A page operated only through an open dialog or unsent text looks again this often. */
export const OPERATED_RECHECK_MS = 15_000
/** A page that found the Host not serving it looks again after this long. */
export const SERVED_RETRY_MS = 5_000

/** What says someone operates the page now. */
export interface OperationSignals {
  /** Wall time of the last pointer, key, touch or wheel input in the page or a frame of it; null before any. */
  readonly lastInputAtMs: number | null
  /** A modal dialog of the page is open. */
  readonly dialogOpen: boolean
  /** A text field the person typed into still holds text. */
  readonly unsentText: boolean
}

export const isOperated = (signals: OperationSignals, nowMs: number): boolean =>
  signals.dialogOpen || signals.unsentText || (signals.lastInputAtMs !== null && nowMs - signals.lastInputAtMs < OPERATED_FOR_MS)

/** When an operated page looks again: when its last input turns old, or sooner while a dialog or text holds it. */
export const recheckInMs = (signals: OperationSignals, nowMs: number): number => {
  const inputLeft = signals.lastInputAtMs === null ? 0 : signals.lastInputAtMs + OPERATED_FOR_MS - nowMs
  const held = signals.dialogOpen || signals.unsentText
  if (inputLeft > 0) return held ? Math.min(inputLeft, OPERATED_RECHECK_MS) : inputLeft
  return OPERATED_RECHECK_MS
}

export interface ChunkFailurePorts {
  readonly now: () => number
  /** A number in [0, 1). */
  readonly random: () => number
  /** Runs `run` after `delayMs`; returns its cancel. */
  readonly schedule: (run: () => void, delayMs: number) => () => void
  readonly signals: () => OperationSignals
  /** Whether the Host serves the page's address now; false while it cannot be reached. */
  readonly served: () => Promise<boolean>
  readonly reload: () => void
  /** The page's notice shows from the first failure on. */
  readonly onStale: () => void
}

export interface ChunkFailureWatch {
  readonly failed: () => void
  /** The person pressed Reload. */
  readonly reloadNow: () => void
}

export const createChunkFailureWatch = (ports: ChunkFailurePorts): ChunkFailureWatch => {
  let stale = false
  let reloading = false
  let cancel: (() => void) | null = null
  const wait = (delayMs: number, then: () => void): void => {
    cancel?.()
    cancel = ports.schedule(() => { cancel = null; then() }, delayMs)
  }
  const reload = (): void => {
    reloading = true
    cancel?.()
    cancel = null
    ports.reload()
  }
  const settle = (): void => {
    if (reloading) return
    const now = ports.now()
    const signals = ports.signals()
    if (isOperated(signals, now)) { wait(recheckInMs(signals, now), settle); return }
    wait(Math.floor(ports.random() * RELOAD_SPREAD_MS), () => { void reloadIfIdle() })
  }
  const reloadIfIdle = async (): Promise<void> => {
    if (reloading) return
    // Someone may have begun to operate it during the spread.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    if (await ports.served()) {
      if (!reloading) reload()
      return
    }
    wait(SERVED_RETRY_MS, settle)
  }
  return {
    failed: (): void => {
      if (stale) return
      stale = true
      ports.onStale()
      settle()
    },
    reloadNow: reload,
  }
}
