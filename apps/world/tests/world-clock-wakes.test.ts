import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'svelte/compiler'
import type { IsoTimestamp, SimulationClockState } from '../src/core/model/index.ts'
import type { RunExecutionState } from '../src/ui/types.ts'
import { executionClockReading, nextWorldClockChangeAt, wakeWorldClockAtChange, worldClockView, type WorldClockInput } from '../src/ui/world-clock.ts'
import { createTestTimers } from './sample-timers.ts'

// The status line (WorldStatusLine.svelte) once read the wall clock every
// 250 ms, so the time it showed lagged the Run's by up to a quarter second. It
// now wakes once, at the instant the time it shows changes. These tests hold it
// to the Run's own time at every millisecond its screen is in sight, and count
// the wakes.

interface LineProps {
  clock: SimulationClockState | undefined
  execution: WorldClockInput['execution']
  paused: boolean
}

type Line = { readonly changed: () => void; readonly shown: () => string }
type Timers = ReturnType<typeof createTestTimers>

const text = (input: WorldClockInput, wallMs: number): string => {
  const view = worldClockView(input, wallMs)
  return view === null ? 'no clock' : `${view.time}${view.paused ? ' Paused' : ''} (${view.dateTime})`
}

/** The status line, as the component wires it: the derived text reads the wall clock; the effect asks for the next wake after each wake and each change. */
const statusLine = (clock: Timers, props: LineProps): Line => {
  const derive = (): string => text(props, clock.timers.now())
  let shown = derive()
  let cancel: (() => void) | undefined
  const effect = (): void => {
    cancel?.()
    cancel = wakeWorldClockAtChange(props.clock, props.paused, () => { shown = derive(); effect() }, clock.timers)
  }
  effect()
  return { changed: () => { shown = derive(); effect() }, shown: () => shown }
}

const iso = (ms: number): IsoTimestamp => new Date(ms).toISOString() as IsoTimestamp

/** Drives the line through one minute of events and compares its text with the Run's time at every millisecond in sight. */
const runMinute = (startMs: number, initial: LineProps, events: ReadonlyMap<number, (props: LineProps) => void>) => {
  const timers = createTestTimers(startMs)
  const props = { ...initial }
  const line = statusLine(timers, props)
  const changes: Array<readonly [number, string]> = []
  const differences: Array<readonly [number, string, string]> = []
  for (let at = startMs; at <= startMs + 60_000; at++) {
    timers.advanceTo(at)
    const event = events.get(at - startMs)
    if (event) { event(props); line.changed() }
    if (props.paused) continue
    const [truth, shown] = [text(props, at), line.shown()]
    if (truth !== shown) differences.push([at - startMs, truth, shown])
    if (changes.at(-1)?.[1] !== shown) changes.push([at - startMs, shown])
  }
  return { changes, differences, wakes: timers.fired() }
}

// A start off the second and a clock off the second, so that neither lines up with the other by chance.
const start = Date.parse('2026-12-03T10:00:00.137Z')
const simStart = Date.parse('2026-09-03T08:00:00.420Z')

describe('World status line clock', () => {
  test('at pace 1 shows the Run\'s time at every millisecond in sight, through clock events, a pause, a rewind and the screen going out of sight', () => {
    // The Run's own clock: it runs from simStart, pauses at 20.071 s, plays again at 26.333 s and is reset to its start at 52.019 s.
    let simAtWall = (wall: number): number => simStart + (wall - start)
    const published = (wall: number, latency: number, paused = false): SimulationClockState =>
      ({ currentTime: iso(simAtWall(wall - latency)), updatedAt: iso(wall - latency), paused })
    const events = new Map<number, (props: LineProps) => void>()
    for (let at = 5_013; at < 60_000; at += 5_000) events.set(at, props => { if (props.clock?.paused === false) props.clock = published(start + at, 37) })
    events.set(20_071, props => {
      const stoppedAt = simAtWall(start + 20_071)
      simAtWall = () => stoppedAt
      props.clock = published(start + 20_071, 0, true)
      props.execution = { playback: 'paused', pace: 'realtime' }
    })
    events.set(26_333, props => {
      const resumed = simAtWall(start + 26_333)
      simAtWall = wall => resumed + (wall - (start + 26_333))
      props.clock = published(start + 26_333, 12)
      props.execution = { playback: 'playing', pace: 'realtime' }
    })
    // Out of sight from 33.25 s to 41.101 s, and for an eighth of a second from 47.5 s.
    events.set(33_250, props => { props.paused = true })
    events.set(41_101, props => { props.paused = false })
    events.set(47_500, props => { props.paused = true })
    events.set(47_625, props => { props.paused = false })
    events.set(52_019, props => {
      simAtWall = wall => simStart + (wall - (start + 52_019))
      props.clock = published(start + 52_019, 5)
    })
    const result = runMinute(start, { clock: published(start, 80), execution: { playback: 'playing', pace: 'realtime' }, paused: false }, events)

    expect(result.differences).toEqual([])
    expect(result.changes.length).toBeGreaterThan(40)
    expect(result.changes.some(([, shown]) => shown.endsWith('Paused (2026-09-03 08:00:20 UTC)'))).toBe(true)
    // About one wake for each second shown in sight: none while paused or out of sight.
    expect(result.wakes).toBeLessThan(55)
  })

  test('at maximum pace shows the Run\'s time at every millisecond, and wakes not once: the time moves with each execution read', () => {
    // An execution read every second at 0.061 s, 1.061 s, …; each finds the Run 7.3 s of Run time further on.
    const events = new Map<number, (props: LineProps) => void>()
    let lastReadSimulated = simStart
    for (let index = 0, at = 61; at < 45_000; index++, at += 1_000) {
      const execution: RunExecutionState = {
        playback: 'playing', pace: 'maximum', currentSimulationTime: iso(simStart + 7_300 * (index + 1)), updatedAt: iso(start + at),
        maximumPace: { available: true }, acceleration: null,
      }
      lastReadSimulated = simStart + 7_300 * (index + 1)
      events.set(at, props => { props.execution = execution; props.clock = executionClockReading(execution) })
    }
    // Out of sight for 6 s; at 45.5 s the Run stops at maximum pace and publishes the clock it stopped at, then plays in real time.
    events.set(12_000, props => { props.paused = true })
    events.set(18_000, props => { props.paused = false })
    const stopped: SimulationClockState = { currentTime: iso(lastReadSimulated), updatedAt: iso(start + 45_500), paused: false }
    events.set(45_500, props => { props.clock = stopped; props.execution = { playback: 'playing', pace: 'realtime' } })
    const result = runMinute(start, { clock: undefined, execution: null, paused: false }, events)

    expect(result.differences).toEqual([])
    // A new second at each read in sight, then a second a second once the Run plays in real time.
    // 'no clock', the 39 reads in sight, and the latest read shown when back in sight.
    expect(result.changes.filter(([at]) => at < 45_000).length).toBe(41)
    expect(result.changes.filter(([at]) => at > 45_500).length).toBe(15)
    expect(result.wakes).toBe(15)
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
    expect(Object.fromEntries(Object.entries(cases).map(([name, result]) => [name, result.wakes]))).toEqual({
      'pace 1': 60, 'paused Run': 0, 'maximum pace': 0, 'out of sight': 0, 'no clock yet': 0,
    })
  })

  test('the next wake is the instant the shown second changes', () => {
    // Shown time 08:00:00.420 at wall 0, so the next second begins at wall 580.
    const clock: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(0), paused: false }

    expect(nextWorldClockChangeAt(clock, 0)).toBe(580)
    expect(nextWorldClockChangeAt(clock, 579)).toBe(580)
    expect(nextWorldClockChangeAt(clock, 580)).toBe(1_580)
    // A reading from the future (the server's clock ahead of the browser's) stands until its own instant.
    expect(nextWorldClockChangeAt({ ...clock, updatedAt: iso(5_000) }, 0)).toBe(5_580)
    expect(nextWorldClockChangeAt({ ...clock, paused: true }, 0)).toBeUndefined()
    expect(nextWorldClockChangeAt(undefined, 0)).toBeUndefined()
    expect(() => nextWorldClockChangeAt({ ...clock, currentTime: 'not a time' as IsoTimestamp }, 0)).toThrow('no valid time')
  })

  test('a wake a little early asks again for the same instant, and the line then shows the new second', () => {
    const timers = createTestTimers(0)
    const clock: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(0), paused: false }
    const asked: number[] = []
    // The first timer fires 3 ms early; the rest on time.
    let earlyMs = 3
    const early = { now: timers.timers.now, after: (delayMs: number, run: () => void) => {
      asked.push(timers.timers.now() + delayMs)
      const cancel = timers.timers.after(delayMs - earlyMs, run)
      earlyMs = 0
      return cancel
    } }
    const shown: string[] = []
    const wake = (): void => { shown.push(text({ clock, execution: null }, timers.timers.now())); void wakeWorldClockAtChange(clock, false, wake, early) }
    void wakeWorldClockAtChange(clock, false, wake, early)
    timers.advanceTo(600)
    expect(asked).toEqual([580, 580, 1_580])
    expect(shown.map(line => line.slice(0, 8))).toEqual(['08:00:00', '08:00:01'])
  })

  test('the status line reads the wall clock when it wakes and keeps no interval', () => {
    const line = readFileSync(join(import.meta.dir, '..', 'src', 'ui', 'WorldStatusLine.svelte'), 'utf8')

    expect(line).toMatch(/const clockView = \$derived\.by\(\(\) => \{\s*void wakes\s*void paused\s*return worldClockView\(\{ clock, execution \}, Date\.now\(\)\)\s*\}\)/)
    expect(line).toContain('return wakeWorldClockAtChange(clock, paused, () => { wakes += 1 })')
    expect(line).not.toContain('setInterval')
    expect(compile(line, { filename: 'WorldStatusLine.svelte', generate: 'client', runes: true }).warnings.map(warning => warning.code)).toEqual([])
  })
})
