import { createReleaseWatch, LOOK_RETRY_MAX_MS, LOOK_RETRY_MS, type ReleaseWatch, type ServedPage, type StaleReason } from './release-watch.ts'
import { servedPageOf } from './page-entry.ts'
import { trackOperationSignals, type OperationSignalsTracker } from './operation-signals.ts'

// This page's release watch (release-watch.ts), started once by its entry (main.ts, embed/main.ts) with the entry's
// own address. The World page watches; so does an embed page of its own (in a Host window, an Agents message, a tab,
// another site's frame). An embed page framed by a World page leaves the decision to that page, which reloads them
// both: it reads its own HTML as a watch would and tells the page, through its frame element, what it found.

/** Marks the document of a page that watches its release, and so that of every frame inside it. */
export const RELEASE_WATCH_ATTRIBUTE = 'data-release-watch'
/** Dispatched on its frame element by an embed page inside a page that watches, whose address names other code. */
export const FRAME_STALE_EVENT = 'leitbild:frame-stale'
/** Dispatched on its frame element by an embed page inside a page that watches, a part of whose code failed to load. */
export const FRAME_PART_EVENT = 'leitbild:frame-part-failed'
/**
 * How often an embed page that watches its own release reads its HTML: it has no live connection whose loss tells it
 * of a release, and a request that fails while World restarts may come too seldom, or the restart too quickly, to be
 * seen. One small read a minute per screen.
 */
export const EMBED_LOOK_EVERY_MS = 60_000
/** A read of the page's HTML that takes longer counts as unread. */
const READ_TIMEOUT_MS = 10_000

interface Framed {
  readonly own: string
  readonly frame: Element
  readonly reported: Set<string>
  reading: boolean
  retryMs: number
}

type PageRelease =
  | { readonly kind: 'watch'; readonly watch: ReleaseWatch; readonly tracker: OperationSignalsTracker }
  | { readonly kind: 'framed'; readonly framed: Framed }

let page: PageRelease | null = null

const started = (): PageRelease => {
  if (page === null) throw new Error('This page has no release watch; its entry starts one (ui/release/page-release.ts)')
  return page
}

/** What this page's own address serves now, for a page whose entry is at `own` (page-entry.ts). */
const servedPage = async (own: string): Promise<ServedPage> => {
  try {
    const response = await fetch(location.href, { cache: 'no-store', signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
    if (!response.ok) {
      console.warn(`This page's address answered HTTP ${response.status}; it reads it again later to learn whether Leitbild was updated`)
      return 'unread'
    }
    const served = servedPageOf(await response.text(), response.url, own)
    if (served === 'unread') console.warn('This page\'s address answered with no module script; it reads it again later to learn whether Leitbild was updated')
    return served
  } catch (error) {
    console.warn('This page\'s address did not answer; it reads it again later to learn whether Leitbild was updated', error)
    return 'unread'
  }
}

const report = (framed: Framed, event: string): void => {
  if (framed.reported.has(event)) return
  framed.reported.add(event)
  const view = framed.frame.ownerDocument.defaultView
  if (view === null) throw new Error('The page framing this view has no window')
  framed.frame.dispatchEvent(new view.Event(event, { bubbles: true }))
}

/** A framed embed page reads its HTML as a watch would, until it could, and reports other code to its page. */
const lookFramed = async (framed: Framed): Promise<void> => {
  if (framed.reading || framed.reported.has(FRAME_STALE_EVENT)) return
  framed.reading = true
  const served = await servedPage(framed.own)
  framed.reading = false
  if (served === 'other') { report(framed, FRAME_STALE_EVENT); return }
  if (served === 'own') { framed.retryMs = LOOK_RETRY_MS; return }
  window.setTimeout(() => { void lookFramed(framed) }, framed.retryMs)
  framed.retryMs = Math.min(framed.retryMs * 2, LOOK_RETRY_MAX_MS)
}

/**
 * Starts this page's watch; `entryUrl` is its entry module's `import.meta.url`, and `onStale` hears why the page must
 * reload, and when it no longer must (release-notice.svelte.ts). A page that watches reads its HTML every
 * `lookEveryMs` as well, where it has no live connection to tell it of a release (null: it has one).
 */
export const startPageRelease = (entryUrl: string, onStale: (reason: StaleReason | null) => void, lookEveryMs: number | null): void => {
  if (page !== null) throw new Error('This page already watches its release')
  const own = new URL(entryUrl).pathname
  // Null where the parent is another site's page, or there is none.
  const frame = window.frameElement
  if (frame !== null && frame.ownerDocument.documentElement.hasAttribute(RELEASE_WATCH_ATTRIBUTE)) {
    const framed: Framed = { own, frame, reported: new Set(), reading: false, retryMs: LOOK_RETRY_MS }
    page = { kind: 'framed', framed }
    window.addEventListener('vite:preloadError', () => {
      report(framed, FRAME_PART_EVENT)
      void lookFramed(framed)
    })
    return
  }
  const tracker = trackOperationSignals(window)
  const watch = createReleaseWatch({
    now: Date.now,
    random: Math.random,
    schedule: (run, delayMs) => {
      const id = window.setTimeout(run, delayMs)
      return () => { window.clearTimeout(id) }
    },
    signals: tracker.signals,
    servedPage: () => servedPage(own),
    reload: () => { location.reload() },
    onStale,
  })
  page = { kind: 'watch', watch, tracker }
  document.documentElement.setAttribute(RELEASE_WATCH_ATTRIBUTE, '')
  // Vite dispatches it when a lazily loaded chunk, or a style it needs, does not load; the import still fails where it
  // was asked for, and says so there.
  window.addEventListener('vite:preloadError', () => { watch.partFailed() })
  if (lookEveryMs !== null) window.setInterval(() => { watch.look() }, lookEveryMs)
  document.addEventListener(FRAME_STALE_EVENT, () => { watch.frameStale() })
  document.addEventListener(FRAME_PART_EVENT, () => { watch.partFailed() })
}

/**
 * This page may have missed a release: its connection to World came back after it was lost (a release restarts
 * World). It reads its own HTML to learn whether a reload would give it other code.
 */
export const lookForRelease = (): void => {
  const current = started()
  if (current.kind === 'watch') current.watch.look()
  else void lookFramed(current.framed)
}

/** What the site framing this page says (`use` of live-surfaces/1): a person operates the screen, or no longer does. */
export const noteScreenInUse = (active: boolean): void => {
  const current = started()
  if (current.kind !== 'watch') throw new Error('A framed view is not greeted by a site')
  current.tracker.setScreenInUse(active)
}

/** The person pressed Reload in the notice. */
export const reloadForRelease = (): void => {
  const current = started()
  if (current.kind !== 'watch') throw new Error('A framed view shows no notice of its own')
  current.watch.reloadNow()
}
