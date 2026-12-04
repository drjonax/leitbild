import { createChunkFailureWatch, servedPageOf, type ChunkFailure, type ChunkFailureWatch, type OperationSignals, type ServedPage } from './chunk-failure.ts'

// The Host page's chunk-failure watch (chunk-failure.ts), started by main.ts before it loads any chunk. Input and
// typing count in the page and in every same-origin frame it holds (a Module's page there is part of what a person
// works in, and its input never reaches this document); dialogs count in the page itself, the frames' own being
// theirs to judge. A frame of another site is not looked into.

const inputEvents = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'] as const
const MODAL_DIALOGS = 'dialog[open], [role="alertdialog"], [aria-modal="true"]'
const TEXT_FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], input[type="password"], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'

// Nodes of a frame belong to its own window, so its constructors are not this one's: nodes are told by their kind.
const isElement = (value: unknown): value is Element => typeof value === 'object' && value !== null && (value as Node).nodeType === 1
const isFrame = (value: unknown): value is HTMLIFrameElement => isElement(value) && value.localName === 'iframe'
const fieldText = (field: Element): string =>
  field.localName === 'input' || field.localName === 'textarea' ? (field as HTMLInputElement).value : field.textContent ?? ''

const trackSignals = (page: Window): (() => OperationSignals) => {
  let lastInputAtMs: number | null = null
  const typedInto = new Set<Element>()
  const noteInput = (): void => { lastInputAtMs = Date.now() }
  const noteTyping = (event: Event): void => {
    const field = event.composedPath()[0]
    if (isElement(field) && field.matches(TEXT_FIELDS)) typedInto.add(field)
  }
  const watchedDocuments = new WeakSet<Document>()
  const watchFrame = (frame: HTMLIFrameElement): void => {
    if (frame.contentDocument !== null && frame.contentWindow !== null) watch(frame.contentWindow)
  }
  // A frame's load is heard in the capture phase of the document that holds it, each time it loads a page.
  const frameLoaded = (event: Event): void => { if (isFrame(event.target)) watchFrame(event.target) }
  const watch = (view: Window): void => {
    // A frame that loads another page keeps its window object but not the listeners on it, so they are added at every
    // load; on a window that has them already, adding them again does nothing.
    for (const type of inputEvents) view.addEventListener(type, noteInput, { capture: true, passive: true })
    view.addEventListener('input', noteTyping, { capture: true, passive: true })
    if (watchedDocuments.has(view.document)) return
    watchedDocuments.add(view.document)
    view.document.addEventListener('load', frameLoaded, true)
    for (const frame of view.document.querySelectorAll('iframe')) watchFrame(frame)
  }
  watch(page)
  return () => {
    for (const field of typedInto) if (!field.isConnected) typedInto.delete(field)
    return {
      lastInputAtMs,
      dialogOpen: [...page.document.querySelectorAll(MODAL_DIALOGS)].some(dialog => dialog.checkVisibility()),
      unsentText: [...typedInto].some(field => fieldText(field).trim() !== ''),
    }
  }
}

/** A read of the page's HTML that takes longer counts as unread. */
const READ_TIMEOUT_MS = 10_000

/** What the HTML this page's address serves says to a page whose entry is at `own` (chunk-failure.ts servedPageOf). */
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

let watch: ChunkFailureWatch | null = null
let failure = $state<ChunkFailure | null>(null)

/** Starts the page's watch, `entryUrl` being its entry module's `import.meta.url`: from now on a chunk that fails to load makes the page say so. */
export const startChunkFailureWatch = (entryUrl: string): void => {
  if (watch !== null) throw new Error('The Host page already watches its chunks')
  const own = new URL(entryUrl).pathname
  const signals = trackSignals(window)
  const started = createChunkFailureWatch({
    now: Date.now,
    random: Math.random,
    schedule: (run, delayMs) => {
      const id = window.setTimeout(run, delayMs)
      return () => { window.clearTimeout(id) }
    },
    signals,
    servedPage: () => servedPage(own),
    reload: () => { location.reload() },
    onStale: next => { failure = next },
  })
  watch = started
  // The import that failed still fails where it was asked for, and says so there.
  window.addEventListener('vite:preloadError', () => { started.failed() })
}

/** Whether a chunk failed: the page's notice shows while it did. */
export const chunkFailed = (): boolean => failure !== null

/** What the notice says: Leitbild was updated, or (the page's code unchanged) a part of it did not load. */
export const chunkFailureText = (): string =>
  failure === 'release' ? 'Leitbild was updated. Reload to continue.' : 'Part of this page did not load. Reload to try again.'

/** The person pressed Reload in the notice. */
export const reloadAfterChunkFailure = (): void => {
  if (watch === null) throw new Error('The Host page does not watch its chunks')
  watch.reloadNow()
}
