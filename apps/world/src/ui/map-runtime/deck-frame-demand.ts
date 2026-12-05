/**
 * The Deck overlay draws on its own canvas with its own animation loop, and that loop asks the browser for every frame
 * while it runs, whether or not anything changed. A map at rest needs none: Deck redraws the camera synchronously on
 * each MapLibre render. The loop is needed only for a short while after something wakes it (the pointer moved, since
 * hover picking runs in the loop; the layers or picking settings changed; the map rendered or resized) and for as long
 * as Deck still has work (a redraw pending, a layer still loading its icon atlas). Then it stops until the next wake.
 */
export interface DeckFrameLoop {
  readonly start: () => unknown
  readonly stop: () => unknown
}

export interface DeckFrameDemandConfig {
  /** Deck's animation loop; Deck has started it. */
  readonly loop: DeckFrameLoop
  /** Deck still has work for its loop. */
  readonly busy: () => boolean
  readonly quietMs: number
  readonly now?: () => number
  readonly setTimer?: (run: () => void, delayMs: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
}

export interface DeckFrameDemand {
  readonly wake: () => void
  readonly destroy: () => void
}

/** Long enough for a pick after the last pointer move and for the canvas's resize observer to answer. */
export const deckQuietMs = 100

export const createDeckFrameDemand = (config: DeckFrameDemandConfig): DeckFrameDemand => {
  const now = config.now ?? (() => performance.now())
  const setTimer = config.setTimer ?? ((run: () => void, delayMs: number) => setTimeout(run, delayMs))
  const clearTimer = config.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let running = true
  let lastWakeAtMs = now()
  let timer: unknown = null
  let destroyed = false

  const arm = (delayMs: number): void => {
    if (timer === null) timer = setTimer(check, delayMs)
  }

  function check(): void {
    timer = null
    if (destroyed || !running) return
    const quietForMs = now() - lastWakeAtMs
    if (quietForMs < config.quietMs) {
      arm(config.quietMs - quietForMs)
      return
    }
    if (config.busy()) {
      arm(config.quietMs)
      return
    }
    running = false
    config.loop.stop()
  }

  arm(config.quietMs)
  return {
    wake: () => {
      if (destroyed) return
      lastWakeAtMs = now()
      if (!running) {
        running = true
        void config.loop.start()
      }
      arm(config.quietMs)
    },
    destroy: () => {
      destroyed = true
      if (timer !== null) clearTimer(timer)
      timer = null
    },
  }
}
