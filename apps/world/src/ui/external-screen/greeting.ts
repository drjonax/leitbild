import { isScreenParentOrigin } from '../../core/external-screens.ts'

// The greeting between an external screen's page and the site that frames it
// (`live-surfaces/1`). Every message carries the protocol name.
//
//   page -> site   ready  {v: 1, pixels: false, operable: true}   once the page script has started
//   site -> page   hello  {width, height, fps, use}                answer to each ready, and on every frame load
//   page -> site   status {state, run, view, text?}                starting, live, waiting, ended, refused; again on each hello
//   site -> page   rate   {fps}                                    0 while the screen is out of sight
//   site -> page   use    {active}                                 a person operates the screen, or stops
//   page -> site   leave  {}                                       an Esc nothing in the page used
//
// The page greets only a parent whose origin is on the list the server's
// frame-ancestors names (core/external-screens.ts), posts only to that exact
// origin and reads only messages from that window and origin.

export const GREETING_PROTOCOL = 'live-surfaces/1'
export const STATUS_TEXT_MAX = 140

export type ScreenState = 'starting' | 'live' | 'waiting' | 'ended' | 'refused'

export type SiteMessage =
  | { readonly type: 'hello'; readonly width: number; readonly height: number; readonly fps: number; readonly use: boolean }
  | { readonly type: 'rate'; readonly fps: number }
  | { readonly type: 'use'; readonly active: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** A message from the framing site, or null for anything else (another protocol, a malformed one). */
export const parseSiteMessage = (data: unknown): SiteMessage | null => {
  if (!isRecord(data) || data.protocol !== GREETING_PROTOCOL) return null
  if (data.type === 'hello') {
    return count(data.width) && count(data.height) && count(data.fps) && typeof data.use === 'boolean'
      ? { type: 'hello', width: data.width, height: data.height, fps: data.fps, use: data.use } : null
  }
  if (data.type === 'rate') return count(data.fps) ? { type: 'rate', fps: data.fps } : null
  if (data.type === 'use') return typeof data.active === 'boolean' ? { type: 'use', active: data.active } : null
  return null
}

/** One line of at most STATUS_TEXT_MAX characters, without control or bidirectional-override characters. */
export const statusText = (text: string): string =>
  text.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, STATUS_TEXT_MAX)

/**
 * The origin of the site framing this page, when it is one the page greets:
 * the parent's origin from `location.ancestorOrigins` where the browser
 * gives it, else from the referrer. Null for a page of its own, a page
 * Leitbild frames, and any other site.
 */
export const screenParentOrigin = (page: {
  readonly framed: boolean
  readonly ownOrigin: string
  readonly ancestorOrigins: ArrayLike<string> | undefined
  readonly referrer: string
}): string | null => {
  if (!page.framed) return null
  let origin: string | null = page.ancestorOrigins !== undefined && page.ancestorOrigins.length > 0 ? page.ancestorOrigins[0]! : null
  if (origin === null) {
    try { origin = new URL(page.referrer).origin } catch { return null }
  }
  return origin !== page.ownOrigin && isScreenParentOrigin(origin) ? origin : null
}

export interface ScreenGreetingPorts {
  readonly parent: { readonly postMessage: (message: unknown, targetOrigin: string) => void }
  readonly parentOrigin: string
  readonly listen: (receive: (event: { readonly origin: string; readonly source: unknown; readonly data: unknown }) => void) => () => void
}

export const createScreenGreeting = (config: {
  readonly ports: ScreenGreetingPorts
  readonly run: string
  /** The view the address names; null where it names none the protocol's pattern allows. */
  readonly view: string | null
  readonly onRate: (fps: number) => void
  readonly onUse: (active: boolean) => void
}) => {
  let state: ScreenState = 'starting'
  let text: string | null = null
  let stop: (() => void) | null = null
  const post = (message: Record<string, unknown>): void => config.ports.parent.postMessage({ protocol: GREETING_PROTOCOL, ...message }, config.ports.parentOrigin)
  const sendStatus = (): void => post({ type: 'status', state, run: config.run, ...(config.view === null ? {} : { view: config.view }), ...(text === null ? {} : { text }) })
  const receive = (event: { readonly origin: string; readonly source: unknown; readonly data: unknown }): void => {
    if (event.source !== config.ports.parent || event.origin !== config.ports.parentOrigin) return
    const message = parseSiteMessage(event.data)
    if (message === null) return
    if (message.type === 'hello') {
      sendStatus()
      // A hello carries the screen's rate as a rate message does: a frame loaded out of sight starts at 0.
      config.onRate(message.fps)
      config.onUse(message.use)
      return
    }
    if (message.type === 'rate') config.onRate(message.fps)
    else config.onUse(message.active)
  }
  return {
    /** Listens to the site and says the page is ready; the site answers with hello. */
    start: (): void => {
      if (stop !== null) return
      stop = config.ports.listen(receive)
      post({ type: 'ready', v: 1, pixels: false, operable: true })
    },
    /** Tells the site the screen's state when it changed; `refused` and `ended` carry a sentence for the operator. */
    status: (next: ScreenState, sentence?: string): void => {
      const nextText = sentence === undefined ? null : statusText(sentence) || null
      // The first sentence of a refusal stands: later failures of the same start (each map tile, say) say nothing new.
      if (next === state && (nextText === text || next === 'refused')) return
      state = next
      text = nextText
      if (stop !== null) sendStatus()
    },
    state: (): ScreenState => state,
    leave: (): void => { if (stop !== null) post({ type: 'leave' }) },
    stop: (): void => { stop?.(); stop = null },
  }
}

export type ScreenGreeting = ReturnType<typeof createScreenGreeting>

/**
 * Esc that nothing in the page used: decided once the key's listeners have
 * all run (each that acts calls preventDefault), so the order they were
 * added in does not matter. Returns the stop.
 */
export const onUnusedEscape = (
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  unused: () => void,
  later: (check: () => void) => void = check => { setTimeout(check, 0) },
): (() => void) => {
  const key = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key !== 'Escape' || keyboard.isComposing) return
    later(() => { if (!event.defaultPrevented) unused() })
  }
  target.addEventListener('keydown', key)
  return () => target.removeEventListener('keydown', key)
}
