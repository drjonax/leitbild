// When a part of the Host page's code fails to load (Vite's `vite:preloadError`), the page says so at once and offers
// Reload, and reads the HTML its own address serves, which names the entry script a reload would run: the build
// content-addresses every chunk, so the name changes exactly when the page's code would.
// - The HTML names another entry (a release replaced the chunk): the page says Leitbild was updated. Nobody operating
//   it, it reloads at a moment spread over RELOAD_SPREAD_MS, so that the screens of every browser do not reload
//   together, after reading its HTML once more: still another entry, it reloads; its own again (a release rolled
//   back), it says only that a part did not load; not readable now (the Host may be restarting), it tries again later.
//   Someone operating it, it never reloads by itself: the notice stays until they press Reload or stop operating it.
// - The HTML names its own entry: a reload would give it the same code, so it never reloads by itself.
// - The HTML cannot be read: it reads it again, at growing intervals.
// Pure: time, chance, timers, the page's signals, its HTML and the reload are ports (chunk-failure-page.svelte.ts).

/** Input this recent means someone operates the page. */
export const OPERATED_FOR_MS = 120_000
/** A page nobody operates reloads at a moment drawn evenly from [0, RELOAD_SPREAD_MS) after it learns of a release. */
export const RELOAD_SPREAD_MS = 30_000
/** A page operated only through an open dialog or unsent text looks again this often. */
export const OPERATED_RECHECK_MS = 15_000
/** A page that could not read its HTML reads it again after this long, doubling each time up to LOOK_RETRY_MAX_MS. */
export const LOOK_RETRY_MS = 5_000
export const LOOK_RETRY_MAX_MS = 60_000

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

/** What the page's HTML says now: it names the page's own entry, another, or it could not be read. */
export type ServedPage = 'own' | 'other' | 'unread'

/** The module scripts an HTML text names, each as the path of its address resolved against `base`. */
export const moduleScriptPaths = (html: string, base: string): ReadonlyArray<string> => [...html.matchAll(/<script\b[^>]*>/g)]
  .map(match => match[0])
  .filter(tag => /\btype=["']module["']/.test(tag))
  .flatMap(tag => {
    const source = /\bsrc=["']([^"']+)["']/.exec(tag)?.[1]
    return source === undefined ? [] : [new URL(source, base).pathname]
  })

/**
 * What the HTML `html`, read from `base`, says to a page whose entry is at `ownEntry` (a path). A built page names
 * exactly one module script, its entry chunk, and the entry module reads its own address as that chunk's URL; a
 * development page names the entry module beside Vite's client. HTML that names no module script is not the page's.
 */
export const servedPageOf = (html: string, base: string, ownEntry: string): ServedPage => {
  const scripts = moduleScriptPaths(html, base)
  if (scripts.length === 0) return 'unread'
  return scripts.includes(ownEntry) ? 'own' : 'other'
}

/** Why the notice shows: `part`, a part did not load and the page's code is unchanged; `release`, Leitbild was updated. */
export type ChunkFailure = 'part' | 'release'

export interface ChunkFailurePorts {
  readonly now: () => number
  /** A number in [0, 1). */
  readonly random: () => number
  /** Runs `run` after `delayMs`; returns its cancel. */
  readonly schedule: (run: () => void, delayMs: number) => () => void
  readonly signals: () => OperationSignals
  /** Reads the HTML the page's own address serves now. */
  readonly servedPage: () => Promise<ServedPage>
  readonly reload: () => void
  /** What the page's notice says now; it shows from the first failure on. */
  readonly onStale: (failure: ChunkFailure) => void
}

export interface ChunkFailureWatch {
  readonly failed: () => void
  /** The person pressed Reload. */
  readonly reloadNow: () => void
}

export const createChunkFailureWatch = (ports: ChunkFailurePorts): ChunkFailureWatch => {
  let failure: ChunkFailure | null = null
  let reloading = false
  let reading = false
  let retryMs = LOOK_RETRY_MS
  let cancel: (() => void) | null = null
  const wait = (delayMs: number, then: () => void): void => {
    cancel?.()
    cancel = ports.schedule(() => { cancel = null; then() }, delayMs)
  }
  const nextRetryMs = (): number => {
    const delayMs = retryMs
    retryMs = Math.min(retryMs * 2, LOOK_RETRY_MAX_MS)
    return delayMs
  }
  const set = (next: ChunkFailure): void => {
    if (next === failure) return
    failure = next
    ports.onStale(next)
  }
  const reload = (): void => {
    reloading = true
    cancel?.()
    cancel = null
    ports.reload()
  }
  // Whether the page knows of a release, and whether it has no reload of its own to make. Functions, as they are asked
  // again after a read of the HTML, during which either may have changed.
  const knowsRelease = (): boolean => failure === 'release'
  const noReloadDue = (): boolean => reloading || !knowsRelease()
  const settle = (): void => {
    if (noReloadDue()) return
    const now = ports.now()
    const signals = ports.signals()
    if (isOperated(signals, now)) { wait(recheckInMs(signals, now), settle); return }
    wait(Math.floor(ports.random() * RELOAD_SPREAD_MS), () => { void reloadIfIdle() })
  }
  const reloadIfIdle = async (): Promise<void> => {
    if (noReloadDue()) return
    // Someone may have begun to operate it during the spread.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    const served = await ports.servedPage()
    if (noReloadDue()) return
    // Or while its HTML was read.
    if (isOperated(ports.signals(), ports.now())) { settle(); return }
    if (served === 'unread') { wait(nextRetryMs(), settle); return }
    retryMs = LOOK_RETRY_MS
    // The release rolled back: a reload would give it the code it runs, whose part did not load.
    if (served === 'own') { set('part'); return }
    reload()
  }
  const read = async (): Promise<void> => {
    if (reloading || reading || knowsRelease()) return
    reading = true
    let served: ServedPage
    try {
      served = await ports.servedPage()
    } finally {
      reading = false
    }
    if (reloading || knowsRelease()) return
    if (served === 'unread') { wait(nextRetryMs(), () => { void read() }); return }
    retryMs = LOOK_RETRY_MS
    if (served === 'other') { set('release'); settle() }
  }
  return {
    failed: (): void => {
      if (failure === null) set('part')
      void read()
    },
    reloadNow: reload,
  }
}
