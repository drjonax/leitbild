import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE, newWorkspaceId } from '@leitbild/contracts'
import { clientAddressOf, createExternalScreensApi, externalScreensFor, fromLeitbildPage } from '../src/core/api/external-screens-api.ts'
import type { WorldWorkspaceRuntimeRegistry } from '../src/core/workspaces/runtime-registry.ts'
import { SHARED_SCREENS } from '../src/core/simulation-runs/shared-screens.ts'
import { builtinFeaturedScenarioDefinitions } from '../src/scenarios/featured.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'
import { LIVE_SURFACE_PAGE, assertLiveSurfacesBundled, liveSurfaceItems, liveSurfaceListSchema, lookUpLiveSurface, servedLiveSurfaceList } from '../src/scenarios/live-surfaces.ts'

const listPath = `/api/workspaces/${RESERVED_WORKSPACE.id}/world/live-surfaces`
const run = `run-ext-${'k3m9q2w7x5'.replace(/[0-9]/g, 'a')}${'b'.repeat(16)}`

describe('the curated list of external screens', () => {
  test('every item names a bundled Scenario, and every view a surface it has', () => {
    expect(() => assertLiveSurfacesBundled(liveSurfaceItems, builtinScenarioDefinitions)).not.toThrow()
    const screens = externalScreensFor(liveSurfaceItems, builtinScenarioDefinitions)
    // Runs start from the revision every Workspace seeds, the featured one where the Scenario is featured.
    for (const item of liveSurfaceItems) {
      const featured = builtinFeaturedScenarioDefinitions.definitions.find(definition => definition.definition.id === item.scenarioId)
      if (featured !== undefined) expect(String(screens.revisions.get(item.item))).toBe(String(featured.revisionId))
    }
    expect(() => assertLiveSurfacesBundled([{ ...liveSurfaceItems[0]!, views: [{ id: 'x', label: 'X', surface: 'display:plant:nowhere' }] }], builtinScenarioDefinitions)).toThrow('has no item plant:nowhere')
    expect(() => assertLiveSurfacesBundled([{ ...liveSurfaceItems[0]!, scenarioId: 'not-bundled' }], builtinScenarioDefinitions)).toThrow('not bundled')
  })

  test('ids and labels are neutral words, unique, most important first, and the list refuses anything else', () => {
    const first = liveSurfaceItems[0]!
    expect(first.item).toBe('offsite-power')
    expect(first.views.map(view => view.id)).toEqual(['dashboard', 'unit-1', 'unit-2', 'procedures-1', 'grid', 'map'])
    const scenarioWords = new Set(liveSurfaceItems.flatMap(item => item.scenarioId.split('-')))
    for (const item of liveSurfaceItems) {
      for (const text of [item.item, item.label, ...item.views.flatMap(view => [view.id, view.label])]) {
        // No word of an internal Scenario id (a place name among them) reaches another site, except plain words both share.
        for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) if (word.length > 3 && !['power', 'restoration', 'offsite'].includes(word)) expect(scenarioWords.has(word)).toBe(false)
      }
    }
    expect(() => liveSurfaceListSchema.parse([first, first])).toThrow('Duplicate item')
    expect(() => liveSurfaceListSchema.parse([{ ...first, views: [first.views[0], first.views[0]] }])).toThrow('Duplicate view')
    expect(() => liveSurfaceListSchema.parse([{ ...first, item: 'Off Site' }])).toThrow()
    expect(() => liveSurfaceListSchema.parse([{ ...first, label: 'two\nlines' }])).toThrow()
    expect(() => liveSurfaceListSchema.parse([{ ...first, extra: true }])).toThrow()
  })

  test('the served list carries the neutral ids, labels and the page, and no internal id or surface', () => {
    const served = servedLiveSurfaceList(liveSurfaceItems)
    expect(served).toEqual({
      format: 'live-surfaces/1', label: 'Leitbild',
      items: liveSurfaceItems.map(item => ({ id: item.item, label: item.label, page: LIVE_SURFACE_PAGE, views: item.views.map(view => ({ id: view.id, label: view.label })) })),
    })
    expect(LIVE_SURFACE_PAGE).toBe(`/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-ext-{run}?item={item}&view={view}&theme=dark`)
    const text = JSON.stringify(served)
    for (const item of liveSurfaceItems) {
      expect(text).not.toContain(item.scenarioId)
      for (const view of item.views) expect(text).not.toContain(view.surface)
    }
    // Nor any word of a Scenario's id beyond the plain words its label shares.
    for (const word of liveSurfaceItems.flatMap(item => item.scenarioId.split('-'))) if (!['offsite', 'power', 'restoration'].includes(word)) expect(text.toLowerCase()).not.toContain(word)
    expect(text).not.toContain('scenario')
  })

  test('a screen\'s item and view map to the surface it shows, or to the sentence it shows instead', () => {
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', 'map')).toMatchObject({ kind: 'view', view: { surface: 'map:run' } })
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', null)).toMatchObject({ kind: 'view', view: { id: 'dashboard' } })
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', 'nope')).toEqual({ kind: 'refused', reason: 'Off-site power restoration has no view of this name.' })
    expect(lookUpLiveSurface(liveSurfaceItems, 'nope', 'map')).toEqual({ kind: 'refused', reason: 'Leitbild has nothing to show under this name.' })
    expect(lookUpLiveSurface(liveSurfaceItems, null, null).kind).toBe('refused')
  })
})

const fakeWorkspaces = (answer: (run: string, mayCreate: () => boolean) => Promise<string>) => {
  const calls: Array<{ workspaceId: string; run: string; scenarioId: string }> = []
  const workspaces = {
    withRuntime: async (workspaceId: string, work: (runtime: unknown) => Promise<unknown>) => await work({
      simulationRuns: {
        ensure: async (id: string, request: { scenarioId: string; mayCreate: () => boolean }) => {
          calls.push({ workspaceId, run: id, scenarioId: request.scenarioId })
          return await answer(id, request.mayCreate)
        },
      },
    }),
  } as unknown as WorldWorkspaceRuntimeRegistry
  return { workspaces, calls }
}

const post = (body: unknown, headers: Record<string, string> = {}, path = `${listPath}/ensure`) => new Request(`http://127.0.0.1:4177${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://leitbild.app', 'X-Forwarded-For': '203.0.113.7', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

describe('the external screens routes', () => {
  const screens = externalScreensFor(liveSurfaceItems, builtinScenarioDefinitions)

  test('the list is served to any site, never cached stale, and only from the reserved Workspace', async () => {
    const api = createExternalScreensApi({ workspaces: fakeWorkspaces(async () => 'existing').workspaces, screens })
    const response = (await api(new Request(`http://127.0.0.1${listPath}`), new URL(`http://127.0.0.1${listPath}`), null))!
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(await response.json()).toEqual(servedLiveSurfaceList(liveSurfaceItems))
    const other = `/api/workspaces/${newWorkspaceId()}/world/live-surfaces`
    expect((await api(new Request(`http://127.0.0.1${other}`), new URL(`http://127.0.0.1${other}`), null))!.status).toBe(404)
    expect(await api(new Request('http://127.0.0.1/api/workspaces/x/world/simulation-runs'), new URL('http://127.0.0.1/api/workspaces/x/world/simulation-runs'), null)).toBeNull()
  })

  test('ensure answers with the Run\'s state for Leitbild\'s own page, in the reserved Workspace, from the item\'s Scenario', async () => {
    const { workspaces, calls } = fakeWorkspaces(async (_run, mayCreate) => mayCreate() ? 'created' : 'existing')
    const api = createExternalScreensApi({ workspaces, screens })
    const request = post({ run, item: 'offsite-power' })
    const response = (await api(request, new URL(request.url), '127.0.0.1'))!
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ run, state: 'created' })
    expect(calls).toEqual([{ workspaceId: RESERVED_WORKSPACE.id, run, scenarioId: liveSurfaceItems[0]!.scenarioId }])
  })

  test('ensure refuses another site, a form or text body, a bad run id, an unknown item and another Workspace', async () => {
    const { workspaces, calls } = fakeWorkspaces(async () => 'existing')
    const api = createExternalScreensApi({ workspaces, screens })
    const status = async (request: Request) => (await api(request, new URL(request.url), '127.0.0.1'))!.status
    expect(await status(post({ run, item: 'offsite-power' }, { Origin: 'https://synergon.mightwork.ai' }))).toBe(403)
    expect(await status(post({ run, item: 'offsite-power' }, { Origin: 'http://localhost:4173' }))).toBe(403)
    expect(await status(new Request(`http://127.0.0.1${listPath}/ensure`, { method: 'POST', headers: { Origin: 'https://leitbild.app', 'Content-Type': 'text/plain' }, body: JSON.stringify({ run, item: 'offsite-power' }) }))).toBe(415)
    expect(await status(post({ run: 'run-123', item: 'offsite-power' }))).toBe(400)
    expect(await status(post({ run, item: 'offsite-power', extra: 1 }))).toBe(400)
    expect(await status(post('{not json'))).toBe(400)
    expect(await status(post({ run, item: 'nothing-here' }))).toBe(404)
    expect(await status(post({ run, item: 'offsite-power' }, {}, `/api/workspaces/${newWorkspaceId()}/world/live-surfaces/ensure`))).toBe(404)
    expect(await status(new Request(`http://127.0.0.1${listPath}/ensure`, { headers: { Origin: 'https://leitbild.app' } }))).toBe(405)
    expect(calls).toHaveLength(0)
  })

  test('each address may create at most SHARED_SCREENS.maxCreationsPerAddress Runs an hour; others are not held back', async () => {
    let now = 0
    const { workspaces } = fakeWorkspaces(async (_run, mayCreate) => { if (!mayCreate()) throw Object.assign(new Error('Too many'), { code: 'shared_screens_rate_limited' }); return 'created' })
    const api = createExternalScreensApi({ workspaces, screens, now: () => now })
    for (let index = 0; index < SHARED_SCREENS.maxCreationsPerAddress; index++) expect((await api(post({ run, item: 'offsite-power' }), new URL(`http://x${listPath}/ensure`), null))!.status).toBe(201)
    await expect(api(post({ run, item: 'offsite-power' }), new URL(`http://x${listPath}/ensure`), null)).rejects.toMatchObject({ code: 'shared_screens_rate_limited' })
    expect((await api(post({ run, item: 'offsite-power' }, { 'X-Forwarded-For': '198.51.100.1' }), new URL(`http://x${listPath}/ensure`), null))!.status).toBe(201)
    now = 3_600_000
    expect((await api(post({ run, item: 'offsite-power' }), new URL(`http://x${listPath}/ensure`), null))!.status).toBe(201)
  })

  test('Leitbild\'s page is told by its Origin; a loopback page counts only without a proxy in front', () => {
    const request = (headers: Record<string, string>) => new Request('http://127.0.0.1/', { method: 'POST', headers })
    expect(fromLeitbildPage(request({ Origin: 'https://leitbild.app', 'X-Forwarded-For': '203.0.113.7' }))).toBe(true)
    expect(fromLeitbildPage(request({ Origin: 'https://leitbild.ai' }))).toBe(true)
    expect(fromLeitbildPage(request({ Origin: 'http://localhost:43100' }))).toBe(true)
    expect(fromLeitbildPage(request({ Origin: 'http://127.0.0.1:43100' }))).toBe(true)
    expect(fromLeitbildPage(request({ Origin: 'http://localhost:43100', 'X-Forwarded-For': '203.0.113.7' }))).toBe(false)
    expect(fromLeitbildPage(request({}))).toBe(false)
    expect(fromLeitbildPage(request({ Origin: 'null' }))).toBe(false)
    expect(fromLeitbildPage(request({ Origin: 'https://leitbild.app.evil.example' }))).toBe(false)
    expect(clientAddressOf(request({ 'X-Forwarded-For': '10.0.0.1, 203.0.113.7' }), '127.0.0.1')).toBe('203.0.113.7')
    expect(clientAddressOf(request({}), '127.0.0.1')).toBe('127.0.0.1')
  })
})
