import type { OperationSignals } from './release-watch.ts'

// Whether someone operates a page (release-watch.ts OperationSignals), read from the page's document and every
// same-origin frame inside it: a display's or a quick look's frame is part of the page a person works in, and input
// there never reaches the page's own document. A frame of another site is not looked into.

const inputEvents = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'] as const

/**
 * A modal dialog asks a question that waits for its answer. The procedure window carries `aria-modal` to hold the
 * keyboard while it is in front, but it is a window a screen may show for hours, not a question.
 */
export const MODAL_DIALOGS = 'dialog[open], [role="alertdialog"], [aria-modal="true"]:not(.procedure-window)'

/** The fields a person types text into. */
export const TEXT_FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], input[type="password"], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'

// Nodes of a frame belong to its own window, so its constructors are not this one's: nodes are told by their kind.
const isElement = (value: unknown): value is Element => typeof value === 'object' && value !== null && (value as Node).nodeType === 1
const isFrame = (value: unknown): value is HTMLIFrameElement => isElement(value) && value.localName === 'iframe'
const fieldText = (field: Element): string =>
  field.localName === 'input' || field.localName === 'textarea' ? (field as HTMLInputElement).value : field.textContent ?? ''

/** The documents of a page: its own and, depth first, those of its same-origin frames (null contentDocument: another site). */
const pageDocuments = (root: Document): ReadonlyArray<Document> => [root, ...[...root.querySelectorAll('iframe')]
  .flatMap(frame => frame.contentDocument === null ? [] : pageDocuments(frame.contentDocument))]

export interface OperationSignalsTracker {
  readonly signals: () => OperationSignals
  /** What the framing site last said (`use`): someone operates the screen, or no longer does. */
  readonly setScreenInUse: (active: boolean) => void
}

export const trackOperationSignals = (page: Window, now: () => number = Date.now): OperationSignalsTracker => {
  let lastInputAtMs: number | null = null
  let screenInUse = false
  // Fields the person typed into; a field that left its document no longer holds unsent text.
  const typedInto = new Set<Element>()
  const noteInput = (): void => { lastInputAtMs = now() }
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
    const document = view.document
    if (watchedDocuments.has(document)) return
    watchedDocuments.add(document)
    document.addEventListener('load', frameLoaded, true)
    for (const frame of document.querySelectorAll('iframe')) watchFrame(frame)
  }
  watch(page)

  return {
    signals: (): OperationSignals => {
      for (const field of typedInto) if (!field.isConnected) typedInto.delete(field)
      return {
        lastInputAtMs,
        dialogOpen: pageDocuments(page.document).some(document => [...document.querySelectorAll(MODAL_DIALOGS)].some(dialog => dialog.checkVisibility())),
        unsentText: [...typedInto].some(field => fieldText(field).trim() !== ''),
        screenInUse,
      }
    },
    setScreenInUse: (active): void => { screenInUse = active },
  }
}
