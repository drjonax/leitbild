// A page nobody sees draws nothing. Holding back requests is not enough: a framing site's screen told `rate 0` kept
// its renderer busy with work for the eye alone. OpenBridge's alert icons flashed through animated custom properties,
// so every one of them recalculated its document's style on every frame (they now flash by the document's beat,
// embed/vignette/flash-beat.ts); the map's Deck overlay and its frame-lag monitor asked for an animation frame on every
// frame. At rest the document's animations and its beat stand where they are and the page asks the browser for no
// animation frames; on waking every animation is where it would have been had it run on, the beat shows the flash of
// the moment, and the frames asked for meanwhile run once.

/** What a document's animations need for a rest: the running ones, paused and later resumed. */
export interface RestingAnimations {
  readonly getAnimations: () => ReadonlyArray<Animation>
}

/** A beat the document keeps besides its animations (OpenBridge's flashing, embed/vignette/flash-beat.ts). */
export interface DocumentBeat {
  readonly start: () => void
  readonly stop: () => void
}

// One document, one module instance: the beat and whether the document's animations rest.
let documentBeat: DocumentBeat | null = null
let documentResting = false

/** Keeps `beat` going while the document's animations run: from now, or from the wake if they rest. */
export const beatWithTheDocument = (beat: DocumentBeat): void => {
  documentBeat?.stop()
  documentBeat = beat
  if (!documentResting) beat.start()
}

/**
 * Pauses the document's running animations and its beat at `rest`; `wake` resumes each animation that is still paused
 * at the start time it had, so it stands where it would have been, and the beat where it is now. An animation that
 * started, ended or was cancelled meanwhile is left as it is.
 */
export const createAnimationRest = (document: RestingAnimations) => {
  let held: Array<{ readonly animation: Animation; readonly startTime: CSSNumberish | null }> | null = null
  return {
    rest: (): void => {
      if (held !== null) return
      held = []
      documentResting = true
      documentBeat?.stop()
      for (const animation of document.getAnimations()) {
        if (animation.playState !== 'running') continue
        held.push({ animation, startTime: animation.startTime })
        animation.pause()
      }
    },
    wake: (): void => {
      if (held === null) return
      const resting = held
      held = null
      for (const { animation, startTime } of resting) {
        if (animation.playState !== 'paused') continue
        if (startTime === null) animation.play()
        else animation.startTime = startTime
      }
      documentResting = false
      documentBeat?.start()
    },
  }
}

/** The window whose animation frames a rest holds back. */
export interface AnimationFrameWindow {
  requestAnimationFrame: (callback: FrameRequestCallback) => number
  cancelAnimationFrame: (handle: number) => void
}

/**
 * Holds back the animation frames a page asks for while it rests. A frame asked for at rest gets a handle of its own
 * (negative: the browser's are positive) and waits; `open` asks the browser for every waiting one, and a handle
 * cancels its frame before and after that.
 */
export const createAnimationFrameGate = (target: AnimationFrameWindow) => {
  const request = target.requestAnimationFrame.bind(target)
  const cancel = target.cancelAnimationFrame.bind(target)
  let closed = false
  let lastHandle = 0
  const waiting = new Map<number, FrameRequestCallback>()
  const asked = new Map<number, number>()
  target.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    if (!closed) return request(callback)
    lastHandle -= 1
    waiting.set(lastHandle, callback)
    return lastHandle
  }
  target.cancelAnimationFrame = (handle: number): void => {
    if (waiting.delete(handle)) return
    const browserHandle = asked.get(handle)
    if (browserHandle === undefined) { cancel(handle); return }
    asked.delete(handle)
    cancel(browserHandle)
  }
  return {
    close: (): void => { closed = true },
    open: (): void => {
      if (!closed) return
      closed = false
      for (const [handle, callback] of waiting) asked.set(handle, request(time => { asked.delete(handle); callback(time) }))
      waiting.clear()
    },
    /** Frames asked for at rest that have not run (tests). */
    waiting: (): number => waiting.size + asked.size,
  }
}

/** A whole page's rest: its animation frames held back and its document's animations paused. */
export const createPageRest = (page: AnimationFrameWindow & { readonly document: RestingAnimations }) => {
  const frames = createAnimationFrameGate(page)
  const animations = createAnimationRest(page.document)
  return {
    rest: (): void => { frames.close(); animations.rest() },
    wake: (): void => { animations.wake(); frames.open() },
  }
}
