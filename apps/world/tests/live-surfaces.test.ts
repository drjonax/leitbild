import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE, newWorkspaceId } from '@leitbild/contracts'
import { createExternalScreensApi, externalScreensFor, fromLeitbildPage } from '../src/core/api/external-screens-api.ts'
import type { WorldWorkspaceRuntimeRegistry } from '../src/core/workspaces/runtime-registry.ts'
import { builtinFeaturedScenarioDefinitions } from '../src/scenarios/featured.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'
import { LIVE_SURFACE_PAGE, LIVE_SURFACE_RUNS, liveSurfaceItem, liveSurfaceItems, liveSurfaceListSchema, lookUpLiveSurface, servedLiveSurfaceList } from '../src/scenarios/live-surfaces.ts'
import { assertLiveSurfacesBundled, catalogueLiveSurfaceItems, liveSurfaceItemsFor } from '../src/scenarios/live-surfaces-catalogue.ts'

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

  test('the committed list is the one the catalogue makes now', () => {
    // A catalogue or Scenario change needs the list written again; the screen's page reads only the written list.
    if (!Bun.deepEquals(catalogueLiveSurfaceItems(), liveSurfaceItems)) {
      throw new Error('live-surfaces.generated.json is not the list the catalogue makes: run `bun run scripts/live-surfaces.ts` in apps/world')
    }
  })

  test('every startable Scenario of the demo catalogue is one item, in catalogue order, under a stable neutral id', () => {
    expect(liveSurfaceItems.map(item => [item.item, item.label])).toEqual([
      ['offsite-power', 'Halden: loss of offsite power'],
      ['one-line-trip-two-futures', 'Northern grid: one line trip, two futures'],
      ['medical-police-fire', 'Halden dispatch: medical, police, fire'],
      ['normal-operation', 'Halden: normal operation'],
      ['nordic-frequency-event', 'Nordic frequency event · Kvilldal trip'],
      ['supply-run', 'Supply run'],
      ['rhr-cooling-chain', 'Halden: RHR cooling chain'],
      ['cold-leg-recirculation', 'Halden: cold-leg recirculation'],
    ])
    // The views other sites' scenes already store keep their ids and surfaces.
    const offsite = liveSurfaceItems[0]!
    expect(offsite.views.map(view => view.id)).toEqual(['dashboard', 'unit-1', 'unit-2', 'unit-3', 'unit-4', 'procedures-1', 'procedures-2', 'procedures-3', 'procedures-4', 'grid', 'map'])
    expect(offsite.views.filter(view => ['dashboard', 'unit-1', 'unit-2', 'procedures-1', 'grid', 'map'].includes(view.id))).toEqual([
      { id: 'dashboard', label: 'Dashboard', surface: 'display:dashboard' },
      { id: 'unit-1', label: 'Unit 1 overview', surface: 'display:plant:halden-1' },
      { id: 'unit-2', label: 'Unit 2 overview', surface: 'display:plant:halden-2' },
      { id: 'procedures-1', label: 'Unit 1 procedures', surface: 'procedures:plant:halden-1' },
      { id: 'grid', label: 'Grid overview', surface: 'display:grid:halden-four-unit' },
      { id: 'map', label: 'Map', surface: 'map:run' },
    ])
    // A single-unit Scenario has that unit's views; a dispatch Scenario its dashboard and map; weather has none.
    expect(liveSurfaceItem(liveSurfaceItems, 'rhr-cooling-chain')!.views.map(view => view.id)).toEqual(['dashboard', 'unit-2', 'procedures-2', 'map'])
    expect(liveSurfaceItem(liveSurfaceItems, 'medical-police-fire')!.views.map(view => view.id)).toEqual(['dashboard', 'map'])
    expect(liveSurfaceItem(liveSurfaceItems, 'normal-operation')!.views.some(view => view.surface.includes('weather'))).toBe(false)
    const first = liveSurfaceItems[0]!
    expect(() => liveSurfaceListSchema.parse([first, first])).toThrow('Duplicate item')
    expect(() => liveSurfaceListSchema.parse([{ ...first, views: [first.views[0], first.views[0]] }])).toThrow('Duplicate view')
    expect(() => liveSurfaceListSchema.parse([{ ...first, item: 'Off Site' }])).toThrow()
    expect(() => liveSurfaceListSchema.parse([{ ...first, label: 'two\nlines' }])).toThrow()
    expect(() => liveSurfaceListSchema.parse([{ ...first, extra: true }])).toThrow()
  })

  test('the items are made from what each Scenario has; an entry needing another Module is left out, one without a source is refused', () => {
    const scenario = (id: string, title: string, items: ReadonlyArray<{ type: string; id: string; label: string }>, extra: Record<string, unknown> = {}) =>
      ({ id, title, view: { map: { center: [0, 0], zoom: 5 } }, packs: [{ id: 'any', items }], ...extra })
    const sources = [
      scenario('a-two-plants', 'Somewhere: two plants and two grids', [
        { type: 'plant', id: 'plant:x-3', label: 'X Unit 3' }, { type: 'plant', id: 'plant:reference', label: 'Reference plant' },
        { type: 'grid', id: 'grid:north', label: 'North' }, { type: 'grid', id: 'grid:south', label: 'South' },
        { type: 'weather', id: 'weather:rain', label: 'Rain' },
      ]),
      scenario('b-planning', 'Planning only', []),
      { ...scenario('c-no-map', 'Crème brûlée · a long title that runs on and on', []), view: {} },
    ]
    const items = liveSurfaceItemsFor([{ scenarioId: 'a-two-plants' }, { scenarioId: 'b-planning', requiresModules: ['planning'] }, { scenarioId: 'c-no-map' }], sources)
    expect(items.map(item => item.item)).toEqual(['two-plants-and-two-grids', 'creme-brulee'])
    expect(items[0]!.views.map(view => [view.id, view.label, view.surface])).toEqual([
      ['dashboard', 'Dashboard', 'display:dashboard'],
      ['unit-3', 'Unit 3 overview', 'display:plant:x-3'],
      ['unit-reference', 'Reference plant overview', 'display:plant:reference'],
      ['procedures-3', 'Unit 3 procedures', 'procedures:plant:x-3'],
      ['procedures-reference', 'Reference plant procedures', 'procedures:plant:reference'],
      ['grid-1', 'Grid 1 overview', 'display:grid:north'],
      ['grid-2', 'Grid 2 overview', 'display:grid:south'],
      ['map', 'Map', 'map:run'],
    ])
    expect(items[1]!.views.map(view => view.id)).toEqual(['dashboard'])
    expect(() => liveSurfaceItemsFor([{ scenarioId: 'missing' }], sources)).toThrow('is not bundled')
    expect(() => liveSurfaceItemsFor([{ scenarioId: 'r' }], [scenario('r', 'Roles: a game', [], { roles: [{ id: 'red' }] })])).toThrow('declares roles')
  })

  test('the served list carries the neutral ids, labels, the page and the Runs route, and no internal id or surface', () => {
    const served = servedLiveSurfaceList(liveSurfaceItems)
    expect(served).toEqual({
      format: 'live-surfaces/1', label: 'Leitbild',
      items: liveSurfaceItems.map(item => ({ id: item.item, label: item.label, page: LIVE_SURFACE_PAGE, runs: LIVE_SURFACE_RUNS, views: item.views.map(view => ({ id: view.id, label: view.label })) })),
    })
    expect(LIVE_SURFACE_PAGE).toBe(`/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-ext-{run}?item={item}&view={view}&theme=dark`)
    expect(LIVE_SURFACE_RUNS).toBe(`/api/workspaces/${RESERVED_WORKSPACE.id}/world/live-surfaces/runs`)
    const text = JSON.stringify(served)
    for (const item of liveSurfaceItems) for (const view of item.views) expect(text).not.toContain(view.surface)
    expect(text).not.toContain('scenario')
    expect(text).not.toContain('halden-')
  })

  test('a screen\'s item and view map to the surface it shows, or to the sentence it shows instead', () => {
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', 'map')).toMatchObject({ kind: 'view', view: { surface: 'map:run' } })
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', null)).toMatchObject({ kind: 'view', view: { id: 'dashboard' } })
    expect(lookUpLiveSurface(liveSurfaceItems, 'offsite-power', 'nope')).toEqual({ kind: 'refused', reason: 'Halden: loss of offsite power has no view of this name.' })
    expect(lookUpLiveSurface(liveSurfaceItems, 'nope', 'map')).toEqual({ kind: 'refused', reason: 'Leitbild has nothing to show under this name.' })
    expect(lookUpLiveSurface(liveSurfaceItems, null, null).kind).toBe('refused')
  })
})

const fakeWorkspaces = (answer: (run: string) => Promise<string>) => {
  const calls: Array<{ workspaceId: string; run: string; scenarioId: string }> = []
  const workspaces = {
    // The reserved Workspace is not loaded: the Runs route lists none and loads nothing.
    getLoaded: () => undefined,
    withRuntime: async (workspaceId: string, work: (runtime: unknown) => Promise<unknown>) => await work({
      simulationRuns: {
        ensure: async (id: string, request: { scenarioId: string }) => {
          calls.push({ workspaceId, run: id, scenarioId: request.scenarioId })
          return await answer(id)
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
    const response = (await api(new Request(`http://127.0.0.1${listPath}`), new URL(`http://127.0.0.1${listPath}`)))!
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(await response.json()).toEqual(servedLiveSurfaceList(liveSurfaceItems))
    const other = `/api/workspaces/${newWorkspaceId()}/world/live-surfaces`
    expect((await api(new Request(`http://127.0.0.1${other}`), new URL(`http://127.0.0.1${other}`)))!.status).toBe(404)
    expect(await api(new Request('http://127.0.0.1/api/workspaces/x/world/simulation-runs'), new URL('http://127.0.0.1/api/workspaces/x/world/simulation-runs'))).toBeNull()
    const runs = (await api(new Request(`http://127.0.0.1${listPath}/runs`), new URL(`http://127.0.0.1${listPath}/runs`)))!
    expect(runs.headers.get('access-control-allow-origin')).toBe('*')
    expect(await runs.json()).toEqual([])
  })

  test('ensure answers with the Run\'s state for Leitbild\'s own page, in the reserved Workspace, from the item\'s Scenario', async () => {
    const { workspaces, calls } = fakeWorkspaces(async () => 'created')
    const api = createExternalScreensApi({ workspaces, screens })
    const request = post({ run, item: 'offsite-power' })
    const response = (await api(request, new URL(request.url)))!
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ run, state: 'created' })
    expect(calls).toEqual([{ workspaceId: RESERVED_WORKSPACE.id, run, scenarioId: liveSurfaceItems[0]!.scenarioId }])
  })

  test('ensure refuses another site, a form or text body, a bad run id, an unknown item and another Workspace', async () => {
    const { workspaces, calls } = fakeWorkspaces(async () => 'existing')
    const api = createExternalScreensApi({ workspaces, screens })
    const status = async (request: Request) => (await api(request, new URL(request.url)))!.status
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
  })
})
