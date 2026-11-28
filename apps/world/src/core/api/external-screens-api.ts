import { RESERVED_WORKSPACE, workspaceIdSchema } from '@leitbild/contracts'
import { definitionRevisionIdFor } from '@leitbild/module-runtime'
import { z } from 'zod'
import { assertLiveSurfacesBundled, liveSurfaceItem, servedLiveSurfaceList, type LiveSurfaceItem } from '../../scenarios/live-surfaces.ts'
import { EXTERNAL_RUN_ID_PATTERN } from '../external-screens.ts'
import { simulationRunIdSchema } from '../model/index.ts'
import { scenarioDefinitionSchema, type ScenarioDefinition } from '../scenarios/definition.ts'
import { scenarioRevisionIdSchema, type ScenarioRevisionId } from '../scenarios/library.ts'
import { createSlidingLimiter, SHARED_SCREENS } from '../simulation-runs/shared-screens.ts'
import type { WorldWorkspaceRuntimeRegistry } from '../workspaces/runtime-registry.ts'
import { apiError, json } from './responses.ts'

// The two routes other sites' screens use, both in the reserved Workspace:
//   GET  /api/workspaces/<reserved>/world/live-surfaces          the curated list, for any site
//   POST /api/workspaces/<reserved>/world/live-surfaces/ensure   a screen's own page makes its Run ready
// The second is Leitbild's own: only its pages may call it (Origin), with JSON
// (so another site's form or text/plain request cannot), and each client
// address may create at most SHARED_SCREENS.maxCreationsPerAddress Runs an hour.

/** The origins of Leitbild's public pages; a page on a loopback origin counts only when no proxy forwarded the request. */
export const LEITBILD_PUBLIC_ORIGINS: ReadonlyArray<string> = ['https://leitbild.app', 'https://leitbild.ai']

export interface ExternalScreens {
  readonly items: ReadonlyArray<LiveSurfaceItem>
  /** The bundled revision each item's Runs are made from. */
  readonly revisions: ReadonlyMap<string, ScenarioRevisionId>
}

/** The list checked against the bundled Scenarios, with the revision every Workspace seeds for each. */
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

/** The address a request came from: the one Caddy appended last, else the socket's. */
export const clientAddressOf = (request: Request, socketAddress: string | null): string => {
  const forwarded = request.headers.get('x-forwarded-for')
  const last = forwarded?.split(',').at(-1)?.trim()
  return last !== undefined && last !== '' ? last : socketAddress ?? 'unknown'
}

const listPath = /^\/api\/workspaces\/([^/]+)\/world\/live-surfaces(\/ensure)?$/

export const createExternalScreensApi = (config: {
  readonly workspaces: WorldWorkspaceRuntimeRegistry
  readonly screens: ExternalScreens
  readonly now?: () => number
}) => {
  const creations = createSlidingLimiter({ limit: SHARED_SCREENS.maxCreationsPerAddress, windowMs: SHARED_SCREENS.creationWindowMs, ...(config.now === undefined ? {} : { now: config.now }) })
  const served = JSON.stringify(servedLiveSurfaceList(config.screens.items))

  return async (request: Request, url: URL, socketAddress: string | null): Promise<Response | null> => {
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
    if (request.method !== 'POST') return apiError(405, 'method_not_allowed', 'A screen ensures its Run with POST')
    if (!fromLeitbildPage(request)) return apiError(403, 'origin_refused', 'Only a Leitbild page may ensure a Run')
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return apiError(415, 'unsupported_media_type', 'Send JSON')
    let input
    try { input = ensureInputSchema.parse(await request.json()) } catch (error) {
      return apiError(400, 'invalid_request', error instanceof z.ZodError ? error.issues.map(issue => issue.message).join('; ') : 'Request body must be valid JSON')
    }
    const item = liveSurfaceItem(config.screens.items, input.item)
    if (item === null) return apiError(404, 'unknown_item', 'Leitbild has nothing to show under this name.')
    const address = clientAddressOf(request, socketAddress)
    const state = await config.workspaces.withRuntime(RESERVED_WORKSPACE.id, async runtime => await runtime.simulationRuns.ensure(simulationRunIdSchema.parse(input.run), {
      scenarioId: item.scenarioId,
      scenarioRevisionId: config.screens.revisions.get(item.item)!,
      mayCreate: () => creations.take(address),
    }))
    return json({ run: input.run, state }, { status: state === 'created' || state === 'recreated' ? 201 : 200 })
  }
}
