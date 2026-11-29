// One live connection per Run for the pages of one browser that show it: a framing site's screens are several pages
// of one Run (six on Synergon's desk and wall), and each opened its own WebSocket to the same Run. The page that holds
// the Run's lock opens the one WebSocket and passes every message it receives to the others on a BroadcastChannel; the
// others listen. To the realtime controller each is a socket with the WebSocket's shape and life: it opens, carries the
// Run's messages and closes once, and the controller's own reconnect makes the next one. When the page holding the
// connection goes, or its socket closes, every page's socket closes, and the next to take the lock opens a new one.
//
// Only the page holding the connection can send: steering and role switches need a socket of their own, so an
// external screen in open mode (it switches no roles and steers nothing) is the one user.

export interface RunSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  onopen: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  onmessage: ((event: { readonly data: string }) => void) | null
  send(data: string): void
  close(): void
}

/** What the shared socket uses of the browser; tests pass their own. */
export interface SharedRunSocketPorts {
  readonly openSocket: (url: string) => RunSocket
  readonly channel: (name: string) => { postMessage(message: unknown): void; onmessage: ((event: { readonly data: unknown }) => void) | null; close(): void }
  /** navigator.locks.request: `granted` runs while the lock is held, until the promise it returns settles. */
  readonly lock: (name: string, signal: AbortSignal, granted: () => Promise<void>) => Promise<void>
  /** Calls `left` when this page goes (pagehide); returns a function that stops listening. */
  readonly onPageLeave: (left: () => void) => () => void
}

const CONNECTING = 0, OPEN = 1, CLOSED = 3

type ChannelMessage =
  | { readonly kind: 'hello' }
  | { readonly kind: 'open'; readonly ready: string | null }
  | { readonly kind: 'message'; readonly data: string }
  | { readonly kind: 'closed' }

const isChannelMessage = (value: unknown): value is ChannelMessage => {
  if (typeof value !== 'object' || value === null) return false
  const kind = (value as { readonly kind?: unknown }).kind
  if (kind === 'hello' || kind === 'closed') return true
  if (kind === 'open') { const ready = (value as { readonly ready?: unknown }).ready; return ready === null || typeof ready === 'string' }
  return kind === 'message' && typeof (value as { readonly data?: unknown }).data === 'string'
}

/** Whether this browser offers what sharing needs: a lock manager and BroadcastChannel. */
export const browserSharesRunSockets = (): boolean =>
  typeof BroadcastChannel === 'function' && typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'

export const browserSharedRunSocketPorts = (): SharedRunSocketPorts => ({
  openSocket: url => new WebSocket(url) as unknown as RunSocket,
  channel: name => new BroadcastChannel(name) as unknown as ReturnType<SharedRunSocketPorts['channel']>,
  lock: async (name, signal, granted) => { await navigator.locks.request(name, { signal }, granted) },
  onPageLeave: left => {
    window.addEventListener('pagehide', left)
    return () => window.removeEventListener('pagehide', left)
  },
})

const readyMessage = (data: string): boolean => {
  try { return (JSON.parse(data) as { readonly type?: unknown }).type === 'realtime.ready' } catch { return false }
}

/** A socket for `url` shared by every page of this browser that opens the same url. */
export const createSharedRunSocket = (url: string, ports: SharedRunSocketPorts): RunSocket => {
  const name = `leitbild-run-socket:${url}`
  const channel = ports.channel(name)
  const abort = new AbortController()
  let state = CONNECTING
  let holder = false
  let real: RunSocket | null = null
  let lastReady: string | null = null
  let release: (() => void) | null = null
  let stopLeaving: (() => void) | null = null

  const socket: RunSocket = {
    get readyState() { return state },
    get bufferedAmount() { return real?.bufferedAmount ?? 0 },
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send: (data: string): void => {
      if (!holder || real === null) throw new Error('This screen shares its Run\'s live connection and sends nothing on it')
      real.send(data)
    },
    close: (): void => { end(true) },
  }

  const deliver = (data: string): void => { if (state === OPEN) socket.onmessage?.({ data }) }
  const opened = (ready: string | null): void => {
    if (state !== CONNECTING) return
    state = OPEN
    socket.onopen?.()
    if (ready !== null) deliver(ready)
  }
  /** This socket's one close: told to the controller once, and to the other pages when it held the connection. */
  const end = (asked: boolean): void => {
    if (state === CLOSED) return
    const wasHolder = holder
    state = CLOSED
    abort.abort()
    stopLeaving?.()
    if (real !== null) { const closing = real; real = null; closing.onclose = null; closing.onmessage = null; closing.onopen = null; closing.onerror = null; closing.close() }
    if (wasHolder) channel.postMessage({ kind: 'closed' } satisfies ChannelMessage)
    channel.onmessage = null
    channel.close()
    release?.()
    release = null
    if (!asked) socket.onclose?.()
  }

  channel.onmessage = (event): void => {
    const message = event.data
    if (!isChannelMessage(message) || state === CLOSED) return
    if (holder) {
      // A page that came later asks for the connection's state: it is told the ready the Run gave.
      if (message.kind === 'hello' && state === OPEN) channel.postMessage({ kind: 'open', ready: lastReady } satisfies ChannelMessage)
      return
    }
    if (message.kind === 'open') opened(message.ready)
    else if (message.kind === 'message') { if (state === CONNECTING && readyMessage(message.data)) opened(null); deliver(message.data) }
    else if (message.kind === 'closed') end(false)
  }

  const hold = async (): Promise<void> => {
    // Granted to a page that listened to another: that one's connection is gone, and this socket with it.
    if (state !== CONNECTING) { end(false); return }
    holder = true
    const held = new Promise<void>(resolve => { release = resolve })
    stopLeaving = ports.onPageLeave(() => end(true))
    const ws = ports.openSocket(url)
    real = ws
    ws.onopen = () => {
      opened(null)
      channel.postMessage({ kind: 'open', ready: null } satisfies ChannelMessage)
    }
    ws.onmessage = event => {
      const data = event.data
      if (readyMessage(data)) lastReady = data
      deliver(data)
      channel.postMessage({ kind: 'message', data } satisfies ChannelMessage)
    }
    ws.onerror = () => { socket.onerror?.() }
    ws.onclose = () => { real = null; end(false) }
    await held
  }
  ports.lock(name, abort.signal, hold).catch(error => {
    if (abort.signal.aborted) return
    console.error('The shared live connection could not be arranged', error)
    end(false)
  })
  // Asked once at the start: a page holding an open connection answers with the Run's ready.
  channel.postMessage({ kind: 'hello' } satisfies ChannelMessage)
  return socket
}

