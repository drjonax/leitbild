import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createStaleWatch, STALE_STEP_MS, staleAt } from '../src/ui/embed/vignette/stale-watch.ts'
import { sampleStale, STALE_AFTER_MS, type VignetteSnapshot } from '../src/ui/embed/vignette/vignette-client.ts'

// A vignette's footer says FROZEN when its samples stop (W8.1). It used to step
// its wall time every quarter second (setInterval 250 ms while seen) to notice;
// it now wakes once, at the step where the shown sample turns stale. On fake
// time, over a minute of samples, gaps, failures and visibility changes, the
// footer is stale at exactly the same milliseconds as with the quarter-second tick, except after a wake: seen
// again after a time unseen, it judges from the first sample after the wake, not from the one it showed before.

/** Fake time: timers run in order of their time, then of their setting. */
const fakeClock = (start: number) => {
  let now = start, next = 0
  const timers = new Map<number, { at: number; run: () => void; every?: number }>()
  return {
    now: () => now,
    timeout: (run: () => void, delayMs: number): (() => void) => { const id = next++; timers.set(id, { at: now + delayMs, run }); return () => { timers.delete(id) } },
    interval: (run: () => void, everyMs: number): (() => void) => { const id = next++; timers.set(id, { at: now + everyMs, run, every: everyMs }); return () => { timers.delete(id) } },
    /** Moves to `to`, running every timer due on the way at its own time. */
    advance: (to: number): void => {
      for (;;) {
        const timer = [...timers].map(([id, one]) => ({ id, ...one })).filter(one => one.at <= to).sort((a, b) => a.at - b.at || a.id - b.id)[0]
        if (timer === undefined) break
        now = timer.at
        if (timer.every === undefined) timers.delete(timer.id)
        else timers.set(timer.id, { at: timer.at + timer.every, run: timer.run, every: timer.every })
        timer.run()
      }
      now = to
    },
    pending: (): number => timers.size,
  }
}

/** The vignette's footer staleness before: wall time stepped every quarter second while seen (Vignette.svelte until this change). */
const ticking = (clock: ReturnType<typeof fakeClock>) => {
  let wallNow = clock.now(), seen = true, wakes = 0
  const stop = clock.interval(() => { wakes += 1; if (seen) wallNow = clock.now() }, 250)
  return {
    stale: (snapshot: VignetteSnapshot): boolean => sampleStale(snapshot, wallNow),
    setVisible: (visible: boolean): void => { seen = visible; if (visible) wallNow = clock.now() },
    shows: (_snapshot: VignetteSnapshot): void => {},
    wakes: (): number => wakes,
    stop,
  }
}

/** Now: the stale watch. */
const watching = (clock: ReturnType<typeof fakeClock>) => {
  let wallNow = clock.now(), wakes = 0
  const watch = createStaleWatch({ now: clock.now, schedule: (run, delayMs) => clock.timeout(() => { wakes += 1; run() }, delayMs), wall: at => { wallNow = at } })
  return {
    stale: (snapshot: VignetteSnapshot): boolean => sampleStale(snapshot, wallNow),
    setVisible: watch.setSeen,
    shows: watch.shows,
    wakes: (): number => wakes,
    stop: watch.stop,
  }
}

const connecting: VignetteSnapshot = { phase: 'connecting', series: new Map(), sampleError: null }
const answered = (at: number): VignetteSnapshot => ({ phase: 'live', series: new Map(), sampleError: null, lastSampleWallMs: at })

// A minute from the mount, in ms after it: what the vignette is shown and when it is seen.
type Event = { readonly at: number } & ({ readonly sample: (mount: number) => VignetteSnapshot } | { readonly seen: boolean })
const MINUTE: ReadonlyArray<Event> = [
  // Samples once a second, at no particular phase of the quarter-second steps.
  ...[1_137, 2_141, 3_150, 4_133, 5_140].map(at => ({ at, sample: (mount: number) => answered(mount + at) })),
  // A gap of 5.1 s: stale once 5 s have passed, at the next step, until the next sample.
  { at: 10_240, sample: mount => answered(mount + 10_240) },
  // Exactly on a step: stale only past 5 s, so one step later.
  { at: 11_000, sample: mount => answered(mount + 11_000) },
  // A record arriving re-shows the same sample: its deadline holds.
  { at: 13_500, sample: mount => answered(mount + 11_000) },
  // Unseen through the moment it would turn stale, seen again later: the tick called it stale from that moment;
  // the watch waits for the first sample after the wake, which comes 200 ms later.
  { at: 14_000, seen: false },
  { at: 19_100, seen: true },
  { at: 19_300, sample: mount => answered(mount + 19_300) },
  // Unseen and seen again before its deadline: the tick kept the deadline; the watch judges from the wake, so no
  // sample for 5 s after it would turn it stale at 26,250.
  { at: 20_000, seen: false },
  { at: 21_000, seen: true },
  // A failed sample is stale at once; the next answer clears it.
  { at: 26_000, sample: mount => ({ ...answered(mount + 19_300), sampleError: 'World answered 503' }) },
  { at: 27_010, sample: mount => answered(mount + 27_010) },
  // The Run stops answering for 20 s, then answers again.
  { at: 52_400, sample: mount => answered(mount + 52_400) },
  // The Run is unloaded: never stale by time.
  { at: 53_000, sample: mount => ({ ...answered(mount + 52_400), phase: 'inactive' }) },
  { at: 54_000, sample: mount => answered(mount + 54_000) },
]

/** The footer's staleness at every millisecond of the minute, and how often the footer's clock woke. */
const timeline = (mount: number, make: (clock: ReturnType<typeof fakeClock>) => ReturnType<typeof ticking>): { readonly stale: ReadonlyArray<boolean>; readonly wakes: number } => {
  const clock = fakeClock(mount)
  let snapshot = connecting
  const vignette = make(clock)
  const stale: boolean[] = []
  for (let ms = 0; ms <= 60_000; ms += 1) {
    clock.advance(mount + ms)
    for (const event of MINUTE.filter(one => one.at === ms)) {
      if ('seen' in event) vignette.setVisible(event.seen)
      else { snapshot = event.sample(mount); vignette.shows(snapshot) }
    }
    stale.push(vignette.stale(snapshot))
  }
  vignette.stop()
  expect(clock.pending()).toBe(0)
  return { stale, wakes: vignette.wakes() }
}

/** The moments (ms after the mount) the footer turns stale and live again. */
const changes = (stale: ReadonlyArray<boolean>): ReadonlyArray<string> => stale.flatMap((now, ms) => (ms > 0 && now !== stale[ms - 1] ? [`${ms} ${now ? 'FROZEN' : 'LIVE'}`] : []))

describe('the vignette\'s staleness', () => {
  test('turns stale and clears at the same milliseconds as with the quarter-second tick except after a wake, waking a few times a minute instead of 240', () => {
    for (const mount of [1_764_000_000_000, 1_764_000_000_093]) {
      const before = timeline(mount, ticking), after = timeline(mount, watching)
      // Before the first time unseen and after the first sample past the second wake, the very same milliseconds.
      expect(after.stale.slice(0, 14_000)).toEqual(before.stale.slice(0, 14_000))
      expect(after.stale.slice(27_010)).toEqual(before.stale.slice(27_010))
      // Seen again at 19,100 it is not stale: the sample of 19,300 follows. Seen again at 21,000, the failed sample
      // at 26,000 is the first that turns it stale.
      expect(changes(after.stale)).toEqual(['26000 FROZEN', '27010 LIVE', '32250 FROZEN', '52400 LIVE', '59250 FROZEN'])
      // The 5.1 s gap at 5,140 to 10,240 never shows: its step (10,250) comes after the next sample. Seen again at
      // 19,100 it is stale at once; at 24,500 the sample of 19,300 turns stale, before the failed one; the Run unloaded
      // at 53,000 is not stale by time.
      expect(changes(before.stale)).toEqual(['19100 FROZEN', '19300 LIVE', '24500 FROZEN', '27010 LIVE', '32250 FROZEN', '52400 LIVE', '59250 FROZEN'])
      expect(before.wakes).toBe(240)
      expect(after.wakes).toBe(2)
    }
  })

  test('the step it turns stale at is the first quarter second from the mount past 5 s after its last sample', () => {
    const mount = 1_000
    expect(STALE_STEP_MS).toBe(250)
    expect(staleAt(answered(mount + 1_137), mount)).toBe(mount + 6_250)
    // On a step exactly 5 s later it is not yet stale (sampleStale: more than 5 s): the step after.
    expect(staleAt(answered(mount + 1_000), mount)).toBe(mount + 6_250)
    expect(sampleStale(answered(mount + 1_000), mount + 1_000 + STALE_AFTER_MS)).toBe(false)
    expect(staleAt(connecting, mount)).toBeNull()
    expect(staleAt({ ...answered(mount), sampleError: 'failed' }, mount)).toBeNull()
    expect(staleAt({ phase: 'live', series: new Map(), sampleError: null }, mount)).toBeNull()
    expect(staleAt({ ...answered(mount), phase: 'missing' }, mount)).toBeNull()
  })

  test('turns stale at its step even when its timer fires early, as no later timer would catch it', () => {
    for (const earlyMs of [0, 1, 40]) {
      let now = 1_000, wallNow = now
      const timers: Array<{ readonly at: number; readonly run: () => void; live: boolean }> = []
      const watch = createStaleWatch({
        now: () => now,
        schedule: (run, delayMs) => { const timer = { at: now + delayMs, run, live: true }; timers.push(timer); return () => { timer.live = false } },
        wall: at => { wallNow = at },
      })
      // 5 s after the last sample falls 1 ms before a step of the grid laid at the mount.
      const shown = answered(1_249)
      now = 1_300
      watch.shows(shown)
      const step = staleAt(shown, 1_000)!
      let frozenAt: number | null = null
      for (let t = 1_301; t <= 61_000 && frozenAt === null; t += 1) {
        now = t
        for (const timer of timers) if (timer.live && timer.at - earlyMs <= t) { timer.live = false; timer.run() }
        if (sampleStale(shown, wallNow)) frozenAt = t
      }
      expect(frozenAt).toBe(step - earlyMs)
      watch.stop()
    }
  })

  test('seen again after a long rest, it shows FROZEN only when no sample follows within 5 s of the wake', () => {
    for (const fresh of [true, false]) {
      let now = 1_000, wallNow = now
      const timers: Array<{ readonly at: number; readonly run: () => void; live: boolean }> = []
      const watch = createStaleWatch({
        now: () => now,
        schedule: (run, delayMs) => { const timer = { at: now + delayMs, run, live: true }; timers.push(timer); return () => { timer.live = false } },
        wall: at => { wallNow = at },
      })
      let shown = answered(1_500)
      watch.shows(shown)
      now = 3_000
      watch.setSeen(false)
      // Ten minutes at rest: the Run held, the page drew nothing and asked for nothing.
      now = 603_000
      watch.setSeen(true)
      const states: Array<{ readonly at: number; readonly frozen: boolean }> = []
      for (let t = 603_000; t <= 620_000; t += 1) {
        now = t
        for (const timer of timers) if (timer.live && timer.at <= t) { timer.live = false; timer.run() }
        // The first sample after the wake answers 180 ms later and one a second after it, or none ever does.
        if (fresh && t >= 603_180 && (t - 603_180) % 1_000 === 0) { shown = answered(t); watch.shows(shown) }
        const frozen = sampleStale(shown, wallNow)
        if (states.at(-1)?.frozen !== frozen) states.push({ at: t, frozen })
      }
      // Never FROZEN while samples come; without one, FROZEN at the first step more than 5 s after the wake.
      expect(states).toEqual(fresh ? [{ at: 603_000, frozen: false }] : [{ at: 603_000, frozen: false }, { at: staleAt(answered(603_000), 1_000)!, frozen: true }])
      watch.stop()
    }
  })

  test('the vignette keeps no quarter-second interval', () => {
    const source = readFileSync(join(import.meta.dir, '../src/ui/embed/vignette/Vignette.svelte'), 'utf8')
    expect(source).not.toContain('setInterval(')
    expect(source).toContain('const stale = createStaleWatch(')
    expect(source).toMatch(/show: \(next, loaded\) => \{\s*drawings = loaded\s*snapshot = next\s*stale\.shows\(next\)/)
    expect(source).toMatch(/const setVisible = \(visible: boolean\): void => \{\s*stale\.setSeen\(visible\)\s*session\.setVisible\(visible\)/)
  })
})
