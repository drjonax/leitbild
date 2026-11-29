// One periodic read per Run for the pages of one browser that show it (with shared-run-socket.ts): the page holding
// the read's lock asks the server every period while any page wants the answer, and passes each answer on a
// BroadcastChannel; every page applies it. A page wants answers while it is in sight; one out of sight (rate 0) asks
// nothing, and the holder keeps asking for the others for as long as they say they want it.

import type { SharedRunSocketPorts } from './shared-run-socket.ts'

export type SharedPollPorts = Pick<SharedRunSocketPorts, 'channel' | 'lock'>

type PollMessage<T> = { readonly kind: 'answer'; readonly value: T } | { readonly kind: 'want' }

export interface SharedPoll {
  /** Stops asking, listening and wanting; the lock passes to the next page. */
  readonly stop: () => void
}

export const createSharedPoll = <T>(config: {
  readonly name: string
  readonly everyMs: number
  readonly read: () => Promise<T>
  readonly apply: (value: T) => void
  /** Whether this page wants answers now (false while it is out of sight). */
  readonly wanted: () => boolean
  readonly ports: SharedPollPorts
  readonly timers?: { readonly every: (callback: () => void, ms: number) => () => void; readonly now: () => number }
}): SharedPoll => {
  const timers = config.timers ?? {
    every: (callback: () => void, ms: number) => { const id = setInterval(callback, ms); return () => clearInterval(id) },
    now: () => Date.now(),
  }
  const channel = config.ports.channel(`leitbild-run-poll:${config.name}`)
  const abort = new AbortController()
  let holder = false
  let stopped = false
  let othersWantUntil = 0
  let asking = false
  let release: (() => void) | null = null

  channel.onmessage = (event): void => {
    const message = event.data as PollMessage<T> | null
    if (stopped || typeof message !== 'object' || message === null) return
    if (message.kind === 'want') othersWantUntil = timers.now() + 2.5 * config.everyMs
    else if (message.kind === 'answer' && !holder) config.apply(message.value)
  }

  const tick = (): void => {
    if (stopped) return
    if (!holder) {
      if (config.wanted()) channel.postMessage({ kind: 'want' } satisfies PollMessage<T>)
      return
    }
    if (asking || !(config.wanted() || timers.now() < othersWantUntil)) return
    asking = true
    void config.read().then(value => {
      if (stopped) return
      config.apply(value)
      channel.postMessage({ kind: 'answer', value } satisfies PollMessage<T>)
    }, () => { /* the page shows its own read failures; the next period asks again */ }).finally(() => { asking = false })
  }
  const stopTicking = timers.every(tick, config.everyMs)
  config.ports.lock(`leitbild-run-poll:${config.name}`, abort.signal, async () => {
    if (stopped) return
    holder = true
    await new Promise<void>(resolve => { release = resolve })
  }).catch(() => { /* stopped before the lock came */ })

  return {
    stop: (): void => {
      if (stopped) return
      stopped = true
      stopTicking()
      abort.abort()
      release?.()
      channel.onmessage = null
      channel.close()
    },
  }
}
