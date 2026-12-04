// What a page does when Leitbild may have been updated. The page's own address serves the HTML a reload would load,
// and that names the entry script the page would then run (page-entry.ts): the build content-addresses every chunk
// (vite.config.ts), so the name changes exactly when the page's code would. The page looks at it when it may have
// missed a release (its connection to World came back: a release restarts World) and when a part of its code fails
// to load. Only the page decides, from what a reload would really give it; World sends it nothing about releases.
//
// - The HTML names another entry: the page is stale. It says so in its notice at once. Nobody operating it, it
//   reloads at a moment spread over RELOAD_SPREAD_MS, so that the screens of every browser do not reload together,
//   after it has read its HTML once more: still another entry, it reloads; its own again (a release rolled back), it
//   is current again; not readable now (World may be restarting), it tries again later. Someone operating it, it
//   never reloads by itself: the notice stays until they press Reload, or until they stop operating it.
// - A part failed to load and the HTML names the page's own entry: a reload would give it the same code, so it does
//   not reload by itself. Its notice offers Reload. A later look that finds another entry makes it stale.
// - A frame of it runs code its own address no longer names (page-release.ts): the page is stale as after a release;
//   before reloading it only makes sure its own address answers.
// Pure: time, chance, timers, the page's signals, its HTML and the reload are ports.

/** Input this recent means someone operates the page. */
export const OPERATED_FOR_MS = 120_000
/** A page nobody operates reloads at a moment drawn evenly from [0, RELOAD_SPREAD_MS) after it learns it is stale. */
export const RELOAD_SPREAD_MS = 30_000
/** A stale page operated only through an open dialog, unsent text or a framing site's use looks again this often. */
export const OPERATED_RECHECK_MS = 15_000
/** A page that could not read its HTML reads it again after this long, doubling each time up to LOOK_RETRY_MAX_MS. */
export const LOOK_RETRY_MS = 5_000
export const LOOK_RETRY_MAX_MS = 60_000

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
 * What the page's HTML says now (page-entry.ts): `own`, it names the entry the page runs; `other`, it names another;
 * `unread`, it could not be read (no answer, an error status, or no entry named).
 */
export type ServedPage = 'own' | 'other' | 'unread'

/**
 * Why a page must reload: `release`, its HTML names another entry; `frame`, a frame of it runs code its own address
 * no longer names; `part`, a part of its code failed to load while its HTML names its own entry.
 */
export type StaleReason = 'release' | 'frame' | 'part'

export interface ReleaseWatchPorts {
  readonly now: () => number
  /** A number in [0, 1). */
  readonly random: () => number
  /** Runs `run` after `delayMs`; returns its cancel. */
  readonly schedule: (run: () => void, delayMs: number) => () => void
  readonly signals: () => OperationSignals
  /** Reads the HTML the page's own address serves now. */
  readonly servedPage: () => Promise<ServedPage>
  readonly reload: () => void
  /** Why the page must reload now (its notice shows), or null: it no longer must. */
  readonly onStale: (reason: StaleReason | null) => void
}

export interface ReleaseWatch {
  /** The page may have missed a release (its connection to World came back): it reads its HTML. */
  readonly look: () => void
  /** A part of the page's code failed to load: its notice shows at once, and it reads its HTML. */
  readonly partFailed: () => void
  /** A frame of the page runs code its own address no longer names. */
  readonly frameStale: () => void
  /** The person pressed Reload. */
  readonly reloadNow: () => void
}

export const createReleaseWatch = (ports: ReleaseWatchPorts): ReleaseWatch => {
  let reason: StaleReason | null = null
  let reloading = false
  // One read of the HTML at a time; a look asked for during one reads again after it.
  let reading = false
  let readAgain = false
  let retryMs = LOOK_RETRY_MS
  let cancelRetry: (() => void) | null = null
  // The next step of a page that must reload: its recheck while operated, or its moment in the spread.
  let cancelStep: (() => void) | null = null

  const step = (delayMs: number, then: () => void): void => {
    cancelStep?.()
    cancelStep = ports.schedule(() => { cancelStep = null; then() }, delayMs)
  }
  const nextRetryMs = (): number => {
    const delayMs = retryMs
    retryMs = Math.min(retryMs * 2, LOOK_RETRY_MAX_MS)
    return delayMs
  }
  const set = (next: StaleReason | null): void => {
    if (next === reason) return
    reason = next
    if (next === null) { cancelStep?.(); cancelStep = null }
    ports.onStale(next)
  }
  const reload = (): void => {
    reloading = true
    cancelStep?.()
    cancelStep = null
    cancelRetry?.()
    cancelRetry = null
    ports.reload()
  }
  // Whether the page has no reload of its own to make: it reloads already, need not, or waits for the person (a part
  // failed). A function, as it is asked again after a read of the HTML, during which any of that may have changed.
  const noReloadDue = (): boolean => reloading || reason === null || reason === 'part'
  // A page that must reload decides what comes next; one whose part failed waits for the person.
  const settle = (): void => {
    if (noReloadDue()) return
    const now = ports.now()
    const signals = ports.signals()
    if (isOperated(signals, now)) { step(recheckInMs(signals, now), settle); return }
    step(Math.floor(ports.random() * RELOAD_SPREAD_MS), () => { void reloadIfIdle() })
  }
  const becomeStale = (next: 'release' | 'frame'): void => {
    // A frame's report stays the reason: the page's own HTML cannot take it back.
    if (reloading || reason === next || reason === 'frame') return
    set(next)
    settle()
  }
  const reloadIfIdle = async (): Promise<void> => {
    if (noReloadDue()) return
    // Someone may have begun to operate it during the spread.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    const served = await ports.servedPage()
    if (noReloadDue()) return
    // Or while its HTML was read.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    if (served === 'unread') { step(nextRetryMs(), settle); return }
    retryMs = LOOK_RETRY_MS
    // The release rolled back: a reload would give it the code it runs.
    if (served === 'own' && reason === 'release') { set(null); return }
    reload()
  }
  const read = async (): Promise<void> => {
    if (reloading) return
    if (reading) { readAgain = true; return }
    reading = true
    cancelRetry?.()
    cancelRetry = null
    let served: ServedPage
    try {
      served = await ports.servedPage()
    } finally {
      reading = false
    }
    if (reloading) return
    if (served === 'unread') cancelRetry = ports.schedule(() => { cancelRetry = null; void read() }, nextRetryMs())
    else {
      retryMs = LOOK_RETRY_MS
      if (served === 'other') becomeStale('release')
      else if (reason === 'release') set(null)
    }
    if (readAgain) { readAgain = false; void read() }
  }

  return {
    look: (): void => { void read() },
    partFailed: (): void => {
      if (reason === null) set('part')
      void read()
    },
    frameStale: (): void => { becomeStale('frame') },
    reloadNow: reload,
  }
}
