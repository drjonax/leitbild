// OpenBridge flashes an alert by animating its tempo's `--flash-<tempo>-on/off` on the element itself
// (palettes/blinking.js, through each alert frame's, icon's and alert button's FlashingController). A step animation
// still costs its document a style pass on every frame: a display with alerts standing recalculated its style 60 times
// a second for a picture that changes 2.5 times. Here one beat per document sets the same six properties on <html>,
// which every element inherits (OpenBridge registers them `inherits: true`), only at the instants a tempo turns on or
// off, and no element animates its own. The tempos, phases and names are OpenBridge's own; every tempo lights
// together at the start of the longest cycle, counted from the epoch, so every document flashes in step. The beat
// rests and wakes with the document's animations (page-rest.ts).
import { FLASH_ON_MS, FLASH_TEMPOS, flashPeriodMs, flashVariable } from '@oicl/openbridge-webcomponents/dist/palettes/blinking.js'
import { FlashingController } from '@oicl/openbridge-webcomponents/dist/palettes/flashing-controller.js'
import { beatWithTheDocument } from '../../page-rest.ts'
import type { WorldClockTimers } from '../../world-clock.ts'

/** The value of every flash property at wall time `nowMs`, and the next instant one of them changes. */
export const flashAt = (nowMs: number): { readonly values: ReadonlyMap<string, string>; readonly nextMs: number } => {
  const values = new Map<string, string>()
  let nextMs = Infinity
  for (const tempo of FLASH_TEMPOS) {
    const period = flashPeriodMs(tempo)
    const phase = ((nowMs % period) + period) % period
    const lit = phase < FLASH_ON_MS[tempo]
    values.set(flashVariable(tempo, 'on'), lit ? '1' : '0')
    values.set(flashVariable(tempo, 'off'), lit ? '0' : '1')
    nextMs = Math.min(nextMs, nowMs - phase + (lit ? FLASH_ON_MS[tempo] : period))
  }
  return { values, nextMs }
}

/**
 * Sets the flash properties at each instant one changes, and only the ones that do. A wake a little early finds
 * nothing changed and asks again for the same instant.
 */
export const createFlashBeat = (ports: { readonly timers: WorldClockTimers; readonly set: (name: string, value: string) => void }) => {
  const shown = new Map<string, string>()
  let cancel: (() => void) | null = null
  const beat = (): void => {
    const now = ports.timers.now()
    const { values, nextMs } = flashAt(now)
    for (const [name, value] of values) {
      if (shown.get(name) === value) continue
      shown.set(name, value)
      ports.set(name, value)
    }
    cancel = ports.timers.after(nextMs - now, beat)
  }
  return {
    start: (): void => { if (cancel === null) beat() },
    stop: (): void => { cancel?.(); cancel = null },
  }
}

/** Flashes this document's OpenBridge alerts by one beat on <html> instead of an animation on each element. */
export const beatOpenBridgeFlashing = (): void => {
  // The controller installs its element's animation only from these two; without them it never does, and its class
  // (`flash-<tempo>`) still tells the element's style which tempo to read.
  FlashingController.prototype.hostConnected = () => {}
  FlashingController.prototype.hostUpdated = () => {}
  const root = document.documentElement
  beatWithTheDocument(createFlashBeat({
    timers: {
      now: () => performance.timeOrigin + performance.now(),
      after: (delayMs, run) => { const timer = setTimeout(run, delayMs); return () => { clearTimeout(timer) } },
    },
    set: (name, value) => { root.style.setProperty(name, value) },
  }))
}
