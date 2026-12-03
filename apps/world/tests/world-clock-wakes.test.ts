import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'svelte/compiler'
import type { IsoTimestamp, SimulationClockState } from '../src/core/model/index.ts'
import { createSampleGrid } from '../src/ui/sample-grid.ts'
import type { RunExecutionState } from '../src/ui/types.ts'
import { createWorldClockSampler, executionClockReading, wakeWorldClockAtChange, WORLD_CLOCK_SAMPLE_MS, worldClockView, type WorldClockInput } from '../src/ui/world-clock.ts'
import { createTestTimers } from './sample-timers.ts'

// The status line (WorldStatusLine.svelte) once read the wall clock every
// 250 ms. It now reads it on the same grid but wakes only at the sample at
// which the time it shows changes. These tests hold the two to the same text
// at every millisecond, and count the wakes.

interface LineProps {
  clock: SimulationClockState | undefined
  execution: WorldClockInput['execution']
  paused: boolean
}

type Change = 'clock' | 'paused'
type Line = { readonly changed: (change: Change) => void; readonly shown: () => string }
type Timers = ReturnType<typeof createTestTimers>

const text = (input: WorldClockInput, wallMs: number): string => {
  const view = worldClockView(input, wallMs)
  return view === null ? 'no clock' : `${view.time}${view.paused ? ' Paused' : ''} (${view.dateTime})`
}

/** The status line before: a 250 ms interval from mount sets the wall time it reads while its screen is in sight. */
const intervalLine = (clock: Timers, props: LineProps): Line => {
  let wallNow = clock.timers.now()
  let shown = text(props, wallNow)
  clock.every(250, () => {
    if (props.paused) return
    wallNow = clock.timers.now()
    shown = text(props, wallNow)
  })
  return { changed: change => { if (change === 'clock') shown = text(props, wallNow) }, shown: () => shown }
}

/** The status line now, as the component wires it: the derived text reads the sampler; the effect asks for the next wake after each wake and each change. */
const sampledLine = (clock: Timers, props: LineProps): Line => {
  const sampler = createWorldClockSampler(createSampleGrid(clock.timers.now(), WORLD_CLOCK_SAMPLE_MS))
  const derive = (): string => text(props, sampler.readingAt(clock.timers.now()))
  let shown = derive()
  let cancel: (() => void) | undefined
  const effect = (): void => {
    cancel?.()
    cancel = wakeWorldClockAtChange(sampler, props.clock, props.paused, () => { shown = derive(); effect() }, clock.timers)
  }
  effect()
  return { changed: change => { if (change === 'clock') shown = derive(); effect() }, shown: () => shown }
}

const iso = (ms: number): IsoTimestamp => new Date(ms).toISOString() as IsoTimestamp

/** Drives both lines through one minute of events and compares their text at every millisecond. */
const runMinute = (startMs: number, initial: LineProps, events: ReadonlyMap<number, (props: LineProps) => Change>) => {
  const [before, after] = [createTestTimers(startMs), createTestTimers(startMs)]
  const [beforeProps, afterProps] = [{ ...initial }, { ...initial }]
  const lines = [intervalLine(before, beforeProps), sampledLine(after, afterProps)] as const
  const changes: Array<readonly [number, string]> = []
  const differences: Array<readonly [number, string, string]> = []
  for (let at = startMs; at <= startMs + 60_000; at++) {
    before.advanceTo(at)
    after.advanceTo(at)
    const event = events.get(at - startMs)
    if (event) {
      lines[0].changed(event(beforeProps))
      lines[1].changed(event(afterProps))
    }
    const [was, now] = [lines[0].shown(), lines[1].shown()]
    if (was !== now) differences.push([at - startMs, was, now])
    if (changes.at(-1)?.[1] !== was) changes.push([at - startMs, was])
  }
  return { changes, differences, wakesBefore: before.fired(), wakesAfter: after.fired() }
}

// A start off the second and a clock off the grid, so that neither lines up with the other by chance.
const start = Date.parse('2026-12-03T10:00:00.137Z')
const simStart = Date.parse('2026-09-03T08:00:00.420Z')

describe('World status line clock', () => {
  test('at pace 1 shows the same time at every millisecond as the 250 ms tick, through clock events, a pause, a rewind and the screen going out of sight', () => {
    // The Run's own clock: it runs from simStart, pauses at 20.071 s, plays again at 26.333 s and is reset to its start at 52.019 s.
    let simAtWall = (wall: number): number => simStart + (wall - start)
    const published = (wall: number, latency: number, paused = false): SimulationClockState =>
      ({ currentTime: iso(simAtWall(wall - latency)), updatedAt: iso(wall - latency), paused })
    const events = new Map<number, (props: LineProps) => Change>()
    for (let at = 5_013; at < 60_000; at += 5_000) events.set(at, props => { if (props.clock?.paused === false) props.clock = published(start + at, 37); return 'clock' })
    events.set(20_071, props => {
      const stoppedAt = simAtWall(start + 20_071)
      simAtWall = () => stoppedAt
      props.clock = published(start + 20_071, 0, true)
      props.execution = { playback: 'paused', pace: 'realtime' }
      return 'clock'
    })
    events.set(26_333, props => {
      const resumed = simAtWall(start + 26_333)
      simAtWall = wall => resumed + (wall - (start + 26_333))
      props.clock = published(start + 26_333, 12)
      props.execution = { playback: 'playing', pace: 'realtime' }
      return 'clock'
    })
    // Out of sight from a sample instant (33.25 s) to 41.101 s, and for less than a sample from 47.5 s.
    events.set(33_250, props => { props.paused = true; return 'paused' })
    events.set(41_101, props => { props.paused = false; return 'paused' })
    events.set(47_500, props => { props.paused = true; return 'paused' })
    events.set(47_625, props => { props.paused = false; return 'paused' })
    events.set(52_019, props => {
      simAtWall = wall => simStart + (wall - (start + 52_019))
      props.clock = published(start + 52_019, 5)
      return 'clock'
    })
    // Each event runs once for each line's props; it gives both the same clock.
    const result = runMinute(start, { clock: published(start, 80), execution: { playback: 'playing', pace: 'realtime' }, paused: false }, events)

    expect(result.differences).toEqual([])
    expect(result.changes.length).toBeGreaterThan(45)
    expect(result.changes.some(([, shown]) => shown.endsWith('Paused (2026-09-03 08:00:20 UTC)'))).toBe(true)
    expect(result.wakesBefore).toBe(240)
    expect(result.wakesAfter).toBeLessThan(60)
  })

  test('at maximum pace shows the same time at every millisecond, and wakes not once: the time moves with each execution read', () => {
    // An execution read every second at an instant off the grid (0.061 s, 1.061 s, …); each finds the Run 7.3 s of Run time further on.
    const events = new Map<number, (props: LineProps) => Change>()
    let lastReadSimulated = simStart
    for (let index = 0, at = 61; at < 45_000; index++, at += 1_000) {
      const execution: RunExecutionState = {
        playback: 'playing', pace: 'maximum', currentSimulationTime: iso(simStart + 7_300 * (index + 1)), updatedAt: iso(start + at),
        maximumPace: { available: true }, acceleration: null,
      }
      lastReadSimulated = simStart + 7_300 * (index + 1)
      events.set(at, props => { props.execution = execution; props.clock = executionClockReading(execution); return 'clock' })
    }
    // Out of sight for 6 s; at 45.5 s the Run stops at maximum pace and publishes the clock it stopped at, then plays in real time.
    events.set(12_000, props => { props.paused = true; return 'paused' })
    events.set(18_000, props => { props.paused = false; return 'paused' })
    const stopped: SimulationClockState = { currentTime: iso(lastReadSimulated), updatedAt: iso(start + 45_500), paused: false }
    events.set(45_500, props => { props.clock = stopped; props.execution = { playback: 'playing', pace: 'realtime' }; return 'clock' })
    const result = runMinute(start, { clock: undefined, execution: null, paused: false }, events)

    expect(result.differences).toEqual([])
    // A new second at each read, then a second a second once the Run plays in real time.
    expect(result.changes.filter(([at]) => at < 45_000).length).toBe(46)
    expect(result.changes.filter(([at]) => at > 45_500).length).toBeGreaterThanOrEqual(14)
    expect(result.wakesBefore).toBe(240)
    expect(result.wakesAfter).toBeLessThanOrEqual(15)
  })

  test('on a still Run page wakes once a second at pace 1, and not at all while the Run is paused, steps at maximum pace or its screen is out of sight', () => {
    const still = (props: LineProps) => runMinute(start, props, new Map())
    const playing: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(start - 80), paused: false }
    const paused: SimulationClockState = { ...playing, paused: true }

    const cases = {
      'pace 1': still({ clock: playing, execution: { playback: 'playing', pace: 'realtime' }, paused: false }),
      'paused Run': still({ clock: paused, execution: { playback: 'paused', pace: 'realtime' }, paused: false }),
      'maximum pace': still({ clock: paused, execution: { playback: 'playing', pace: 'maximum' }, paused: false }),
      'out of sight': still({ clock: playing, execution: { playback: 'playing', pace: 'realtime' }, paused: true }),
      'no clock yet': still({ clock: undefined, execution: null, paused: false }),
    }

    for (const result of Object.values(cases)) expect(result.differences).toEqual([])
    expect(Object.fromEntries(Object.entries(cases).map(([name, result]) => [name, [result.wakesBefore, result.wakesAfter]]))).toEqual({
      'pace 1': [240, 60],
      'paused Run': [240, 0],
      'maximum pace': [240, 0],
      'out of sight': [240, 0],
      'no clock yet': [240, 0],
    })
  })

  test('reads the latest sample in sight, and holds it while out of sight until the next sample back in sight', () => {
    const sampler = createWorldClockSampler(createSampleGrid(1_000, 250))

    expect(sampler.readingAt(1_249)).toBe(1_000)
    expect(sampler.readingAt(1_250)).toBe(1_250)
    sampler.setPaused(true, 1_600)
    expect(sampler.readingAt(9_000)).toBe(1_500)
    sampler.setPaused(false, 9_000)
    // The sample at the instant the screen came back was taken while it was out of sight.
    expect(sampler.readingAt(9_000)).toBe(1_500)
    expect(sampler.readingAt(9_249)).toBe(1_500)
    expect(sampler.readingAt(9_250)).toBe(9_250)
  })

  test('the next wake is the first sample at which the shown second changes', () => {
    const sampler = createWorldClockSampler(createSampleGrid(0, 250))
    // Shown time 08:00:00.420 at wall 0, so the next second begins at wall 580: the sample at 750 shows it.
    const clock: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(0), paused: false }

    expect(sampler.nextChangeAfter(clock, 0)).toBe(750)
    expect(sampler.nextChangeAfter(clock, 750)).toBe(1_750)
    // A reading from the future (the server's clock ahead of the browser's) stands until its own instant.
    expect(sampler.nextChangeAfter({ ...clock, updatedAt: iso(5_000) }, 0)).toBe(5_750)
    expect(sampler.nextChangeAfter({ ...clock, paused: true }, 0)).toBeUndefined()
    expect(sampler.nextChangeAfter(undefined, 0)).toBeUndefined()
    expect(() => sampler.nextChangeAfter({ ...clock, currentTime: 'not a time' as IsoTimestamp }, 0)).toThrow('no valid time')
  })

  test('the status line reads its clock through the sampler and keeps no interval', () => {
    const line = readFileSync(join(import.meta.dir, '..', 'src', 'ui', 'WorldStatusLine.svelte'), 'utf8')

    expect(line).toContain('const sampler = createWorldClockSampler(createSampleGrid(Date.now(), WORLD_CLOCK_SAMPLE_MS))')
    expect(line).toMatch(/const clockView = \$derived\.by\(\(\) => \{\s*void wakes\s*return worldClockView\(\{ clock, execution \}, sampler\.readingAt\(Date\.now\(\)\)\)\s*\}\)/)
    expect(line).not.toContain('setInterval')
    expect(compile(line, { filename: 'WorldStatusLine.svelte', generate: 'client', runes: true }).warnings.map(warning => warning.code)).toEqual([])
  })
})
