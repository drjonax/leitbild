import { describe, expect, test } from 'bun:test'
import { createDeckFrameDemand } from '../src/ui/map-runtime/deck-frame-demand.ts'

const rig = (busy: () => boolean = () => false) => {
  let nowMs = 0
  const timers = new Map<number, { readonly atMs: number; readonly run: () => void }>()
  let nextTimer = 1
  const loop = { running: true, starts: 0, stops: 0 }
  const demand = createDeckFrameDemand({
    loop: {
      start: () => { loop.running = true; loop.starts += 1 },
      stop: () => { loop.running = false; loop.stops += 1 },
    },
    busy,
    quietMs: 100,
    now: () => nowMs,
    setTimer: (run, delayMs) => { const id = nextTimer++; timers.set(id, { atMs: nowMs + delayMs, run }); return id },
    clearTimer: handle => { timers.delete(handle as number) },
  })
  const advance = (ms: number): void => {
    const until = nowMs + ms
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.atMs <= until).sort((a, b) => a[1].atMs - b[1].atMs)[0]
      if (!due) break
      timers.delete(due[0])
      nowMs = due[1].atMs
      due[1].run()
    }
    nowMs = until
  }
  return { demand, loop, advance, pendingTimers: () => timers.size }
}

describe('Deck frame demand', () => {
  test('a map nobody touches stops Deck asking for frames once it is quiet', () => {
    const { loop, advance, pendingTimers } = rig()
    expect(loop.running).toBe(true)
    advance(99)
    expect(loop.running).toBe(true)
    advance(1)
    expect(loop.running).toBe(false)
    expect(pendingTimers()).toBe(0)
  })

  test('a wake starts the stopped loop and keeps it running until the map is quiet again', () => {
    const { demand, loop, advance } = rig()
    advance(100)
    demand.wake()
    expect(loop).toEqual({ running: true, starts: 1, stops: 1 })
    advance(60)
    demand.wake()
    advance(60)
    expect(loop.running).toBe(true)
    advance(40)
    expect(loop).toEqual({ running: false, starts: 1, stops: 2 })
  })

  test('the loop runs on while Deck still has work, and stops when it is done', () => {
    let work = true
    const { loop, advance } = rig(() => work)
    advance(500)
    expect(loop.running).toBe(true)
    work = false
    advance(100)
    expect(loop.running).toBe(false)
  })

  test('a wake while running does not start the loop again', () => {
    const { demand, loop } = rig()
    demand.wake()
    demand.wake()
    expect(loop.starts).toBe(0)
  })

  test('once destroyed it neither stops nor starts the loop', () => {
    const { demand, loop, advance, pendingTimers } = rig()
    demand.destroy()
    expect(pendingTimers()).toBe(0)
    advance(1_000)
    demand.wake()
    expect(loop).toEqual({ running: true, starts: 0, stops: 0 })
  })
})
