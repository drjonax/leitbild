import { createReleaseWatch, type ReleaseWatch } from './release-watch.ts'
import { trackOperationSignals, type OperationSignalsTracker } from './operation-signals.ts'

// This page's release watch (release-watch.ts), started once by its entry (main.ts, embed/main.ts) with the entry's
// own address. The World page watches; so does an embed page of its own (in a Host window, an Agents message, a tab).
// An embed page framed by a World page leaves the decision to that page, which reloads them both: it tells the page,
// through its frame element, when it learns it is stale.

/** Marks the document of a page that watches its release, and so that of every frame inside it. */
export const RELEASE_WATCH_ATTRIBUTE = 'data-release-watch'
/** Dispatched on its frame element by an embed page that is stale inside a page that watches. */
export const FRAME_STALE_EVENT = 'leitbild:frame-stale'

type PageRelease =
  | { readonly kind: 'watch'; readonly watch: ReleaseWatch; readonly tracker: OperationSignalsTracker }
  | { readonly kind: 'framed'; readonly own: string; readonly frame: Element; reported: boolean }

let page: PageRelease | null = null
let stale = $state(false)

const started = (): PageRelease => {
  if (page === null) throw new Error('This page has no release watch; its entry starts one (ui/release/page-release.svelte.ts)')
  return page
}

/** Whether World serves this page's address now: before a reload a page makes sure it will not land on an error. */
const servedNow = async (): Promise<boolean> => {
  try {
    return (await fetch(location.href, { cache: 'no-store' })).ok
  } catch (error) {
    console.warn('Leitbild was updated; this page reloads once World answers again', error)
    return false
  }
}

const reportToFrame = (framed: Extract<PageRelease, { kind: 'framed' }>): void => {
  if (framed.reported) return
  framed.reported = true
  const view = framed.frame.ownerDocument.defaultView
  if (view === null) throw new Error('The page framing this view has no window')
  framed.frame.dispatchEvent(new view.Event(FRAME_STALE_EVENT, { bubbles: true }))
}

/** Starts this page's watch; `entryUrl` is its entry module's `import.meta.url`. */
export const startPageRelease = (entryUrl: string): void => {
  if (page !== null) throw new Error('This page already watches its release')
  const own = new URL(entryUrl).pathname
  // Null where the parent is another site's page, or there is none.
  const frame = window.frameElement
  if (frame !== null && frame.ownerDocument.documentElement.hasAttribute(RELEASE_WATCH_ATTRIBUTE)) {
    const framed: PageRelease = { kind: 'framed', own, frame, reported: false }
    page = framed
    window.addEventListener('vite:preloadError', () => { reportToFrame(framed) })
    return
  }
  const tracker = trackOperationSignals(window)
  const watch = createReleaseWatch(own, {
    now: Date.now,
    random: Math.random,
    schedule: (run, delayMs) => {
      const id = window.setTimeout(run, delayMs)
      return () => { window.clearTimeout(id) }
    },
    signals: tracker.signals,
    served: servedNow,
    reload: () => { location.reload() },
    onStale: value => { stale = value },
  })
  page = { kind: 'watch', watch, tracker }
  document.documentElement.setAttribute(RELEASE_WATCH_ATTRIBUTE, '')
  // Vite dispatches it when a lazily loaded chunk, or a style it needs, does not load; the import still fails where it
  // was asked for, and says so there.
  window.addEventListener('vite:preloadError', () => { watch.partStale() })
  document.addEventListener(FRAME_STALE_EVENT, () => { watch.partStale() })
}

/** World named the UI entry it serves for this kind of page (core/ui-build.ts). */
export const noteServedEntry = (entry: string): void => {
  const current = started()
  if (current.kind === 'watch') current.watch.served(entry)
  else if (entry !== current.own) reportToFrame(current)
}

/** What the site framing this page says (`use` of live-surfaces/1): a person operates the screen, or no longer does. */
export const noteScreenInUse = (active: boolean): void => {
  const current = started()
  if (current.kind !== 'watch') throw new Error('A framed view is not greeted by a site')
  current.tracker.setScreenInUse(active)
}

/** Whether this page must reload: its notice shows while it is. */
export const releaseStale = (): boolean => stale

// The notices in a status line now: the page's own floating notice shows only while there is none.
let inlineNotices = $state(0)

/** A notice in a status line is mounted; returns its release, for when it unmounts. */
export const holdInlineNotice = (): (() => void) => {
  inlineNotices += 1
  return () => { inlineNotices -= 1 }
}

export const inlineNoticeShown = (): boolean => inlineNotices > 0

/** The person pressed Reload in the notice. */
export const reloadForRelease = (): void => {
  const current = started()
  if (current.kind !== 'watch') throw new Error('A framed view shows no notice of its own')
  current.watch.reloadNow()
}
