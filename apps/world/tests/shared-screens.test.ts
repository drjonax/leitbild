import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE } from '@leitbild/contracts'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStorageBudget } from '@leitbild/module-runtime'
import { createExternalScreensApi, joinableRuns } from '../src/core/api/external-screens-api.ts'
import { createSimulationRunRegistry, type SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import type { WorldWorkspaceRuntimeRegistry } from '../src/core/workspaces/runtime-registry.ts'
import { SHARED_SCREENS, type SharedScreensPolicy } from '../src/core/simulation-runs/shared-screens.ts'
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
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('loaded')
      expect((await registry.summary(id)).createdAt).toBe(createdAt)
    })
  }, 30_000)

  test('a Run that needs recovery is deleted and made fresh; a failed one too', async () => {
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

  test('a Run of another Scenario under the name is never replaced: the ensure is refused, loaded or stored', async () => {
    await withRegistry(async (registry, { revision }) => {
      const id = externalId()
      await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
      const running = await joined(registry, id)
      const other = { scenarioId: 'test-grid', scenarioRevisionId: (await registry.currentScenario('test-grid'))!.id }
      const refused = { code: 'shared_screens_other_scenario', message: 'Another simulation already runs under this name. Join it as it is, or start a new one.' }
      await expect(registry.ensure(id, other)).rejects.toMatchObject(refused)
      expect(registry.get(id)).toBe(running)
      expect(running.failure()).toBeNull()
      await registry.close(id)
      await expect(registry.ensure(id, other)).rejects.toMatchObject(refused)
      expect((await registry.summary(id)).scenarioId).toBe('test-response')
      // Asked for its own Scenario, it is loaded as it was.
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('loaded')
    })
  }, 30_000)

  test('a loaded Run is ensured from memory, without reading its files', async () => {
    await withRegistry(async (registry, { dataDir, revision }) => {
      const id = externalId()
      await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })
      await joined(registry, id)
      // An unreadable manifest would make the Run fresh, were it read.
      await writeFile(join(dataDir, 'workspaces', RESERVED_WORKSPACE.id, 'world', 'simulation-runs', id, 'manifest.json'), 'not json')
      expect(await registry.ensure(id, { scenarioId: 'test-response', scenarioRevisionId: revision })).toBe('existing')
      expect(registry.get(id)).toBeDefined()
    })
  }, 30_000)

  test('only an external Run of the shared-screens Workspace is ensured', async () => {
    await withRegistry(async (registry, { revision }) => {
      await expect(registry.ensure(simulationRunIdSchema.parse('run-ordinary'), { scenarioId: 'test-response', scenarioRevisionId: revision })).rejects.toThrow('Only an external Run')
    })
  })
})

describe('the shared-screens policy', () => {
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

})

describe('the Runs a screen may join', () => {
  test('loaded external Runs of an item, with their state and connections, and nothing else; the route serves them to any site', async () => {
    await withRegistry(async (registry, { revision }) => {
      const request = { scenarioId: 'test-response', scenarioRevisionId: revision }
      const items = [{ item: 'response', label: 'Response', scenarioId: 'test-response', views: [{ id: 'map', label: 'Map', surface: 'map:run' }] }]
      expect(await joinableRuns(registry, items)).toEqual([])
      const [watched, held, paused] = [externalId(), externalId(), externalId()]
      for (const id of [watched, held, paused]) { await registry.ensure(id, request); await joined(registry, id) }
      const release = registry.acquireLease(watched, 'realtime')
      await registry.setExecution(paused, { playback: 'paused' })
      registry.watching(held, false)
      for (let waited = 0; registry.get(held)!.snapshot().clock?.unwatched !== true; waited += 5) {
        if (waited > 1_000) throw new Error('the Run never held')
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      // A Leitbild operator's own Run is not one to join.
      await registry.create({ scenarioId: 'test-response' })
      const name = (id: SimulationRunId) => id.slice('run-ext-'.length)
      const runs = await joinableRuns(registry, items)
      for (const run of runs) {
        expect(Object.keys(run).sort()).toEqual(['clock', 'item', 'name', 'started', 'state', 'watchers'])
        expect(Number.isNaN(Date.parse(run.started)) || Number.isNaN(Date.parse(run.clock))).toBe(false)
      }
      expect(Object.fromEntries(runs.map(run => [run.name, [run.item, run.state, run.watchers]]))).toEqual({
        [name(watched)]: ['response', 'playing', 1],
        [name(held)]: ['response', 'held', 0],
        [name(paused)]: ['response', 'paused', 0],
      })
      // The route: open to any site, never cached, and it loads nothing.
      const api = createExternalScreensApi({
        workspaces: { getLoaded: () => ({ simulationRuns: registry }) } as unknown as WorldWorkspaceRuntimeRegistry,
        screens: { items, revisions: new Map() },
      })
      const path = `/api/workspaces/${RESERVED_WORKSPACE.id}/world/live-surfaces/runs`
      const response = (await api(new Request(`http://127.0.0.1${path}`), new URL(`http://127.0.0.1${path}`)))!
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(((await response.json()) as ReadonlyArray<{ name: string }>).map(run => run.name).sort()).toEqual(runs.map(run => run.name).sort())
      expect((await api(new Request(`http://127.0.0.1${path}`, { method: 'POST' }), new URL(`http://127.0.0.1${path}`)))!.status).toBe(405)
      // Closed, a Run is not one to join; nor a Run of no item.
      await registry.close(paused)
      expect((await joinableRuns(registry, items)).map(run => run.name)).not.toContain(name(paused))
      expect(await joinableRuns(registry, [])).toEqual([])
      release()
    }, { unwatchedHoldDelayMs: 10 })
  }, 60_000)
})
