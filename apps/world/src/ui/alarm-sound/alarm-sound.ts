// The alarm sound of one Run in one browser (features/displays/alerts/audible.ts says what is due): every page that
// shows the Run knows what is due, and one of them sounds it, as one annunciator sounds in one control room. The page
// holding the Run's sound lock sounds; a page asks for the lock only while the browser lets it sound and it is in
// sight, so a page whose sound waits for a press never holds the lock from one that could sound. The holder says so on
// a BroadcastChannel every second, so a page that cannot sound itself still knows the sound is heard.
//
// The person's mute is this browser's, for every page and Run (as the theme is): it holds a due sound back and changes
// nothing in the Run, no acknowledgement, no alarm state, no record. A page shows its control while a sound is due,
// sounding or held back, so a muted page never looks like a quiet plant (NUREG-0700 Rev. 4, 4.3.5-1, 4.3.6-1).

import type { AlarmTone } from '../../features/displays/alerts/audible.ts'
import type { SharedRunSocketPorts } from '../app/shared-run-socket.ts'

/** What a page's control shows: nothing while nothing is due. */
export type AlarmSoundView =
  | { readonly kind: 'quiet' }
  /** Due and heard: this page or another of the browser sounds it. */
  | { readonly kind: 'sounding'; readonly tone: AlarmTone }
  /** Due and held back by the person's mute. */
  | { readonly kind: 'muted'; readonly tone: AlarmTone }
  /** Due, and no page may sound yet: the browser waits for a press on the page. */
  | { readonly kind: 'blocked'; readonly tone: AlarmTone }

/** A page's sound output (web-audio.ts); tests pass their own. */
export interface AlarmAudio {
  /** Whether the browser lets this page sound now. */
  readonly allowed: () => boolean
  /** Asks the browser to let this page sound, inside a press or key: settles once it has answered. */
  readonly unlock: () => Promise<void>
  /** Sounds a tone's pattern, repeated until another replaces it; null fades it out. The same tone again changes nothing. */
  readonly sound: (tone: AlarmTone | null) => void
  /** Rings back once, beside nothing: it ends by itself. */
  readonly ringBack: () => void
  /** Fades out everything the page sounds, a ring-back too. */
  readonly silence: () => void
  readonly close: () => void
}

/** The person's mute, kept by the browser for all its pages. */
export interface AlarmMuteStore {
  readonly muted: () => boolean
  readonly set: (muted: boolean) => void
  /** Calls `changed` when another page changes it; returns a function that stops listening. */
  readonly watch: (changed: () => void) => () => void
}

export interface AlarmSoundPorts {
  readonly channel: SharedRunSocketPorts['channel']
  readonly lock: SharedRunSocketPorts['lock']
  readonly mute: AlarmMuteStore
  /** Made on first need; `changed` is called when the browser starts or stops letting the page sound. */
  readonly audio: (changed: () => void) => AlarmAudio
  readonly now: () => number
  readonly every: (callback: () => void, ms: number) => () => void
}

export interface AlarmSound {
  /** What is due now, from the Run's alerts as this page reads them; `ringBack`: an alarm returned to normal unacknowledged since the last update. */
  readonly update: (due: { readonly tone: AlarmTone | null; readonly ringBack: boolean }) => void
  /** The page is out of sight (an external screen at rate 0): it sounds nothing and leaves the lock to the others. */
  readonly rest: (resting: boolean) => void
  /** A press on the control: mute what sounds, sound what is muted, or ask the browser to let the page sound. */
  readonly press: () => void
  /** Any press or key on the page: the browser may now let it sound. */
  readonly gesture: () => void
  readonly stop: () => void
}

/** How often the holder says it holds the lock, and how long a page trusts that it still does. */
export const ALARM_HOLDER_EVERY_MS = 1_000
const HOLDER_TRUST_MS = 2.5 * ALARM_HOLDER_EVERY_MS
/** A ring-back is short and finite (4.2.3-5): one in this time at most, so a cascade of returns rings once. */
export const RING_BACK_EVERY_MS = 5_000

type HolderMessage = { readonly kind: 'holding' }

export const createAlarmSound = (config: { readonly name: string; readonly ports: AlarmSoundPorts; readonly onView: (view: AlarmSoundView) => void }): AlarmSound => {
  const { ports } = config
  const channel = ports.channel(`leitbild-alarm-sound:${config.name}`)
  let due: AlarmTone | null = null
  let resting = false
  let stopped = false
  let audio: AlarmAudio | null = null
  let holder = false
  let asking: AbortController | null = null
  let release: (() => void) | null = null
  let holderSeenAt = -Infinity
  let lastRingBack = -Infinity
  let view: AlarmSoundView = { kind: 'quiet' }

  const audioOf = (): AlarmAudio => audio ?? (audio = ports.audio(() => { if (!stopped) settle() }))

  /** Ask for the lock while the page may sound and is in sight; leave it otherwise. */
  const settleLock = (): void => {
    const able = !stopped && !resting && audio !== null && audio.allowed()
    if (able && asking === null) {
      const request = new AbortController()
      asking = request
      void ports.lock(`leitbild-alarm-sound:${config.name}`, request.signal, async () => {
        if (asking !== request) return
        holder = true
        channel.postMessage({ kind: 'holding' } satisfies HolderMessage)
        settle()
        await new Promise<void>(resolve => { release = resolve })
      }).catch(() => { /* left before the lock came */ })
    } else if (!able && asking !== null) {
      asking.abort()
      asking = null
      release?.()
      release = null
      if (holder) { holder = false; audio?.silence() }
    }
  }

  const viewNow = (): AlarmSoundView => {
    if (due === null) return { kind: 'quiet' }
    if (ports.mute.muted()) return { kind: 'muted', tone: due }
    const heard = holder || ports.now() - holderSeenAt < HOLDER_TRUST_MS || (!resting && audio !== null && audio.allowed())
    return { kind: heard ? 'sounding' : 'blocked', tone: due }
  }

  const settle = (): void => {
    if (stopped) return
    settleLock()
    if (holder && ports.mute.muted()) audio!.silence()
    else if (holder) audio!.sound(due)
    const next = viewNow()
    if (next.kind !== view.kind || ('tone' in next && 'tone' in view ? next.tone !== view.tone : 'tone' in next !== 'tone' in view)) {
      view = next
      config.onView(view)
    }
  }

  channel.onmessage = event => {
    const message = event.data as HolderMessage | null
    if (stopped || typeof message !== 'object' || message === null || message.kind !== 'holding') return
    holderSeenAt = ports.now()
    settle()
  }
  const stopBeating = ports.every(() => {
    if (holder) channel.postMessage({ kind: 'holding' } satisfies HolderMessage)
    settle()
  }, ALARM_HOLDER_EVERY_MS)
  const stopWatching = ports.mute.watch(settle)

  return {
    update: next => {
      if (stopped) return
      due = next.tone
      // The page's sound is made once something may sound: a browser that already lets the page sound starts it now.
      if (due !== null || next.ringBack) audioOf()
      settle()
      if (next.ringBack && due === null && holder && !ports.mute.muted() && ports.now() - lastRingBack >= RING_BACK_EVERY_MS) {
        lastRingBack = ports.now()
        audio!.ringBack()
      }
    },
    rest: next => { resting = next; settle() },
    press: () => {
      if (stopped) return
      if (view.kind === 'sounding') { ports.mute.set(true); settle(); return }
      if (view.kind === 'muted') ports.mute.set(false)
      void audioOf().unlock().then(settle)
      settle()
    },
    // A browser that lets a page sound only from a press (Safari) gets its first one, whatever is due then.
    gesture: () => {
      if (stopped || audio?.allowed() === true) return
      void audioOf().unlock().then(settle)
    },
    stop: () => {
      if (stopped) return
      stopped = true
      stopBeating()
      stopWatching()
      asking?.abort()
      release?.()
      audio?.silence()
      audio?.close()
      channel.onmessage = null
      channel.close()
    },
  }
}
