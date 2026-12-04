import { createChunkFailureWatch, type ChunkFailureWatch, type OperationSignals } from './chunk-failure.ts'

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
  const watchedWindows = new WeakSet<Window>()
  const watchedDocuments = new WeakSet<Document>()
  const watchFrame = (frame: HTMLIFrameElement): void => {
    if (frame.contentDocument !== null && frame.contentWindow !== null) watch(frame.contentWindow)
  }
  // A frame's load is heard in the capture phase of the document that holds it, each time it loads a page.
  const frameLoaded = (event: Event): void => { if (isFrame(event.target)) watchFrame(event.target) }
  const watch = (view: Window): void => {
    if (!watchedWindows.has(view)) {
      watchedWindows.add(view)
      for (const type of inputEvents) view.addEventListener(type, noteInput, { capture: true, passive: true })
      view.addEventListener('input', noteTyping, { capture: true, passive: true })
    }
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

/** Whether the Host serves this page's address now: before a reload a page makes sure it will not land on an error. */
const servedNow = async (): Promise<boolean> => {
  try {
    return (await fetch(location.href, { cache: 'no-store' })).ok
  } catch (error) {
    console.warn('Leitbild was updated; this page reloads once the Host answers again', error)
    return false
  }
}

let watch: ChunkFailureWatch | null = null
let stale = $state(false)

/** Starts the page's watch: from now on a chunk that fails to load makes the page say Leitbild was updated. */
export const startChunkFailureWatch = (): void => {
  if (watch !== null) throw new Error('The Host page already watches its chunks')
  const signals = trackSignals(window)
  const started = createChunkFailureWatch({
    now: Date.now,
    random: Math.random,
    schedule: (run, delayMs) => {
      const id = window.setTimeout(run, delayMs)
      return () => { window.clearTimeout(id) }
    },
    signals,
    served: servedNow,
    reload: () => { location.reload() },
    onStale: () => { stale = true },
  })
  watch = started
  // The import that failed still fails where it was asked for, and says so there.
  window.addEventListener('vite:preloadError', () => { started.failed() })
}

/** Whether a chunk failed: the page's notice shows while it did. */
export const chunkFailed = (): boolean => stale

/** The person pressed Reload in the notice. */
export const reloadAfterChunkFailure = (): void => {
  if (watch === null) throw new Error('The Host page does not watch its chunks')
  watch.reloadNow()
}
