type Listening = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

/**
 * A drag on the map ends when the pointer leaves the page, the browser
 * cancels the pointer or takes its capture, or the page loses focus. In a
 * frame of another site (an external screen) the release can happen outside
 * the frame, where this page never hears it: without this the map would keep
 * panning with no button held. Only a drag that started on the map is ended
 * (`stop`, MapLibre's map.stop(), resets its gesture handlers); animations
 * without a drag are left alone. Returns the stop.
 */
export const endDragsOnLeave = (config: {
  /** Where a drag starts: the map's canvas container. */
  readonly surface: Listening
  /** The page's root element, whose pointerleave means the pointer left the page. */
  readonly page: Listening
  readonly window: Listening
  readonly stop: () => void
}): (() => void) => {
  let dragging = false
  const begin = (event: Event): void => { if ((event as PointerEvent).button === 0 || (event as PointerEvent).pointerType === 'touch') dragging = true }
  const finish = (): void => { dragging = false }
  const end = (): void => {
    if (!dragging) return
    dragging = false
    config.stop()
  }
  const listeners: ReadonlyArray<readonly [Listening, string, (event: Event) => void]> = [
    [config.surface, 'pointerdown', begin],
    [config.window, 'pointerup', finish],
    [config.page, 'pointerleave', end],
    [config.window, 'pointercancel', end],
    [config.surface, 'lostpointercapture', end],
    [config.window, 'blur', end],
  ]
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener)
  return () => { for (const [target, type, listener] of listeners) target.removeEventListener(type, listener) }
}
