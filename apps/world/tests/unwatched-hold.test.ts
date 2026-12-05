import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE } from '@leitbild/contracts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSimulationRunRegistry, type SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { SHARED_SCREENS } from '../src/core/simulation-runs/shared-screens.ts'
import { simulationRunIdSchema, type SimulationClockState, type SimulationRunId } from '../src/core/model/index.ts'
import type { ScenarioRevisionId } from '../src/core/scenarios/library.ts'
import { createTestPackRuntimeAdapters, createTestScenarioRuntimeResolver, testScenarioAuthoring } from './helpers.ts'

// Each playing demo Run's step held World's one thread 72-127 ms a second, and a Run played as long as any page held
// its socket, a tab nobody looked at included. A shared-screens Run none of whose screens is in sight now holds its
// clock, marked as held for want of a watcher, and plays on the moment one is in sight. A person's pause is theirs.

const base32 = 'abcdefghijklmnopqrstuvwxyz234567'
let serial = 0
const externalId = (): SimulationRunId => {
  let n = ++serial + Math.floor(Math.random() * 1e9) * 1000
  let name = ''
  for (let index = 0; index < 26; index++) { name += base32[n % 32]; n = Math.floor(n / 32) }
  return simulationRunIdSchema.parse(`run-ext-${name}`)
}

const HOLD_MS = 30
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const withRegistry = async (work: (registry: SimulationRunRegistry, revision: ScenarioRevisionId) => Promise<void>): Promise<void> => {
  const dataDir = await mkdtemp(join(tmpdir(), 'leitbild-unwatched-hold-'))
  const registry = createSimulationRunRegistry({
    dataDir, workspaceId: RESERVED_WORKSPACE.id,
    scenarioRuntimeResolver: createTestScenarioRuntimeResolver(), ...testScenarioAuthoring(),
    runtimeAdapters: createTestPackRuntimeAdapters(),
    idleRuntimeCloseDelayMs: -1,
    sharedScreens: { ...SHARED_SCREENS, unwatchedHoldDelayMs: HOLD_MS },
  })
  try { await work(registry, (await registry.currentScenario('test-response'))!.id) } finally {
    await registry.shutdown()
    await rm(dataDir, { recursive: true, force: true })
  }
}

const playing = async (registry: SimulationRunRegistry, revision: ScenarioRevisionId): Promise<SimulationRunId> => {
  const id = externalId()
  await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
  expect((await registry.load(id)).snapshot().clock?.paused).toBe(false)
  return id
}

const clockOf = (registry: SimulationRunRegistry, id: SimulationRunId): SimulationClockState => registry.get(id)!.snapshot().clock!

/** Waits until the Run's clock is as `wanted` says, at most a second. */
const until = async (registry: SimulationRunRegistry, id: SimulationRunId, wanted: (clock: SimulationClockState) => boolean): Promise<SimulationClockState> => {
  for (let waited = 0; waited < 1_000; waited += 5) {
    const clock = clockOf(registry, id)
    if (wanted(clock)) return clock
    await sleep(5)
  }
  throw new Error(`the clock of ${id} never came to the state wanted: ${JSON.stringify(clockOf(registry, id))}`)
}

/** The clock changes the Run announces, with who made them. */
const clockChanges = (registry: SimulationRunRegistry, id: SimulationRunId) => {
  const seen: Array<{ readonly source: string; readonly paused: boolean; readonly unwatched: boolean }> = []
  registry.get(id)!.subscribe(notification => {
    for (const event of notification.events) if (event.type === 'clock.updated') seen.push({ source: event.provenance.source, paused: event.clock.paused, unwatched: event.clock.unwatched === true })
  })
  return seen
}

describe('a shared-screens Run nobody watches', () => {
  test('holds its clock once no screen is in sight for the hold delay, and plays on at once when one is', async () => {
    await withRegistry(async (registry, revision) => {
      const id = await playing(registry, revision)
      const changes = clockChanges(registry, id)
      registry.watching(id, false)
      const held = await until(registry, id, clock => clock.unwatched === true)
      expect(held.paused).toBe(true)
      // Held, its time stands.
      await sleep(80)
      expect(clockOf(registry, id).currentTime).toBe(held.currentTime)
      expect(registry.isAdvancing(id)).toBe(false)
      // Held is not paused: the execution read says playing, as the status line and the displays do.
      expect((await registry.executionStatus(id)).playback).toBe('playing')
      registry.watching(id, true)
      const resumed = await until(registry, id, clock => !clock.paused)
      expect(resumed.unwatched).toBeUndefined()
      // It plays on from where it stood: only the moments since the play on have passed.
      expect(Date.parse(resumed.currentTime) - Date.parse(held.currentTime)).toBeLessThan(40)
      expect(changes).toEqual([{ source: 'system', paused: true, unwatched: true }, { source: 'system', paused: false, unwatched: false }])
    })
  }, 30_000)

  test('out of sight for less than the hold delay, it plays on without a hold', async () => {
    await withRegistry(async (registry, revision) => {
      const id = await playing(registry, revision)
      const changes = clockChanges(registry, id)
      registry.watching(id, false)
      await sleep(HOLD_MS / 3)
      registry.watching(id, true)
      await sleep(HOLD_MS * 4)
      expect(clockOf(registry, id).paused).toBe(false)
      expect(changes).toEqual([])
    })
  }, 30_000)

  test('a person\'s pause survives: one made before the hold, and one made while it is held', async () => {
    await withRegistry(async (registry, revision) => {
      // Paused while watched, out of sight and in sight again: still paused, and the hold changed nothing.
      const before = await playing(registry, revision)
      await registry.setExecution(before, { playback: 'paused' })
      const changes = clockChanges(registry, before)
      registry.watching(before, false)
      await sleep(HOLD_MS * 4)
      registry.watching(before, true)
      await sleep(HOLD_MS * 2)
      expect(clockOf(registry, before)).toMatchObject({ paused: true })
      expect(clockOf(registry, before).unwatched).toBeUndefined()
      expect(changes).toEqual([])
      // Paused by a person while held: the pause is theirs, so a screen in sight does not play it on.
      const during = await playing(registry, revision)
      registry.watching(during, false)
      await until(registry, during, clock => clock.unwatched === true)
      expect((await registry.setExecution(during, { playback: 'paused' })).playback).toBe('paused')
      expect(clockOf(registry, during).unwatched).toBeUndefined()
      registry.watching(during, true)
      await sleep(HOLD_MS * 2)
      expect(clockOf(registry, during).paused).toBe(true)
    })
  }, 30_000)

  test('a person\'s play while it is held plays it and clears the hold', async () => {
    await withRegistry(async (registry, revision) => {
      const id = await playing(registry, revision)
      registry.watching(id, false)
      await until(registry, id, clock => clock.unwatched === true)
      expect((await registry.setExecution(id, { playback: 'playing' })).playback).toBe('playing')
      expect(clockOf(registry, id)).toMatchObject({ paused: false })
      expect(clockOf(registry, id).unwatched).toBeUndefined()
    })
  }, 30_000)

  test('held and closed, it loads held and plays on when a screen is in sight', async () => {
    await withRegistry(async (registry, revision) => {
      const id = await playing(registry, revision)
      registry.watching(id, false)
      const held = await until(registry, id, clock => clock.unwatched === true)
      await registry.close(id)
      // Loaded again, as for the next visitor, or after World restarted: held, not paused by a person.
      expect((await registry.load(id)).snapshot().clock).toMatchObject({ paused: true, unwatched: true, currentTime: held.currentTime })
      registry.watching(id, true)
      await until(registry, id, clock => !clock.paused)
    })
  }, 30_000)

  test('a Leitbild operator\'s own Run plays on with no screen in sight', async () => {
    await withRegistry(async registry => {
      const own = await registry.create({ scenarioId: 'test-response' })
      if (own.snapshot().clock?.paused === true) await registry.setExecution(own.id, { playback: 'playing' })
      registry.watching(own.id, false)
      await sleep(HOLD_MS * 4)
      expect(own.snapshot().clock?.paused).toBe(false)
    })
  }, 30_000)
})
