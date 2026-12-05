import { RESERVED_WORKSPACE, workspaceSurfaceStringSchema } from '@leitbild/contracts'
import { z } from 'zod'
import generated from './live-surfaces.generated.json'

// What other sites may show on their screens: every Scenario of the demo catalogue (featured.json, then listed.json)
// that World starts on its own, one item each, in catalogue order (made by live-surfaces-catalogue.ts on the server;
// the screen's page imports only this file and the generated list). Each item has the views its Scenario has, each one
// of World's surfaces (ui/surface-route.ts): the dashboard, each plant unit's display and procedures, each grid's
// display, and the map. Other sites see only the neutral item and view ids and labels:
// GET /api/workspaces/<reserved>/world/live-surfaces serves `servedLiveSurfaceList`, without the Scenario ids and
// surface strings. The Run page maps an item and view back to a Scenario and a surface here.

export const LIVE_SURFACES_FORMAT = 'live-surfaces/1'

/** Where a screen of an item shows one view: `{run}` is the name the other site derived, `{item}` and `{view}` the neutral ids. */
export const LIVE_SURFACE_PAGE = `/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-ext-{run}?item={item}&view={view}&theme=dark`

/** The Runs of every item a screen may join now (core/api/external-screens-api.ts). */
export const LIVE_SURFACE_RUNS = `/api/workspaces/${RESERVED_WORKSPACE.id}/world/live-surfaces/runs`

const oneLine = (most: number) => z.string().min(1).max(most).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/, 'One line of text')
const itemIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
const viewIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/)

const liveSurfaceViewSchema = z.object({
  id: viewIdSchema,
  label: oneLine(80),
  surface: workspaceSurfaceStringSchema,
}).strict()

const liveSurfaceItemSchema = z.object({
  item: itemIdSchema,
  label: oneLine(80),
  scenarioId: z.string().min(1).max(128),
  /** The role set a screen of a Scenario that declares roles plays; absent for a Scenario without roles. */
  roles: z.array(z.string().min(1).max(128)).min(1).max(16).optional(),
  views: z.array(liveSurfaceViewSchema).min(1).max(32),
}).strict()

export const liveSurfaceListSchema = z.array(liveSurfaceItemSchema).min(1).max(64).superRefine((items, context) => {
  const ids = new Set<string>()
  for (const [index, item] of items.entries()) {
    if (ids.has(item.item)) context.addIssue({ code: 'custom', path: [index, 'item'], message: `Duplicate item: ${item.item}` })
    ids.add(item.item)
    const views = new Set<string>()
    for (const [viewIndex, view] of item.views.entries()) {
      if (views.has(view.id)) context.addIssue({ code: 'custom', path: [index, 'views', viewIndex, 'id'], message: `Duplicate view: ${view.id}` })
      views.add(view.id)
    }
  }
})

export type LiveSurfaceItem = z.infer<typeof liveSurfaceItemSchema>
export type LiveSurfaceView = z.infer<typeof liveSurfaceViewSchema>

/** The list (live-surfaces.generated.json, written by scripts/live-surfaces.ts from the catalogue), validated when first imported. */
export const liveSurfaceItems: ReadonlyArray<LiveSurfaceItem> = liveSurfaceListSchema.parse(generated)

export interface ServedLiveSurfaceList {
  readonly format: typeof LIVE_SURFACES_FORMAT
  readonly label: string
  readonly items: ReadonlyArray<{ readonly id: string; readonly label: string; readonly page: string; readonly runs: string; readonly views: ReadonlyArray<{ readonly id: string; readonly label: string }> }>
}

/** What other sites read: neutral ids, labels, the page template and where the Runs to join are; no Scenario id, surface or role. */
export const servedLiveSurfaceList = (items: ReadonlyArray<LiveSurfaceItem>): ServedLiveSurfaceList => ({
  format: LIVE_SURFACES_FORMAT,
  label: 'Leitbild',
  items: items.map(item => ({ id: item.item, label: item.label, page: LIVE_SURFACE_PAGE, runs: LIVE_SURFACE_RUNS, views: item.views.map(view => ({ id: view.id, label: view.label })) })),
})

export const liveSurfaceItem = (items: ReadonlyArray<LiveSurfaceItem>, id: string): LiveSurfaceItem | null =>
  items.find(item => item.item === id) ?? null

/** The item and view a screen's address names, or the sentence the screen shows instead. */
export type LiveSurfaceLookup =
  | { readonly kind: 'view'; readonly item: LiveSurfaceItem; readonly view: LiveSurfaceView }
  | { readonly kind: 'refused'; readonly reason: string }

export const lookUpLiveSurface = (items: ReadonlyArray<LiveSurfaceItem>, itemId: string | null, viewId: string | null): LiveSurfaceLookup => {
  const item = itemId === null ? null : liveSurfaceItem(items, itemId)
  if (item === null) return { kind: 'refused', reason: 'Leitbild has nothing to show under this name.' }
  const view = viewId === null ? item.views[0]! : item.views.find(candidate => candidate.id === viewId)
  if (view === undefined) return { kind: 'refused', reason: `${item.label} has no view of this name.` }
  return { kind: 'view', item, view }
}

