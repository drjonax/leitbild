import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE } from '@leitbild/contracts'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStorageBudget } from '@leitbild/module-runtime'
import { createSimulationRunRegistry, type SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { createSlidingLimiter, evictionOrder, positiveIntegerFrom, SHARED_SCREENS, type SharedScreensPolicy } from '../src/core/simulation-runs/shared-screens.ts'
import { simulationRunIdSchema, type SimulationRunId } from '../src/core/model/index.ts'
import type { ScenarioRevisionId } from '../src/core/scenarios/library.ts'
import { createTestPackRuntimeAdapters, createTestScenarioRuntimeResolver, testScenarioAuthoring } from './helpers.ts'

const base32 = 'abcdefghijklmnopqrstuvwxyz234567'
let serial = 0
const externalId = (): SimulationRunId => {
  let n = ++serial + Math.floor(Math.random() * 1e9) * 1000
  let name = ''
  for (let index = 0; index < 26; index++) { name += base32[n % 32]; n = Math.floor(n / 32) }
  return simulationRunIdSchema.parse(`run-ext-${name}`)
}

const withRegistry = async (
  work: (registry: SimulationRunRegistry, context: { readonly dataDir: string; readonly revision: ScenarioRevisionId }) => Promise<void>,
  policy: Partial<SharedScreensPolicy> = {},
  maxWorkspaceBytes?: number,
): Promise<void> => {
  const dataDir = await mkdtemp(join(tmpdir(), 'leitbild-shared-screens-'))
  const registry = createSimulationRunRegistry({
    ...(maxWorkspaceBytes === undefined ? {} : { storageBudget: createStorageBudget({ root: dataDir, maxWorkspaceBytes, minFreeBytes: 0, cacheMs: 0 }) }),
    dataDir, workspaceId: RESERVED_WORKSPACE.id,
    scenarioRuntimeResolver: createTestScenarioRuntimeResolver(), ...testScenarioAuthoring(),
    runtimeAdapters: createTestPackRuntimeAdapters(),
    // Idle Runs stay loaded: the tests close them themselves.
    idleRuntimeCloseDelayMs: -1,
    sharedScreens: { ...SHARED_SCREENS, ...policy },
  })
  try {
    const revision = (await registry.currentScenario('test-response'))!.id
    await work(registry, { dataDir, revision })
  } finally {
    await registry.shutdown()
    await rm(dataDir, { recursive: true, force: true })
  }
}

const joined = async (registry: SimulationRunRegistry, id: SimulationRunId) => await registry.load(id)

describe('ensuring an external Run', () => {
  test('concurrent ensures of one id give one Run, created with that id, playing', async () => {
    await withRegistry(async (registry, { revision }) => {
      const id = externalId()
      const states = await Promise.all(Array.from({ length: 5 }, () => registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })))
      expect(states.filter(state => state === 'created')).toHaveLength(1)
      expect(states.filter(state => state === 'existing')).toHaveLength(4)
      // A join asks the Run's roles first, while it is still being built.
      expect(await registry.runRoles(id)).toBeNull()
      const runtime = await joined(registry, id)
      expect(runtime.id).toBe(id)
      expect(runtime.snapshot().clock?.paused).toBe(false)
      expect((await registry.listKnown()).map(summary => summary.id)).toEqual([id])
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('existing')
    })
  }, 30_000)

  test('a Run unloaded to disk is loaded, not recreated, and keeps its events', async () => {
    await withRegistry(async (registry, { revision }) => {
      const id = externalId()
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('created')
      await joined(registry, id)
      const createdAt = (await registry.summary(id)).createdAt
      expect(createdAt).not.toBeNull()
      expect(await registry.close(id)).toBe(true)
      expect(registry.get(id)).toBeUndefined()
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision, mayCreate: () => { throw new Error('no creation expected') } })).toBe('loaded')
      expect((await registry.summary(id)).createdAt).toBe(createdAt)
    })
  }, 30_000)

  test('a Run that needs recovery is deleted and made fresh; one of another Scenario too', async () => {
    await withRegistry(async (registry, { dataDir, revision }) => {
      const id = externalId()
      await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
      await joined(registry, id)
      const createdAt = (await registry.summary(id)).createdAt
      await registry.close(id)
      await writeFile(join(dataDir, 'workspaces', RESERVED_WORKSPACE.id, 'world', 'simulation-runs', id, 'snapshot.json.failed'), 'uncertain commit in a test')
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('recreated')
      await joined(registry, id)
      expect((await registry.summary(id)).createdAt).not.toBe(createdAt)

      const failed = await joined(registry, id)
      failed.failStop('a test stopped it')
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('recreated')
      expect((await joined(registry, id)).failure()).toBeNull()
    })
  }, 60_000)

  test('a loaded Run is ensured from memory, without reading its files', async () => {
    await withRegistry(async (registry, { dataDir, revision }) => {
      const id = externalId()
      await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
      await joined(registry, id)
      // An unreadable manifest would make the Run fresh, were it read.
      await writeFile(join(dataDir, 'workspaces', RESERVED_WORKSPACE.id, 'world', 'simulation-runs', id, 'manifest.json'), 'not json')
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision, mayCreate: () => { throw new Error('no creation expected') } })).toBe('existing')
      expect(registry.get(id)).toBeDefined()
    })
  }, 30_000)

  test('a creation the address may not make is refused, and nothing is created', async () => {
    await withRegistry(async (registry, { revision }) => {
      const id = externalId()
      await expect(registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision, mayCreate: () => false })).rejects.toMatchObject({ code: 'shared_screens_rate_limited' })
      expect(await registry.listKnown()).toHaveLength(0)
    })
  })

  test('only an external Run of the shared-screens Workspace is ensured', async () => {
    await withRegistry(async (registry, { revision }) => {
      await expect(registry.ensure(simulationRunIdSchema.parse('run-ordinary'), { scenarioId: 'test-response', scenarioRevisionId: revision })).rejects.toThrow('Only an external Run')
    })
  })
})

describe('the shared-screens limits', () => {
  test('at the cap, unwatched Runs are closed first, least recently watched first; with every Run watched the next is refused', async () => {
    await withRegistry(async (registry, { revision }) => {
      const request = { scenarioId: 'test-response', scenarioRevisionId: revision }
      const [a, b, c, d] = [externalId(), externalId(), externalId(), externalId()]
      for (const id of [a, b]) { await registry.ensure(id, request); await joined(registry, id) }
      // b was watched after a, so a goes first.
      registry.acquireLease(a, 'realtime')()
      registry.acquireLease(b, 'realtime')()
      await registry.ensure(c, request)
      await joined(registry, c)
      expect(registry.get(a)).toBeUndefined()
      expect(registry.get(b)).toBeDefined()
      // Both loaded Runs are watched now: nothing may be closed for d.
      const releases = [registry.acquireLease(b, 'realtime'), registry.acquireLease(c, 'realtime')]
      await expect(registry.ensure(d, request)).rejects.toMatchObject({ code: 'shared_screens_full', message: 'All shared screens are in use. Try again in a minute.' })
      // A Run on disk is refused alike when it would load.
      await expect(registry.load(a)).rejects.toMatchObject({ code: 'shared_screens_full' })
      releases[0]!()
      expect(await registry.ensure(a, request)).toBe('loaded')
      expect(registry.get(b)).toBeUndefined()
      releases[1]!()
    }, { maxLoadedRuns: 2 })
  }, 60_000)

  test('the eviction order takes unleased Runs only, oldest watch first', () => {
    const id = (name: string) => simulationRunIdSchema.parse(`run-ext-${name.repeat(26)}`)
    expect(evictionOrder([
      { id: id('a'), leases: 0, lastWatched: 5 }, { id: id('b'), leases: 1, lastWatched: 1 },
      { id: id('c'), leases: 0, lastWatched: 0 }, { id: id('d'), leases: 0, lastWatched: 3 },
    ])).toEqual([id('c'), id('d'), id('a')])
  })

  test('Runs there play in real time only: no background execution, no maximum pace', async () => {
    await withRegistry(async (registry, { revision }) => {
      const id = externalId()
      await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
      await joined(registry, id)
      await expect(registry.setBackgroundExecution(id, true)).rejects.toMatchObject({ code: 'shared_screens_refused' })
      await expect(registry.setExecution(id, { playback: 'playing', pace: 'maximum' })).rejects.toMatchObject({ code: 'shared_screens_refused' })
      await expect(registry.advanceExecution(id, { minutes: 1 })).rejects.toMatchObject({ code: 'shared_screens_refused' })
      expect(registry.leaseSummary(id).leasesByKind).toMatchObject({ background: 0, 'maximum-pace': 0 })
    })
  }, 30_000)

  test('the sweep deletes external Runs not written for its lifetime, by file time, and keeps watched and recent ones', async () => {
    await withRegistry(async (registry, { dataDir, revision }) => {
      const request = { scenarioId: 'test-response', scenarioRevisionId: revision }
      const [old, recent, watched] = [externalId(), externalId(), externalId()]
      for (const id of [old, recent, watched]) { await registry.ensure(id, request); await joined(registry, id) }
      await registry.close(old)
      await registry.close(recent)
      const release = registry.acquireLease(watched, 'realtime')
      const now = Date.now()
      const runRoot = join(dataDir, 'workspaces', RESERVED_WORKSPACE.id, 'world', 'simulation-runs')
      const dayAndHourAgo = new Date(now - SHARED_SCREENS.unwatchedLifetimeMs - 60 * 60_000)
      for (const id of [old, watched]) {
        for (const file of ['snapshot.json', 'manifest.json']) await utimes(join(runRoot, id, file), dayAndHourAgo, dayAndHourAgo).catch(() => undefined)
      }
      expect(await registry.sweepExternalRuns(now)).toEqual([old])
      expect((await registry.listKnown()).map(summary => summary.id).sort()).toEqual([recent, watched].sort())
      release()
    })
  }, 60_000)

  test('a new Run that does not fit the storage budget deletes unwatched ones, least recently written first; with only watched ones left it is refused', async () => {
    // A creation reserves 16 MiB; the budget holds that and about one of the two 24 MiB Runs below.
    const mib = 1024 * 1024
    await withRegistry(async (registry, { dataDir, revision }) => {
      const request = { scenarioId: 'test-response', scenarioRevisionId: revision }
      const runRoot = join(dataDir, 'workspaces', RESERVED_WORKSPACE.id, 'world', 'simulation-runs')
      const [older, newer, next, last] = [externalId(), externalId(), externalId(), externalId()]
      for (const id of [older, newer]) {
        await registry.ensure(id, request)
        await joined(registry, id)
        await registry.close(id)
        await writeFile(join(runRoot, id, 'history-padding.bin'), new Uint8Array(24 * mib))
      }
      const hourAgo = new Date(Date.now() - 60 * 60_000)
      for (const file of ['snapshot.json', 'manifest.json']) await utimes(join(runRoot, older, file), hourAgo, hourAgo).catch(() => undefined)
      expect(await registry.ensure(next, request)).toBe('created')
      await joined(registry, next)
      expect((await registry.listKnown()).map(summary => summary.id).sort()).toEqual([newer, next].sort())
      // Only watched Runs are left besides the one asked for: nothing may be deleted, so it is refused.
      const watching = [registry.acquireLease(newer, 'realtime'), registry.acquireLease(next, 'realtime')]
      await joined(registry, newer)
      await writeFile(join(runRoot, next, 'history-padding.bin'), new Uint8Array(24 * mib))
      await registry.ensure(last, request)
      await expect(joined(registry, last)).rejects.toMatchObject({ code: 'storage_budget_exceeded' })
      expect((await registry.listKnown()).map(summary => summary.id).sort()).toEqual([newer, next].sort())
      for (const release of watching) release()
    }, {}, 56 * mib)
  }, 60_000)

  test('one address may create a limited number of Runs in a window; a refused take is not counted', () => {
    let now = 0
    const limiter = createSlidingLimiter({ limit: 3, windowMs: 1_000, now: () => now })
    expect([1, 2, 3, 4].map(() => limiter.take('a'))).toEqual([true, true, true, false])
    expect(limiter.take('b')).toBe(true)
    now = 999
    expect(limiter.take('a')).toBe(false)
    now = 1_000
    expect(limiter.take('a')).toBe(true)
    expect(SHARED_SCREENS).toMatchObject({ maxLoadedRuns: 10, maxCreationsPerAddress: 300, creationWindowMs: 3_600_000, unwatchedLifetimeMs: 21_600_000, sweepEveryMs: 900_000 })
  })
})

describe('the limits from the server environment', () => {
  test('a positive whole number replaces the default; anything else keeps it', () => {
    expect(positiveIntegerFrom('20', 10)).toBe(20)
    for (const value of [undefined, '', ' ', '0', '-3', '2.5', 'many', '1e400']) expect(positiveIntegerFrom(value, 10)).toBe(10)
  })
})
