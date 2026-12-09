import { RESERVED_WORKSPACE, workspaceIdSchema } from '@leitbild/contracts'
import { definitionRevisionIdFor } from '@leitbild/module-runtime'
import { z } from 'zod'
import { assertLiveSurfacesBundled } from '../../scenarios/live-surfaces-catalogue.ts'
import { liveSurfaceItem, servedLiveSurfaceList, type LiveSurfaceItem } from '../../scenarios/live-surfaces.ts'
import { EXTERNAL_RUN_ID_PATTERN } from '../external-screens.ts'
import { simulationRunIdSchema, simulationTimeAt } from '../model/index.ts'
import { scenarioDefinitionSchema, type ScenarioDefinition } from '../scenarios/definition.ts'
import { scenarioRevisionIdSchema, type ScenarioRevisionId } from '../scenarios/library.ts'
import type { SimulationRunRegistry } from '../simulation-runs/registry.ts'
import type { WorldWorkspaceRuntimeRegistry } from '../workspaces/runtime-registry.ts'
import { apiError, json } from './responses.ts'

// The three routes other sites' screens use, all in the reserved Workspace:
//   GET  /api/workspaces/<reserved>/world/live-surfaces          the curated list, for any site
//   GET  /api/workspaces/<reserved>/world/live-surfaces/runs     the Runs a screen may join now, for any site
//   POST /api/workspaces/<reserved>/world/live-surfaces/ensure   a screen's own page makes its Run ready
// The last is Leitbild's own: only its pages may call it (Origin), with JSON
// (so another site's form or text/plain request cannot). It never replaces a
// Run of another item under the same name: it refuses (409).

/** The origins of Leitbild's public pages; a page on a loopback origin counts only when no proxy forwarded the request. */
export const LEITBILD_PUBLIC_ORIGINS: ReadonlyArray<string> = ['https://leitbild.app', 'https://leitbild.ai']

export interface ExternalScreens {
  readonly items: ReadonlyArray<LiveSurfaceItem>
  /** The bundled revision each item's Runs are made from. */
  readonly revisions: ReadonlyMap<string, ScenarioRevisionId>
}

/** The list checked against the bundled Scenarios as published, with the revision every Workspace seeds for each. */
export const externalScreensFor = (items: ReadonlyArray<LiveSurfaceItem>, scenarios: ReadonlyArray<ScenarioDefinition>): ExternalScreens => {
  assertLiveSurfacesBundled(items, scenarios)
  return {
    items,
    revisions: new Map(items.map(item => [item.item, scenarioRevisionIdSchema.parse(definitionRevisionIdFor(scenarioDefinitionSchema, scenarios.find(scenario => scenario.id === item.scenarioId)!))])),
  }
}

const ensureInputSchema = z.object({
  run: z.string().regex(EXTERNAL_RUN_ID_PATTERN, 'run must be run-ext- and 26 base32 characters'),
  item: z.string().min(1).max(32),
}).strict()

const loopbackOrigin = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/

/** Whether a request comes from one of Leitbild's own pages. */
export const fromLeitbildPage = (request: Request): boolean => {
  const origin = request.headers.get('origin')
  if (origin === null) return false
  if (LEITBILD_PUBLIC_ORIGINS.includes(origin)) return true
  // A local stack has no proxy in front: there the page's own loopback origin is Leitbild's.
  return request.headers.get('x-forwarded-for') === null && loopbackOrigin.test(origin)
}

/** A Run a screen may join, as GET …/live-surfaces/runs serves it. */
export interface JoinableRun {
  /** The name a screen's page address takes (`{run}` of the item's page), without `run-ext-`. */
  readonly name: string
  readonly item: string
  /** When the Run was made. */
  readonly started: string
  /** Its simulation time now. */
  readonly clock: string
  /** Held: none of its screens is in sight, so it stands until one is. Paused: a person paused it. */
  readonly state: 'playing' | 'held' | 'paused'
  /** Live connections to it now, in sight or not: the screens of one browser may share one. */
  readonly watchers: number
}

const EXTERNAL_RUN_PREFIX = 'run-ext-'

/** The loaded external Runs of an item, oldest first; a Run still starting, failed, or of no item is not one to join. */
export const joinableRuns = async (runs: SimulationRunRegistry, items: ReadonlyArray<LiveSurfaceItem>): Promise<ReadonlyArray<JoinableRun>> => {
  const itemOf = new Map(items.map(item => [item.scenarioId, item.item]))
  const joinable: JoinableRun[] = []
  for (const runtime of runs.list()) {
    if (!EXTERNAL_RUN_ID_PATTERN.test(runtime.id) || runtime.failure() !== null) continue
    const summary = await runs.summary(runtime.id)
    const item = summary.scenarioId === null ? undefined : itemOf.get(summary.scenarioId)
    if (item === undefined || summary.createdAt === null || summary.clock === null) continue
    joinable.push({
      name: runtime.id.slice(EXTERNAL_RUN_PREFIX.length),
      item,
      started: summary.createdAt,
      clock: simulationTimeAt(summary.clock),
      state: summary.clock.unwatched === true ? 'held' : summary.clock.paused ? 'paused' : 'playing',
      watchers: runs.leaseSummary(runtime.id).leasesByKind.realtime,
    })
  }
  return joinable.sort((left, right) => left.started.localeCompare(right.started) || left.name.localeCompare(right.name))
}

const listPath = /^\/api\/workspaces\/([^/]+)\/world\/live-surfaces(\/ensure|\/runs)?$/

export const createExternalScreensApi = (config: {
  readonly workspaces: WorldWorkspaceRuntimeRegistry
  readonly screens: ExternalScreens
}) => {
  const served = JSON.stringify(servedLiveSurfaceList(config.screens.items))

  return async (request: Request, url: URL): Promise<Response | null> => {
    const match = url.pathname.match(listPath)
    if (!match) return null
    const workspaceId = workspaceIdSchema.safeParse(decodeURIComponent(match[1] ?? ''))
    if (!workspaceId.success || workspaceId.data !== RESERVED_WORKSPACE.id) {
      return apiError(404, 'live_surfaces_not_here', `Screens of other sites are shown only from the ${RESERVED_WORKSPACE.name} Workspace`)
    }
    if (match[2] === undefined) {
      if (request.method !== 'GET') return apiError(405, 'method_not_allowed', 'The list is read with GET')
      return new Response(served, { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' } })
    }
    if (match[2] === '/runs') {
      if (request.method !== 'GET') return apiError(405, 'method_not_allowed', 'The Runs are read with GET')
      // Read from the Workspace as it is: asking for its Runs loads neither it nor any Run.
      const runs = config.workspaces.getLoaded(RESERVED_WORKSPACE.id)?.simulationRuns
      const joinable = runs === undefined ? [] : await joinableRuns(runs, config.screens.items)
      return new Response(JSON.stringify(joinable), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
    }
    if (request.method !== 'POST') return apiError(405, 'method_not_allowed', 'A screen ensures its Run with POST')
    if (!fromLeitbildPage(request)) return apiError(403, 'origin_refused', 'Only a Leitbild page may ensure a Run')
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return apiError(415, 'unsupported_media_type', 'Send JSON')
    let input
    try { input = ensureInputSchema.parse(await request.json()) } catch (error) {
      return apiError(400, 'invalid_request', error instanceof z.ZodError ? error.issues.map(issue => issue.message).join('; ') : 'Request body must be valid JSON')
    }
    const item = liveSurfaceItem(config.screens.items, input.item)
    if (item === null) return apiError(404, 'unknown_item', 'Leitbild has nothing to show under this name.')
    const state = await config.workspaces.withRuntime(RESERVED_WORKSPACE.id, async runtime => await runtime.simulationRuns.ensure(simulationRunIdSchema.parse(input.run), {
      scenarioId: item.scenarioId,
      scenarioRevisionId: config.screens.revisions.get(item.item)!,
    }))
    return json({ run: input.run, state }, { status: state === 'created' || state === 'recreated' ? 201 : 200 })
  }
}
