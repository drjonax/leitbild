import type { AlarmTone } from '../../features/displays/alerts/audible.ts'

// The annunciator's tones, as data: one pattern per priority and a ring-back, coded by more than one dimension at
// once (pitch, pulse rate, burst rhythm and brightness), never by loudness, as the guidance asks (NUREG-0700 Rev. 4
// 4.2.6.3-13 to -21; NUREG/CR-6105; Patterson, CAA Paper 82017):
//
// - pitches 740, 587 and 440 Hz: inside 500-3000 Hz or just below, at least 20 % apart, never an octave apart;
// - pulse rates 4, 2 and 1 a second, a factor of two apart, inside 1-8 a second;
// - pulses of 150-250 ms with 20-30 ms rounded onsets (no startle), in bursts with room for speech between them;
// - brightness and urgency rising together: the alarm's square wave beside a sawtooth tuned 0.6 % sharp (a slight
//   roughness, Patterson's inharmonicity), the caution's sawtooth softened by a triangle; every priority's tone keeps
//   at least four harmonics between 1 and 4 kHz, so it is heard through a room's noise;
// - a ring-back of its own: one soft tone of finite length (4.2.3-5, 4.2.6.3-4), unlike any alarm's pulse train.
//
// There is no reactor-trip or first-out tone: a first-out is marked on the displays, and it sounds at its own
// priority, the alarm's (ISA-18.1 first-out sequences; NUREG-0700 4.2.1). Every pattern is scaled to one peak, and so
// one pulse of each priority's tone has the same A-weighted level within 0.3 dB (measured on the rendered tones, 2 Dec
// 2026: alarm -12.8, warning -12.7, caution -13.0 dB below full scale, the ring-back -14.3): loudness codes nothing.

export interface ToneVoice {
  readonly type: 'square' | 'sawtooth' | 'triangle' | 'sine'
  /** Its frequency over the pattern's fundamental. */
  readonly ratio: number
  readonly level: number
}

export interface TonePattern {
  readonly fundamentalHz: number
  readonly voices: ReadonlyArray<ToneVoice>
  /** A gentle low-pass (Q 0.707) that sets the tone's brightness. */
  readonly lowpassHz: number
  /** One pulse's envelope, in seconds: a linear rise, a hold and a fall to silence. */
  readonly pulse: { readonly attackS: number; readonly holdS: number; readonly releaseS: number }
  readonly pulses: number
  /** From one pulse's start to the next one's within a burst. */
  readonly pulseEveryS: number
  /** From one burst's start to the next one's; a ring-back's is its length, and it sounds once. */
  readonly cycleS: number
}

export type AlarmPatternId = AlarmTone | 'ringback'

export const alarmTonePatterns: Readonly<Record<AlarmPatternId, TonePattern>> = {
  // Alarm: eight pulses at four a second, then a second of quiet; a three-second cycle.
  alarm: {
    fundamentalHz: 740,
    voices: [{ type: 'square', ratio: 1, level: 1 }, { type: 'sawtooth', ratio: 1.006, level: 0.5 }],
    lowpassHz: 4_000,
    pulse: { attackS: 0.02, holdS: 0.1, releaseS: 0.03 },
    pulses: 8,
    pulseEveryS: 0.25,
    cycleS: 3,
  },
  // Warning: four pulses at two a second, then quiet; a four-second cycle.
  warning: {
    fundamentalHz: 587,
    voices: [{ type: 'sawtooth', ratio: 1, level: 1 }, { type: 'square', ratio: 1, level: 0.5 }],
    lowpassHz: 3_500,
    pulse: { attackS: 0.025, holdS: 0.12, releaseS: 0.03 },
    pulses: 4,
    pulseEveryS: 0.5,
    cycleS: 4,
  },
  // Caution: two pulses a second apart, then quiet; an eight-second cycle, a reminder rather than a call.
  caution: {
    fundamentalHz: 440,
    voices: [{ type: 'sawtooth', ratio: 1, level: 1 }, { type: 'triangle', ratio: 1, level: 0.6 }],
    lowpassHz: 3_000,
    pulse: { attackS: 0.03, holdS: 0.19, releaseS: 0.03 },
    pulses: 2,
    pulseEveryS: 1,
    cycleS: 8,
  },
  // Ring-back: one soft tone with a slow fall, sounded once.
  ringback: {
    fundamentalHz: 392,
    voices: [{ type: 'triangle', ratio: 1, level: 1 }, { type: 'sawtooth', ratio: 1, level: 0.5 }],
    lowpassHz: 2_400,
    pulse: { attackS: 0.04, holdS: 0.36, releaseS: 0.25 },
    pulses: 1,
    pulseEveryS: 0.65,
    cycleS: 0.65,
  },
}

/** The first burst after a tone starts sounds this much lower, then the tone holds its level: it builds, never startles (Patterson). */
export const ALARM_ONSET_DB = -6

/** The peak every pattern is scaled to: about -6 dBFS, room below full scale for the mix. */
export const ALARM_PEAK = 0.5

/** The minimal audio graph a pattern is drawn on: an OfflineAudioContext, or a test's own. */
export interface ToneGraph {
  readonly createOscillator: () => { type: OscillatorType; readonly frequency: { value: number }; connect(node: unknown): unknown; start(at: number): void; stop(at: number): void }
  readonly createBiquadFilter: () => { type: BiquadFilterType; readonly frequency: { value: number }; readonly Q: { value: number }; connect(node: unknown): unknown }
  readonly createGain: () => { readonly gain: { value: number; setValueAtTime(value: number, at: number): unknown; linearRampToValueAtTime(value: number, at: number): unknown }; connect(node: unknown): unknown }
  readonly destination: unknown
}

/** Each pulse's start, from the cycle's start, in seconds. */
export const pulseStarts = (pattern: TonePattern): ReadonlyArray<number> =>
  Array.from({ length: pattern.pulses }, (_, index) => index * pattern.pulseEveryS)

/**
 * Draws one cycle of a pattern from time 0 on a graph: its voices through the low-pass into one envelope, every pulse
 * rising from silence and falling back to it, so a looped cycle has no click at its seam.
 */
export const drawToneCycle = (graph: ToneGraph, pattern: TonePattern): void => {
  const envelope = graph.createGain()
  envelope.gain.value = 0
  const lowpass = graph.createBiquadFilter()
  lowpass.type = 'lowpass'
  lowpass.frequency.value = pattern.lowpassHz
  lowpass.Q.value = Math.SQRT1_2
  lowpass.connect(envelope)
  envelope.connect(graph.destination)
  const total = pattern.voices.reduce((sum, voice) => sum + voice.level, 0)
  for (const voice of pattern.voices) {
    const oscillator = graph.createOscillator()
    oscillator.type = voice.type
    oscillator.frequency.value = pattern.fundamentalHz * voice.ratio
    const level = graph.createGain()
    level.gain.value = voice.level / total
    oscillator.connect(level)
    level.connect(lowpass)
    oscillator.start(0)
    oscillator.stop(pattern.cycleS)
  }
  const { attackS, holdS, releaseS } = pattern.pulse
  for (const start of pulseStarts(pattern)) {
    envelope.gain.setValueAtTime(0, start)
    envelope.gain.linearRampToValueAtTime(1, start + attackS)
    envelope.gain.setValueAtTime(1, start + attackS + holdS)
    envelope.gain.linearRampToValueAtTime(0, start + attackS + holdS + releaseS)
  }
}

/** Scales rendered samples in place so their peak is ALARM_PEAK. */
export const scaleToPeak = (samples: Float32Array): void => {
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
  if (peak === 0) throw new Error('An alarm tone rendered silent')
  const gain = ALARM_PEAK / peak
  for (let index = 0; index < samples.length; index += 1) samples[index]! *= gain
}
