import type { AlarmTone } from '../../features/displays/alerts/audible.ts'
import type { AlarmAudio } from './alarm-sound.ts'
import { ALARM_ONSET_DB, alarmTonePatterns, drawToneCycle, scaleToPeak, type AlarmPatternId, type ToneGraph } from './tones.ts'

// A page's alarm sound through the Web Audio API: one AudioContext for the page's life, each pattern drawn once into
// a buffer of one cycle (tones.ts) and looped, so its timing is the audio clock's and a page out of sight keeps it.
//
// Browsers let a page sound only after a person has used it: Chrome once the page (or, where its framing page lets it,
// that page) has been pressed, Firefox once the top page has, Safari only from inside a press. So the page asks at once
// (Chrome and Firefox answer when they may), asks again inside every press until it may (alarm-sound.ts gesture), and
// says whenever the browser changes its answer.

/** How long an unlock waits for the browser's answer: Chrome leaves a refused resume() pending instead of refusing it. */
const UNLOCK_ANSWER_MS = 250
/** A tone's fade at its end, a mute or a change of tone: no click. */
const FADE_S = 0.015
/** A sound starts this far ahead of the audio clock, so its first pulse is drawn whole. */
const START_AHEAD_S = 0.02

/** One cycle of a pattern as samples, at the page's rate. */
const renderPattern = async (id: AlarmPatternId, sampleRate: number): Promise<AudioBuffer> => {
  const pattern = alarmTonePatterns[id]
  const offline = new OfflineAudioContext(1, Math.ceil(pattern.cycleS * sampleRate), sampleRate)
  drawToneCycle(offline as unknown as ToneGraph, pattern)
  const buffer = await offline.startRendering()
  scaleToPeak(buffer.getChannelData(0))
  return buffer
}

interface Playing {
  readonly source: AudioBufferSourceNode
  readonly gain: GainNode
}

export const createWebAudio = (changed: () => void): AlarmAudio => {
  const context = new AudioContext({ latencyHint: 'interactive' })
  context.addEventListener('statechange', changed)
  // Answered where the page may sound already; Chrome holds it until it may.
  void context.resume()
  const buffers = new Map<AlarmPatternId, Promise<AudioBuffer>>()
  const bufferOf = (id: AlarmPatternId): Promise<AudioBuffer> => buffers.get(id) ?? (() => {
    const rendered = renderPattern(id, context.sampleRate)
    buffers.set(id, rendered)
    return rendered
  })()
  let wanted: AlarmTone | null = null
  let tone: Playing | null = null
  let ringing: Playing | null = null
  let closed = false

  const fadeOut = (playing: Playing | null): void => {
    if (playing === null) return
    const at = context.currentTime
    playing.gain.gain.cancelScheduledValues(at)
    playing.gain.gain.setValueAtTime(playing.gain.gain.value, at)
    playing.gain.gain.linearRampToValueAtTime(0, at + FADE_S)
    playing.source.stop(at + 2 * FADE_S)
  }

  const start = (buffer: AudioBuffer, loop: boolean): Playing => {
    const source = new AudioBufferSourceNode(context, { buffer, loop })
    const gain = new GainNode(context, { gain: 0 })
    source.connect(gain).connect(context.destination)
    const at = context.currentTime + START_AHEAD_S
    if (loop) {
      gain.gain.setValueAtTime(10 ** (ALARM_ONSET_DB / 20), at)
      gain.gain.setValueAtTime(1, at + buffer.duration)
    } else gain.gain.setValueAtTime(1, at)
    source.start(at)
    return { source, gain }
  }

  return {
    allowed: () => !closed && context.state === 'running',
    unlock: async () => {
      if (closed || context.state === 'running') return
      // Inside the press, before anything waits: Safari lets a page start its sound only from there.
      const resumed = context.resume()
      await Promise.race([resumed, new Promise<void>(resolve => { setTimeout(resolve, UNLOCK_ANSWER_MS) })])
    },
    sound: next => {
      if (closed || next === wanted) return
      wanted = next
      fadeOut(tone)
      tone = null
      if (next === null) return
      void bufferOf(next).then(buffer => {
        if (closed || wanted !== next || tone !== null) return
        tone = start(buffer, true)
      })
    },
    ringBack: () => {
      if (closed) return
      void bufferOf('ringback').then(buffer => {
        if (closed) return
        fadeOut(ringing)
        ringing = start(buffer, false)
      })
    },
    silence: () => {
      wanted = null
      fadeOut(tone)
      fadeOut(ringing)
      tone = null
      ringing = null
    },
    close: () => {
      if (closed) return
      closed = true
      context.removeEventListener('statechange', changed)
      void context.close()
    },
  }
}
