import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'svelte/compiler'
import type { IsoTimestamp, SimulationClockState } from '../src/core/model/index.ts'
import { procedureCriterionReadingSchema, type ProcedureCriterionReading } from '../src/core/model/procedure-criteria.ts'
import { procedureInlineValue, procedureLineCheckEvidence, type ProcedureLineCheck } from '../src/ui/procedures/procedure-view.ts'
import { simulationTimeAt } from '../src/ui/simulation-clock.ts'
import { CHECK_SAMPLE_MS } from '../src/ui/procedures/check-samples.ts'
import { createTestTimers } from './sample-timers.ts'

// The procedure window (ProcedureSystemModal.svelte) once ran a 250 ms
// interval for its whole life. Each sample calls the visible check's refresh,
// which exists only while a check is on screen, and does nothing while the
// window is out of sight. The samples now run only then, every 250 ms from when
// the check showed. These tests hold the two to the same check text, each
// change within a sample of the other, and count the wakes.

interface WindowProps {
  /** The check request: a new object whenever the check on screen changes; null while none is. */
  request: object | null
  paused: boolean
  clock: SimulationClockState | undefined
  /** What the check's last read returned. */
  sample: { readonly reading: ProcedureCriterionReading; readonly indicationAt: string } | undefined
}

type Timers = ReturnType<typeof createTestTimers>
type Window = { readonly changed: (props: WindowProps, before: WindowProps) => void; readonly shown: () => string; readonly refreshes: ReadonlyArray<number> }

const line: ProcedureLineCheck = { text: 'Breaker open.', comparisons: [{ tagId: 'A', operator: '==', value: false, unit: 'boolean', maxAgeSeconds: 10 }] }

/**
 * The window's check as the component holds it: the visible check's refresh
 * sets `checkClockTick` to now, and the check line and the judgement line's
 * reading are shown at the clock's time at that tick.
 */
const checkWindow = (clock: Timers, props: WindowProps, startSamples: (refresh: () => void) => (props: WindowProps) => void): Window => {
  let checkClockTick = 0
  const refreshes: number[] = []
  const derive = (): string => {
    const at = simulationTimeAt(props.clock, checkClockTick)
    if (!props.sample || at === undefined) return 'no check'
    const evidence = procedureLineCheckEvidence(line, [props.sample.reading], at)
    const inline = procedureInlineValue('A', [], [{ tagId: 'A', binding: 'resolved', sampledAt: props.sample.indicationAt, value: 7.67, unit: 'MPa' } as Parameters<typeof procedureInlineValue>[2][number]], Date.parse(at))
    return `${evidence.status} · ${inline.value}${inline.note ? ` (${inline.note})` : ''}`
  }
  let shown = derive()
  const refresh = (): void => {
    if (!props.request) throw new Error('no check is on screen to refresh')
    checkClockTick = clock.timers.now()
    refreshes.push(checkClockTick)
    shown = derive()
  }
  const samples = startSamples(refresh)
  samples(props)
  return {
    changed: (next, before) => {
      // The check read's effect refreshes at once when the check on screen changes.
      if (next.request !== before.request && next.request) refresh()
      samples(next)
      shown = derive()
    },
    shown: () => shown,
    refreshes,
  }
}

/** Before: a 250 ms interval from mount; each sample refreshes the check on screen while the window is in sight. */
const intervalSamples = (clock: Timers) => (refresh: () => void) => {
  let current: WindowProps | undefined
  clock.every(250, () => { if (current && !current.paused && current.request) refresh() })
  return (props: WindowProps) => { current = props }
}

/** Now: the component's effect, an interval only while a check is on screen and the window in sight. */
const whileShownSamples = (clock: Timers) => (refresh: () => void) => {
  let stop: (() => void) | undefined
  return (props: WindowProps) => {
    stop?.()
    stop = !props.request || props.paused ? undefined : clock.every(250, refresh)
  }
}

const iso = (ms: number): IsoTimestamp => new Date(ms).toISOString() as IsoTimestamp
const reading = (sampledAt: number): ProcedureCriterionReading =>
  procedureCriterionReadingSchema.parse({ tagId: 'A', status: 'supported', sampledAt: iso(sampledAt), source: 'basis.md' })

const start = Date.parse('2026-12-03T10:00:00.137Z')
const simStart = Date.parse('2026-09-03T08:00:00.420Z')

/** Drives the window before and now through one minute of events and compares what they show at every millisecond. */
const runMinute = (initial: WindowProps, events: ReadonlyMap<number, (props: WindowProps) => void>) => {
  const [before, after] = [createTestTimers(start), createTestTimers(start)]
  const props = [{ ...initial }, { ...initial }] as const
  const windows = [checkWindow(before, props[0], intervalSamples(before)), checkWindow(after, props[1], whileShownSamples(after))] as const
  const changes: [Array<readonly [number, string]>, Array<readonly [number, string]>] = [[], []]
  for (let at = start; at <= start + 60_000; at++) {
    before.advanceTo(at)
    after.advanceTo(at)
    const event = events.get(at - start)
    if (event) for (const index of [0, 1] as const) {
      const was = { ...props[index] }
      event(props[index])
      windows[index].changed(props[index], was)
    }
    for (const index of [0, 1] as const) {
      const shown = windows[index].shown()
      if (changes[index].at(-1)?.[1] !== shown) changes[index].push([at - start, shown])
    }
  }
  return {
    changes: changes[0], changesNow: changes[1],
    refreshes: windows.map(window => window.refreshes.map(at => at - start)),
    wakesBefore: before.fired(), wakesAfter: after.fired(),
  }
}

/** The window now shows the same texts as before, each change less than a sample (250 ms) from the same change before. */
const withinASample = (result: ReturnType<typeof runMinute>): void => {
  expect(result.changesNow.map(([, shown]) => shown)).toEqual(result.changes.map(([, shown]) => shown))
  for (const [index, [at]] of result.changesNow.entries()) expect(Math.abs(at - result.changes[index]![0])).toBeLessThan(250)
}

describe('procedure window check samples', () => {
  test('at pace 1 show the same check text as before, each change within a sample, while it counts down and expires', () => {
    const playing: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(start), paused: false }
    const sim = (wallOffset: number): number => simStart + wallOffset
    const events = new Map<number, (props: WindowProps) => void>([
      // A check scrolls into view at 8.137 s, read at 8 s: it holds for 10 s of Run time; its reading is stale after 2 s.
      [8_137, props => { props.request = { step: 1 }; props.sample = { reading: reading(sim(8_000)), indicationAt: iso(sim(8_000)) } }],
      // Out of sight from 15 s to 19.25 s, across the instant the check expires (18 s): it expires at the first sample back in sight.
      [15_000, props => { props.paused = true }],
      [19_250, props => { props.paused = false }],
      // The next step's check at 24.444 s, read at 24.3 s; it expires in sight at 34.3 s.
      [24_444, props => { props.request = { step: 2 }; props.sample = { reading: reading(sim(24_300)), indicationAt: iso(sim(24_300)) } }],
      // It scrolls out at 36.001 s and back in at 40.013 s; a clock event re-anchors the clock at 45.5 s.
      [36_001, props => { props.request = null }],
      [40_013, props => { props.request = { step: 2 } }],
      [45_500, props => { props.clock = { currentTime: iso(sim(45_480)), updatedAt: iso(start + 45_480), paused: false } }],
      [50_777, props => { props.sample = { reading: reading(sim(50_700)), indicationAt: iso(sim(50_700)) } }],
    ])
    const result = runMinute({ request: null, paused: false, clock: playing, sample: undefined }, events)

    withinASample(result)
    expect(result.changes).toEqual([
      [0, 'no check'],
      [8_137, 'supported · 7.67 MPa'],
      [10_250, 'supported · 7.67 MPa (stale)'],
      [19_500, 'unknown · 7.67 MPa (stale)'],
      [24_444, 'supported · 7.67 MPa'],
      [26_500, 'supported · 7.67 MPa (stale)'],
      [34_500, 'unknown · 7.67 MPa (stale)'],
      [50_777, 'supported · 7.67 MPa'],
      [52_750, 'supported · 7.67 MPa (stale)'],
    ])
    expect(result.wakesBefore).toBe(240)
    // Every refresh but the three the check read makes when a check comes on screen is a sample's wake.
    expect(result.wakesAfter).toBe(result.refreshes[1]!.length - 3)
    expect(result.wakesAfter).toBeLessThan(result.wakesBefore)
  })

  test('at maximum pace show the same check text as before, each change within a sample, while it expires', () => {
    // The clock is a paused reading that moves 7.3 s of Run time with each execution read, every second at 0.061 s, 1.061 s, ….
    const events = new Map<number, (props: WindowProps) => void>()
    for (let index = 0, at = 61; at < 60_000; index++, at += 1_000) {
      const clock: SimulationClockState = { currentTime: iso(simStart + 7_300 * (index + 1)), updatedAt: iso(start + at), paused: true }
      events.set(at, props => { props.clock = clock })
    }
    // A check on screen from 2 s, read at the Run time of the clock then: it holds 10 s of Run time, one more reading.
    events.set(2_000, props => { props.request = { step: 1 }; props.sample = { reading: reading(simStart + 7_300 * 2), indicationAt: iso(simStart + 7_300 * 2) } })
    events.set(30_000, props => { props.paused = true })
    events.set(33_000, props => { props.paused = false })
    events.set(50_000, props => { props.request = null })
    const result = runMinute({ request: null, paused: false, clock: undefined, sample: undefined }, events)

    withinASample(result)
    expect(result.changes).toEqual([
      [0, 'no check'],
      [2_000, 'supported · 7.67 MPa'],
      // The next reading, 7.3 s on: the judgement line's reading is stale; the one after, 14.6 s on: the check has expired.
      [2_061, 'supported · 7.67 MPa (stale)'],
      [3_061, 'unknown · 7.67 MPa (stale)'],
    ])
    expect(result.wakesAfter).toBeLessThan(result.wakesBefore)
  })

  test('a still procedures page wakes not once while no check is on screen or the window is out of sight, and as often as before while one is', () => {
    const playing: SimulationClockState = { currentTime: iso(simStart), updatedAt: iso(start), paused: false }
    const sample = { reading: reading(simStart), indicationAt: iso(simStart) }
    const still = (props: WindowProps) => {
      const result = runMinute(props, new Map())
      withinASample(result)
      return [result.wakesBefore, result.wakesAfter]
    }
    // A check on screen from the start: the check read's own first refresh, the same in both, is left out.
    expect({
      'no check on screen': still({ request: null, paused: false, clock: playing, sample: undefined }),
      'a check on screen': still({ request: { step: 1 }, paused: false, clock: playing, sample }),
      'a check on screen, out of sight': still({ request: { step: 1 }, paused: true, clock: playing, sample }),
    }).toEqual({
      'no check on screen': [240, 0],
      'a check on screen': [240, 240],
      'a check on screen, out of sight': [240, 0],
    })
  })

  test('the window samples its check only in the effect that follows the check on screen and the window\'s sight', () => {
    const modal = readFileSync(join(import.meta.dir, '..', 'src', 'ui', 'procedures', 'ProcedureSystemModal.svelte'), 'utf8')

    expect(modal).toMatch(/\$effect\(\(\) => \{\s*if \(!checkRequest \|\| paused\) return\s*return sampleCheck\(\(\) => \{ void refreshVisibleCheck\?\.\(\) \}\)\s*\}\)/)
    expect(CHECK_SAMPLE_MS).toBe(250)
    expect(modal.match(/refreshVisibleCheck\?\.\(\)/g)).toHaveLength(1)
    // The check read's own periods stand: at most every 750 ms while a check is on screen, the safety functions every 2 s.
    expect(modal).toContain('if (window.document.hidden || !currentClock || inFlight || now - lastRead < 750) return')
    expect(modal).toMatch(/const interval = window\.setInterval\(\(\) => \{\s*if \(paused\) return\s*csfPresentationTime = Date\.now\(\)\s*void refreshCsfStatus\(\)\s*\}, 2_000\)/)
    expect(compile(modal, { filename: 'ProcedureSystemModal.svelte', generate: 'client', runes: true }).warnings.map(warning => warning.code)).toEqual([])
  })
})
