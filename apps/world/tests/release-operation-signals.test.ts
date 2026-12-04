import { describe, expect, test } from 'bun:test'
import { MODAL_DIALOGS, TEXT_FIELDS, trackOperationSignals } from '../src/ui/release/operation-signals.ts'

// Whether someone operates a page (ui/release/operation-signals.ts), over a page and its same-origin frames, on
// fakes of the browser's windows, documents and elements: input in a frame counts as input in the page, a frame of
// another site is not looked into, and only text the person typed counts as unsent.

interface FakeElement {
  readonly nodeType: 1
  readonly localName: string
  readonly matches: (selector: string) => boolean
  readonly checkVisibility: () => boolean
  isConnected: boolean
  value?: string
  contentDocument?: FakeDocument | null
  contentWindow?: FakeWindow | null
}

interface FakeDocument extends EventTarget {
  readonly elements: FakeElement[]
  readonly querySelectorAll: (selector: string) => FakeElement[]
}

interface FakeWindow extends EventTarget {
  readonly document: FakeDocument
}

const fakeDocument = (): FakeDocument => {
  const elements: FakeElement[] = []
  return Object.assign(new EventTarget(), {
    elements,
    querySelectorAll: (selector: string) => elements.filter(element => element.isConnected && element.matches(selector)),
  })
}
const fakeWindow = (): FakeWindow => Object.assign(new EventTarget(), { document: fakeDocument() })

const element = (localName: string, selectors: ReadonlyArray<string>, extra: Partial<FakeElement> = {}): FakeElement => ({
  nodeType: 1, localName, isConnected: true, checkVisibility: () => true,
  matches: selector => selectors.includes(selector), ...extra,
})
const textField = (value = ''): FakeElement => element('input', [TEXT_FIELDS], { value })
const frameOf = (view: FakeWindow | null): FakeElement => element('iframe', ['iframe'], { contentDocument: view?.document ?? null, contentWindow: view })

/** An `input` event from `field`: the browser's composed path starts at the field it was typed into. */
const typed = (field: FakeElement): Event => Object.assign(new Event('input'), { composedPath: () => [field] })

const tracker = (page: FakeWindow) => {
  let now = 5_000
  const signals = trackOperationSignals(page as unknown as Window, () => now)
  return { signals: signals.signals, setScreenInUse: signals.setScreenInUse, at: (ms: number) => { now = ms } }
}

describe('what says someone operates a page', () => {
  test('pointer, key, touch and wheel input in the page, and in a same-origin frame it held from the start', () => {
    const page = fakeWindow()
    const display = fakeWindow()
    page.document.elements.push(frameOf(display))
    const watch = tracker(page)
    expect(watch.signals().lastInputAtMs).toBeNull()
    for (const [at, type] of [[6_000, 'pointerdown'], [7_000, 'keydown'], [8_000, 'touchstart'], [9_000, 'wheel'], [10_000, 'pointermove']] as const) {
      watch.at(at)
      page.dispatchEvent(new Event(type))
      expect(watch.signals().lastInputAtMs).toBe(at)
    }
    watch.at(11_000)
    display.dispatchEvent(new Event('pointerdown'))
    expect(watch.signals().lastInputAtMs).toBe(11_000)
  })

  test('input in a frame that loads later, and in a frame of that frame; a frame of another site is not looked into', () => {
    const page = fakeWindow()
    const watch = tracker(page)
    const display = fakeWindow()
    const frame = frameOf(display)
    page.document.elements.push(frame)
    // The load event's target is the frame element: dispatched at the document here, so set it by hand.
    const load = new Event('load')
    Object.defineProperty(load, 'target', { value: frame })
    page.document.dispatchEvent(load)
    watch.at(12_000)
    display.dispatchEvent(new Event('keydown'))
    expect(watch.signals().lastInputAtMs).toBe(12_000)
    const quickLook = fakeWindow()
    const inner = frameOf(quickLook)
    display.document.elements.push(inner)
    const innerLoad = new Event('load')
    Object.defineProperty(innerLoad, 'target', { value: inner })
    display.document.dispatchEvent(innerLoad)
    watch.at(13_000)
    quickLook.dispatchEvent(new Event('pointerdown'))
    expect(watch.signals().lastInputAtMs).toBe(13_000)
    const elsewhere = fakeWindow()
    page.document.elements.push(element('iframe', ['iframe'], { contentDocument: null, contentWindow: elsewhere }))
    watch.at(14_000)
    elsewhere.dispatchEvent(new Event('pointerdown'))
    expect(watch.signals().lastInputAtMs).toBe(13_000)
  })

  test('a visible modal dialog in the page or a frame; a hidden one, and the procedure window, are not questions', () => {
    const page = fakeWindow()
    const display = fakeWindow()
    page.document.elements.push(frameOf(display))
    const watch = tracker(page)
    expect(watch.signals().dialogOpen).toBe(false)
    // The procedure window carries aria-modal, so the selector itself leaves it out.
    expect(MODAL_DIALOGS).toContain('[aria-modal="true"]:not(.procedure-window)')
    const hidden = element('dialog', [MODAL_DIALOGS], { checkVisibility: () => false })
    page.document.elements.push(hidden)
    expect(watch.signals().dialogOpen).toBe(false)
    const confirm = element('div', [MODAL_DIALOGS])
    display.document.elements.push(confirm)
    expect(watch.signals().dialogOpen).toBe(true)
    confirm.isConnected = false
    expect(watch.signals().dialogOpen).toBe(false)
  })

  test('text the person typed that is still there; text the page put in a field, or a field emptied or gone, is not', () => {
    const page = fakeWindow()
    const display = fakeWindow()
    page.document.elements.push(frameOf(display))
    const watch = tracker(page)
    const prefilled = textField('Halden')
    page.document.elements.push(prefilled)
    expect(watch.signals().unsentText).toBe(false)
    const note = textField('Opened valve')
    page.dispatchEvent(typed(note))
    expect(watch.signals().unsentText).toBe(true)
    note.value = '   '
    expect(watch.signals().unsentText).toBe(false)
    note.value = 'Opened valve 2'
    note.isConnected = false
    expect(watch.signals().unsentText).toBe(false)
    const setpoint = textField('42')
    display.dispatchEvent(typed(setpoint))
    expect(watch.signals().unsentText).toBe(true)
    const checkbox = element('input', [])
    page.dispatchEvent(typed(checkbox))
    setpoint.value = ''
    expect(watch.signals().unsentText).toBe(false)
  })

  test('the framing site says when a person operates the screen', () => {
    const watch = tracker(fakeWindow())
    expect(watch.signals().screenInUse).toBe(false)
    watch.setScreenInUse(true)
    expect(watch.signals().screenInUse).toBe(true)
    watch.setScreenInUse(false)
    expect(watch.signals().screenInUse).toBe(false)
  })
})
