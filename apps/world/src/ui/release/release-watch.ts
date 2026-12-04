// What a page does once it is stale: World serves a UI build other than the one it runs (a release, core/ui-build.ts),
// or a part of it no longer matches what World serves (a chunk a release removed, or a frame of it that is stale). It
// says so in its notice at once. A page nobody operates then reloads itself, at a moment spread over RELOAD_SPREAD_MS
// so the screens of one browser do not all reload together, and only once World serves the page again (it may be
// restarting). A page someone operates never reloads by itself: its notice stays until the person presses Reload, or
// until they stop operating it, when it reloads as a page nobody operates would. Pure: time, chance, timers, the
// page's signals and the reload are ports.

/** Input this recent means someone operates the page. */
export const OPERATED_FOR_MS = 120_000
/** A page nobody operates reloads at a moment drawn evenly from [0, RELOAD_SPREAD_MS) after it learns it is stale. */
export const RELOAD_SPREAD_MS = 5_000
/** A stale page operated only through an open dialog, unsent text or a framing site's use looks again this often. */
export const OPERATED_RECHECK_MS = 15_000
/** A stale page that found World not serving it looks again after this long. */
export const SERVED_RETRY_MS = 5_000

/** What says someone operates the page now. */
export interface OperationSignals {
  /** Wall time of the last pointer, key, touch or wheel input in the page or a frame of it; null before any. */
  readonly lastInputAtMs: number | null
  /** A modal dialog is open: a question waits for its answer. */
  readonly dialogOpen: boolean
  /** A text field the person typed into still holds text. */
  readonly unsentText: boolean
  /** The site that frames the page says a person operates it (`use` of live-surfaces/1). */
  readonly screenInUse: boolean
}

export const isOperated = (signals: OperationSignals, nowMs: number): boolean =>
  signals.dialogOpen || signals.unsentText || signals.screenInUse
  || (signals.lastInputAtMs !== null && nowMs - signals.lastInputAtMs < OPERATED_FOR_MS)

/** When an operated page looks again: when its last input turns old, or sooner while something else operates it. */
export const recheckInMs = (signals: OperationSignals, nowMs: number): number => {
  const inputLeft = signals.lastInputAtMs === null ? 0 : signals.lastInputAtMs + OPERATED_FOR_MS - nowMs
  const held = signals.dialogOpen || signals.unsentText || signals.screenInUse
  if (inputLeft > 0) return held ? Math.min(inputLeft, OPERATED_RECHECK_MS) : inputLeft
  return OPERATED_RECHECK_MS
}

/**
 * Why a page is stale: `release`, World names another build for it (and the page is current again should World name
 * its own once more); `part`, a part of it no longer matches what World serves, whatever World names next.
 */
export type StaleReason = 'release' | 'part'

export interface ReleaseWatchPorts {
  readonly now: () => number
  /** A number in [0, 1). */
  readonly random: () => number
  /** Runs `run` after `delayMs`; returns its cancel. */
  readonly schedule: (run: () => void, delayMs: number) => () => void
  readonly signals: () => OperationSignals
  /** Whether World serves the page's address now; false while it cannot be reached. */
  readonly served: () => Promise<boolean>
  readonly reload: () => void
  /** The page became stale (true), or is current again (false: World went back to the build it runs). */
  readonly onStale: (stale: boolean) => void
}

export interface ReleaseWatch {
  /** World named the UI entry it serves for this kind of page, or said it serves no pages (null). */
  readonly served: (entry: string | null) => void
  /** A part of the page no longer matches what World serves: a chunk of its code failed to load, or a frame is stale. */
  readonly partStale: () => void
  /** The person pressed Reload. */
  readonly reloadNow: () => void
  readonly staleReason: () => StaleReason | null
}

/** A watch for a page whose own entry script is `ownEntry` (its `import.meta.url` path). */
export const createReleaseWatch = (ownEntry: string, ports: ReleaseWatchPorts): ReleaseWatch => {
  let reason: StaleReason | null = null
  let cancel: (() => void) | null = null
  let reloading = false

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
  // A stale page, operated or not, decides what comes next.
  const settle = (): void => {
    if (reason === null || reloading) return
    const now = ports.now()
    const signals = ports.signals()
    if (isOperated(signals, now)) { wait(recheckInMs(signals, now), settle); return }
    wait(Math.floor(ports.random() * RELOAD_SPREAD_MS), () => { void reloadIfIdle() })
  }
  const reloadIfIdle = async (): Promise<void> => {
    if (reason === null || reloading) return
    // Someone may have begun to operate it during the spread.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    if (await ports.served()) {
      if (reason !== null && !reloading) reload()
      return
    }
    if (reason !== null) wait(SERVED_RETRY_MS, settle)
  }
  const become = (next: StaleReason): void => {
    const was = reason
    // A stale part stays the reason: World naming the page's own build again does not bring a missing chunk back.
    reason = was === 'part' ? 'part' : next
    if (was !== null) return
    ports.onStale(true)
    settle()
  }

  return {
    served: (entry): void => {
      if (entry !== ownEntry) { become('release'); return }
      if (reason !== 'release') return
      // World went back to the build this page runs (a release rolled back): the page is current again.
      reason = null
      cancel?.()
      cancel = null
      ports.onStale(false)
    },
    partStale: (): void => { become('part') },
    reloadNow: reload,
    staleReason: () => reason,
  }
}
