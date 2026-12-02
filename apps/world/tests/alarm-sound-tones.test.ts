import { describe, expect, test } from 'bun:test'
import { alarmTonePatterns, drawToneCycle, pulseStarts, type ToneGraph } from '../src/ui/alarm-sound/tones.ts'

// The annunciator's tones (ui/alarm-sound/tones.ts) against the guidance they are drawn from: NUREG-0700 Rev. 4
// 4.2.6.3-13 to -21 and Patterson's pulse and burst rules.

const priorities = [alarmTonePatterns.caution, alarmTonePatterns.warning, alarmTonePatterns.alarm]

describe('the tone set', () => {
  test('pitches at least 20 % apart and never an octave apart; pulse rates a factor of two apart, within 1-8 a second', () => {
    const tones = Object.values(alarmTonePatterns).map(pattern => pattern.fundamentalHz)
    for (const [index, low] of priorities.entries()) {
      for (const high of priorities.slice(index + 1)) {
        expect(high.fundamentalHz / low.fundamentalHz).toBeGreaterThanOrEqual(1.2)
        expect(Math.abs(Math.log2(high.fundamentalHz / low.fundamentalHz) % 1)).toBeGreaterThan(0.05)
        expect((1 / high.pulseEveryS) / (1 / low.pulseEveryS)).toBeGreaterThanOrEqual(2)
      }
    }
    for (const pattern of priorities) {
      expect(1 / pattern.pulseEveryS).toBeGreaterThanOrEqual(1)
      expect(1 / pattern.pulseEveryS).toBeLessThanOrEqual(8)
    }
    for (const hz of tones) expect(hz).toBeGreaterThanOrEqual(150)
  })

  test('urgency rises with priority: more pulses a second, a higher pitch and a brighter filter', () => {
    for (const [index, pattern] of priorities.entries()) {
      const next = priorities[index + 1]
      if (next === undefined) continue
      expect(next.fundamentalHz).toBeGreaterThan(pattern.fundamentalHz)
      expect(next.pulseEveryS).toBeLessThan(pattern.pulseEveryS)
      expect(next.lowpassHz).toBeGreaterThan(pattern.lowpassHz)
    }
  })

  test('pulses of 100-250 ms with 20-30 ms rounded onsets, inside their pulse spacing; bursts leave room for speech', () => {
    for (const pattern of priorities) {
      const { attackS, holdS, releaseS } = pattern.pulse
      expect(attackS).toBeGreaterThanOrEqual(0.02)
      expect(attackS).toBeLessThanOrEqual(0.03)
      expect(attackS + holdS + releaseS).toBeGreaterThanOrEqual(0.1)
      expect(attackS + holdS + releaseS).toBeLessThanOrEqual(0.25)
      expect(attackS + holdS + releaseS).toBeLessThan(pattern.pulseEveryS)
      const burstEnds = (pattern.pulses - 1) * pattern.pulseEveryS + attackS + holdS + releaseS
      expect(pattern.cycleS - burstEnds).toBeGreaterThanOrEqual(1)
    }
  })

  test('the ring-back is one finite tone, unlike any alarm\'s pulse train', () => {
    const ringBack = alarmTonePatterns.ringback
    expect(ringBack.pulses).toBe(1)
    expect(ringBack.cycleS).toBeLessThanOrEqual(1)
    for (const pattern of priorities) expect(pattern.pulses).toBeGreaterThan(1)
  })
})

describe('one drawn cycle', () => {
  /** A graph that records what is drawn on it. */
  const recorder = () => {
    const ramps: Array<{ readonly kind: 'set' | 'ramp'; readonly value: number; readonly at: number }> = []
    const oscillators: Array<{ type: OscillatorType; frequency: number; stop: number }> = []
    const param = (record: boolean) => ({ value: 0, setValueAtTime: (value: number, at: number) => { if (record) ramps.push({ kind: 'set', value, at }) }, linearRampToValueAtTime: (value: number, at: number) => { if (record) ramps.push({ kind: 'ramp', value, at }) } })
    let gains = 0
    const graph: ToneGraph = {
      createOscillator: () => {
        const entry = { type: 'sine' as OscillatorType, frequency: 0, stop: 0 }
        oscillators.push(entry)
        return { get type() { return entry.type }, set type(value) { entry.type = value }, frequency: { set value(value: number) { entry.frequency = value }, get value() { return entry.frequency } }, connect: () => undefined, start: () => {}, stop: (at: number) => { entry.stop = at } }
      },
      createBiquadFilter: () => ({ type: 'lowpass', frequency: { value: 0 }, Q: { value: 0 }, connect: () => undefined }),
      // The first gain made is the envelope; the others set each voice's share.
      createGain: () => ({ gain: param(gains++ === 0), connect: () => undefined }),
      destination: {},
    }
    return { graph, ramps, oscillators }
  }

  test('every pulse rises from silence and falls back to it inside the cycle, so a looped cycle has no click at its seam', () => {
    for (const pattern of Object.values(alarmTonePatterns)) {
      const { graph, ramps, oscillators } = recorder()
      drawToneCycle(graph, pattern)
      expect(oscillators.map(each => each.frequency)).toEqual(pattern.voices.map(voice => pattern.fundamentalHz * voice.ratio))
      expect(oscillators.every(each => each.stop === pattern.cycleS)).toBe(true)
      const starts = pulseStarts(pattern)
      expect(ramps).toHaveLength(4 * starts.length)
      for (const [index, start] of starts.entries()) {
        const [rise, peak, hold, fall] = ramps.slice(4 * index, 4 * index + 4)
        expect(rise).toEqual({ kind: 'set', value: 0, at: start })
        expect(peak).toMatchObject({ kind: 'ramp', value: 1 })
        expect(hold).toMatchObject({ kind: 'set', value: 1 })
        expect(fall).toMatchObject({ kind: 'ramp', value: 0 })
        expect(fall!.at).toBeLessThanOrEqual(pattern.cycleS)
      }
    }
  })
})
