import { RESERVED_WORKSPACE, workspaceSurfaceStringSchema } from '@leitbild/contracts'
import { z } from 'zod'
import type { ScenarioDefinition } from '../core/scenarios/definition.ts'
import source from './live-surfaces.json'

// The curated list of what other sites may show on their screens
// (live-surfaces.json), most important first. Each item names a bundled
// Scenario and the views a screen can take, each one of World's surfaces
// (ui/surface-route.ts). Other sites see only the neutral item and view ids
// and labels: GET /api/workspaces/<reserved>/world/live-surfaces serves
// `servedLiveSurfaceList`, without the Scenario ids and surface strings.
// The Run page maps an item and view back to a Scenario and a surface here.

export const LIVE_SURFACES_FORMAT = 'live-surfaces/1'

/** Where a screen of an item shows one view: `{run}` is the name the other site derived, `{item}` and `{view}` the neutral ids. */
export const LIVE_SURFACE_PAGE = `/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-ext-{run}?item={item}&view={view}&theme=dark`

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

/** The bundled list, validated when first imported. */
export const liveSurfaceItems: ReadonlyArray<LiveSurfaceItem> = liveSurfaceListSchema.parse(source)

export interface ServedLiveSurfaceList {
  readonly format: typeof LIVE_SURFACES_FORMAT
  readonly label: string
  readonly items: ReadonlyArray<{ readonly id: string; readonly label: string; readonly page: string; readonly views: ReadonlyArray<{ readonly id: string; readonly label: string }> }>
}

/** What other sites read: neutral ids, labels and the page template; no Scenario id, surface or role. */
export const servedLiveSurfaceList = (items: ReadonlyArray<LiveSurfaceItem>): ServedLiveSurfaceList => ({
  format: LIVE_SURFACES_FORMAT,
  label: 'Leitbild',
  items: items.map(item => ({ id: item.item, label: item.label, page: LIVE_SURFACE_PAGE, views: item.views.map(view => ({ id: view.id, label: view.label })) })),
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

/**
 * Every item names a bundled Scenario, and every view a surface that
 * Scenario has: its map, the dashboard, or a display or procedures of one of
 * its items. Throws with what is wrong.
 */
export const assertLiveSurfacesBundled = (items: ReadonlyArray<LiveSurfaceItem>, scenarios: ReadonlyArray<ScenarioDefinition>): void => {
  for (const item of items) {
    const scenario = scenarios.find(candidate => candidate.id === item.scenarioId)
    if (scenario === undefined) throw new Error(`Live surface item ${item.item} names a Scenario that is not bundled: ${item.scenarioId}`)
    const objectIds = new Set(scenario.packs.flatMap(pack => pack.items.map(entry => String(entry.id))))
    for (const view of item.views) {
      if (view.surface === 'map:run') {
        if (scenario.view.map === undefined) throw new Error(`Live surface ${item.item}/${view.id}: the Scenario has no map`)
        continue
      }
      if (view.surface === 'display:dashboard') continue
      const colon = view.surface.indexOf(':')
      const kind = view.surface.slice(0, colon)
      const objectId = view.surface.slice(colon + 1)
      if (kind !== 'display' && kind !== 'procedures') throw new Error(`Live surface ${item.item}/${view.id}: ${view.surface} is no World surface`)
      if (!objectIds.has(objectId)) throw new Error(`Live surface ${item.item}/${view.id}: the Scenario has no item ${objectId}`)
    }
  }
}
