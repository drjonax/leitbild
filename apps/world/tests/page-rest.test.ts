import { describe, expect, test } from 'bun:test'
import { beatWithTheDocument, createAnimationFrameGate, createAnimationRest, createPageRest } from '../src/ui/page-rest.ts'

// A framing site's screen told `rate 0` kept its renderer busy for the eye alone: flashing alert icons recalculated
// style on every frame and the map's overlay asked for a frame on every frame. At rest the page draws nothing.

const frames = () => {
  let next = 0
  const pending = new Map<number, FrameRequestCallback>()
  const target = {
    requestAnimationFrame: (callback: FrameRequestCallback): number => { next += 1; pending.set(next, callback); return next },
    cancelAnimationFrame: (handle: number): void => { pending.delete(handle) },
  }
  const tick = (time: number): void => { const due = [...pending.values()]; pending.clear(); for (const callback of due) callback(time) }
  return { target, pending, tick }
}

class FakeAnimation {
  playState: AnimationPlayState
  constructor(public startTime: number | null, state: AnimationPlayState = 'running') { this.playState = state }
  pause(): void { this.playState = 'paused' }
  play(): void { this.playState = 'running' }
}

describe('a resting page asks the browser for no animation frames', () => {
  test('frames asked for at rest wait and run once it wakes; awake they pass straight through', () => {
    const browser = frames()
    const gate = createAnimationFrameGate(browser.target)
    const ran: string[] = []
    browser.target.requestAnimationFrame(() => { ran.push('awake') })
    expect(browser.pending.size).toBe(1)
    gate.close()
    const loop = (time: number): void => { ran.push(`loop ${time}`); browser.target.requestAnimationFrame(loop) }
    browser.target.requestAnimationFrame(loop)
    expect(browser.pending.size).toBe(1)
    browser.tick(16)
    expect(ran).toEqual(['awake'])
    expect(gate.waiting()).toBe(1)
    gate.open()
    browser.tick(32)
    expect(ran).toEqual(['awake', 'loop 32'])
    // the loop asked again, awake now: the browser has it
    expect(browser.pending.size).toBe(1)
    expect(gate.waiting()).toBe(0)
  })

  test('a frame asked for at rest can be cancelled before and after it wakes', () => {
    const browser = frames()
    const gate = createAnimationFrameGate(browser.target)
    const ran: string[] = []
    gate.close()
    const before = browser.target.requestAnimationFrame(() => { ran.push('before') })
    const after = browser.target.requestAnimationFrame(() => { ran.push('after') })
    expect(before).toBeLessThan(0)
    browser.target.cancelAnimationFrame(before)
    gate.open()
    browser.target.cancelAnimationFrame(after)
    browser.tick(16)
    expect(ran).toEqual([])
    expect(gate.waiting()).toBe(0)
  })
})

describe('a resting page\'s animations stand where they are', () => {
  test('running animations pause; waking puts each back on its own start time, so a common beat is kept', () => {
    const flashing = new FakeAnimation(0), spinning = new FakeAnimation(1234), idle = new FakeAnimation(null, 'idle'), pending = new FakeAnimation(null)
    const rest = createAnimationRest({ getAnimations: () => [flashing, spinning, idle, pending] as unknown as Animation[] })
    rest.rest()
    expect([flashing, spinning, idle, pending].map(animation => animation.playState)).toEqual(['paused', 'paused', 'idle', 'paused'])
    flashing.startTime = null
    spinning.startTime = null
    rest.wake()
    const startOf = (animation: FakeAnimation): number | null => animation.startTime
    expect([startOf(flashing), startOf(spinning)]).toEqual([0, 1234])
    expect(pending.playState).toBe('running')
  })

  test('the document\'s beat stops at rest and starts on waking; one kept from a rest starts at the wake', () => {
    const calls: string[] = []
    const rest = createAnimationRest({ getAnimations: () => [] })
    rest.rest()
    beatWithTheDocument({ start: () => { calls.push('start') }, stop: () => { calls.push('stop') } })
    expect(calls).toEqual([])
    rest.wake()
    rest.rest()
    rest.rest()
    rest.wake()
    expect(calls).toEqual(['start', 'stop', 'start'])
  })

  test('an animation that ended or was cancelled at rest is left as it is', () => {
    const cancelled = new FakeAnimation(0)
    const rest = createAnimationRest({ getAnimations: () => [cancelled] as unknown as Animation[] })
    rest.rest()
    cancelled.playState = 'idle'
    cancelled.startTime = null
    rest.wake()
    expect(cancelled.playState).toBe('idle')
    expect(cancelled.startTime).toBeNull()
  })

  test('a page rest holds both, and resting twice or waking awake changes nothing', () => {
    const browser = frames()
    const animation = new FakeAnimation(0)
    const page = Object.assign(browser.target, { document: { getAnimations: () => [animation] as unknown as Animation[] } })
    const rest = createPageRest(page)
    rest.wake()
    rest.rest()
    rest.rest()
    browser.target.requestAnimationFrame(() => {})
    expect(browser.pending.size).toBe(0)
    expect(animation.playState).toBe('paused')
    rest.wake()
    expect(browser.pending.size).toBe(1)
    expect(animation.startTime).toBe(0)
  })
})
