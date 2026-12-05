import { describe, expect, test } from 'bun:test'
import { createFlashBeat, flashAt } from '../src/ui/embed/vignette/flash-beat.ts'
import { createTestTimers } from './sample-timers.ts'

// OpenBridge's alerts flash by animating six custom properties on each element, which cost a display a style pass
// on every frame. One beat per document sets them on <html> only at the instants one changes.

/** OpenBridge's flashing, written out: each tempo on for all but the last 400 ms of its 800, 1600 or 3200 ms cycle. */
const lit = (wallMs: number) => ({ fast: wallMs % 800 < 400, slow: wallMs % 1_600 < 1_200, 'very-slow': wallMs % 3_200 < 2_800 })

/** Where `shown` differs from the flash at `wallMs`. */
const wrong = (shown: ReadonlyMap<string, string>, wallMs: number): ReadonlyArray<string> => Object.entries(lit(wallMs)).flatMap(([tempo, on]) => [
  ...(shown.get(`--flash-${tempo}-on`) === (on ? '1' : '0') ? [] : [`${wallMs} --flash-${tempo}-on`]),
  ...(shown.get(`--flash-${tempo}-off`) === (on ? '0' : '1') ? [] : [`${wallMs} --flash-${tempo}-off`]),
])

const start = 1_764_000_000_137

const document = (clock: ReturnType<typeof createTestTimers>) => {
  const shown = new Map<string, string>()
  let sets = 0
  const beat = createFlashBeat({ timers: clock.timers, set: (name, value) => { shown.set(name, value); sets += 1 } })
  return { beat, shown, sets: () => sets }
}

describe('the document\'s flash beat', () => {
  test('shows OpenBridge\'s flash at every millisecond, waking only at the instants a tempo turns on or off', () => {
    const clock = createTestTimers(start)
    const page = document(clock)
    page.beat.start()
    const differences: string[] = []
    for (let at = start; at <= start + 6_400; at++) {
      clock.advanceTo(at)
      differences.push(...wrong(page.shown, at))
    }
    expect(differences).toEqual([])
    // Every 400 ms on the epoch's grid; each wake sets only what changed: the six at the start, then the fast pair
    // 16 times, the slow pair 8 times and the very slow pair 4 times.
    expect(clock.fired()).toBe(16)
    expect(page.sets()).toBe(6 + 32 + 16 + 8)
  })

  test('every tempo lights together at the start of the longest cycle and goes off with it', () => {
    const on = (wallMs: number) => [...flashAt(wallMs).values].filter(([name]) => name.endsWith('-on')).map(([, value]) => value)
    expect(on(3_200 * 551_250_000)).toEqual(['1', '1', '1'])
    expect(on(3_200 * 551_250_000 + 2_800)).toEqual(['0', '0', '0'])
    expect(flashAt(3_200 * 551_250_000 + 2_800).nextMs).toBe(3_200 * 551_250_001)
    expect(flashAt(3_200 * 551_250_000 + 10).nextMs).toBe(3_200 * 551_250_000 + 400)
  })

  test('documents started apart flash in step', () => {
    const clock = createTestTimers(start)
    const [first, second] = [document(clock), document(clock)]
    first.beat.start()
    clock.advanceTo(start + 1_337)
    second.beat.start()
    const apart: number[] = []
    for (let at = start + 1_337; at <= start + 8_000; at++) {
      clock.advanceTo(at)
      if (JSON.stringify([...first.shown].sort()) !== JSON.stringify([...second.shown].sort())) apart.push(at)
    }
    expect(apart).toEqual([])
  })

  test('stopped, it wakes no more and sets nothing; started again, it shows the flash of that moment', () => {
    const clock = createTestTimers(start)
    const page = document(clock)
    page.beat.start()
    clock.advanceTo(start + 1_000)
    page.beat.stop()
    const [wakes, sets] = [clock.fired(), page.sets()]
    clock.advanceTo(start + 60_000)
    expect([clock.fired(), page.sets()]).toEqual([wakes, sets])
    page.beat.start()
    page.beat.start()
    expect(wrong(page.shown, start + 60_000)).toEqual([])
    clock.advanceTo(start + 63_200)
    expect(wrong(page.shown, start + 63_200)).toEqual([])
    expect(clock.fired()).toBe(wakes + 8)
  })

  test('a wake a little early changes nothing and asks again for the same instant', () => {
    const clock = createTestTimers(3_200 * 551_250_000 + 100)
    const asked: number[] = []
    let earlyMs = 3
    const shown = new Map<string, string>()
    const beat = createFlashBeat({
      timers: { now: clock.timers.now, after: (delayMs, run) => { asked.push(clock.timers.now() + delayMs); const cancel = clock.timers.after(delayMs - earlyMs, run); earlyMs = 0; return cancel } },
      set: (name, value) => { shown.set(name, value) },
    })
    beat.start()
    clock.advanceTo(3_200 * 551_250_000 + 450)
    const at = 3_200 * 551_250_000
    expect(asked).toEqual([at + 400, at + 400, at + 800])
    expect(wrong(shown, at + 450)).toEqual([])
  })
})
