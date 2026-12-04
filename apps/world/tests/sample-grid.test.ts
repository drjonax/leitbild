import { describe, expect, test } from 'bun:test'
import { createSampleGrid, sampleEvery } from '../src/ui/sample-grid.ts'
import { createTestTimers } from './sample-timers.ts'

describe('sample grid', () => {
  test('lays its samples from the origin, as an interval begun then fires', () => {
    const grid = createSampleGrid(1_000, 250)

    expect([grid.latestAt(999), grid.latestAt(1_000), grid.latestAt(1_249), grid.latestAt(1_250)]).toEqual([1_000, 1_000, 1_000, 1_250])
    expect([grid.firstFrom(0), grid.firstFrom(1_250), grid.firstFrom(1_251)]).toEqual([1_250, 1_250, 1_500])
    expect([grid.nextAfter(1_000), grid.nextAfter(1_249), grid.nextAfter(1_250)]).toEqual([1_250, 1_250, 1_500])
    expect(() => createSampleGrid(0, 0)).toThrow('positive period')
  })

  test('samples stopped and started again stay on the grid, and a stopped sampler never samples', () => {
    const clock = createTestTimers(1_000)
    const grid = createSampleGrid(1_000, 250)
    const taken: number[] = []
    const stop = sampleEvery(grid, () => { taken.push(clock.timers.now()) }, clock.timers)
    clock.advanceTo(1_600)
    stop()
    clock.advanceTo(2_130)
    const again = sampleEvery(grid, () => { taken.push(clock.timers.now()) }, clock.timers)
    clock.advanceTo(2_750)
    again()
    clock.advanceTo(5_000)

    expect(taken).toEqual([1_250, 1_500, 2_250, 2_500, 2_750])
  })
})
