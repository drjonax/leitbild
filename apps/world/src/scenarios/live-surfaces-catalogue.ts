import { z } from 'zod'
import type { ScenarioDefinition } from '../core/scenarios/definition.ts'
import { builtinScenarioDefinitions } from './definitions.ts'
import featured from './featured.json'
import listed from './listed.json'
import { liveSurfaceListSchema, type LiveSurfaceItem, type LiveSurfaceView } from './live-surfaces.ts'

// How the list of external screens (live-surfaces.ts) is made from the demo catalogue, on the server only: the
// screen's page imports the small generated list (live-surfaces.generated.json), never the Scenarios. After a
// catalogue or Scenario change: `bun run scripts/live-surfaces.ts` in apps/world writes the list again; a test fails
// until it is.

const catalogueEntrySchema = z.object({ scenarioId: z.string().min(1), requiresModules: z.array(z.string()).optional() }).passthrough()

const scenarioSourceSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  roles: z.array(z.unknown()).optional(),
  view: z.object({ map: z.unknown().optional() }).passthrough().optional(),
  packs: z.array(z.object({ items: z.array(z.object({ type: z.string(), id: z.string(), label: z.string() }).passthrough()) }).passthrough()),
}).passthrough()

/** The item ids other sites already store, kept as they are. */
const KEPT_ITEM_IDS: Readonly<Record<string, string>> = { 'halden-offsite-power-restoration': 'offsite-power' }

/** Lower-case words of `text` joined by hyphens, as many whole words as fit an item id. */
const slug = (text: string): string => {
  let id = ''
  for (const word of text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    const next = id === '' ? word : `${id}-${word}`
    if (next.length > 32) break
    id = next
  }
  return id
}

/** An item's id: the one other sites store, else the words of its Scenario's title after any `place:` and before any `·`. */
const itemIdOf = (scenarioId: string, title: string): string => KEPT_ITEM_IDS[scenarioId] ?? slug(title.split(':').at(-1)!.split('·')[0]!)

const viewsOf = (scenario: z.infer<typeof scenarioSourceSchema>): Array<LiveSurfaceView> => {
  const items = scenario.packs.flatMap(pack => pack.items)
  const plants = items.filter(item => item.type === 'plant')
  const grids = items.filter(item => item.type === 'grid')
  // A plant numbered in its id is "Unit n"; another goes by its own label.
  const unit = (plant: { readonly id: string; readonly label: string }) => {
    const number = plant.id.match(/-(\d+)$/)?.[1]
    return number === undefined ? { key: slug(plant.id.slice(plant.id.indexOf(':') + 1)), name: plant.label } : { key: number, name: `Unit ${number}` }
  }
  return [
    { id: 'dashboard', label: 'Dashboard', surface: 'display:dashboard' },
    ...plants.map(plant => ({ id: `unit-${unit(plant).key}`, label: `${unit(plant).name} overview`, surface: `display:${plant.id}` })),
    ...plants.map(plant => ({ id: `procedures-${unit(plant).key}`, label: `${unit(plant).name} procedures`, surface: `procedures:${plant.id}` })),
    ...grids.map((grid, index) => grids.length === 1
      ? { id: 'grid', label: 'Grid overview', surface: `display:${grid.id}` }
      : { id: `grid-${index + 1}`, label: `Grid ${index + 1} overview`, surface: `display:${grid.id}` }),
    ...(scenario.view?.map === undefined ? [] : [{ id: 'map', label: 'Map', surface: 'map:run' }]),
  ]
}

/**
 * One item for each catalogue entry World starts on its own (an entry that requires another Module, as Planning, is
 * left out), from its bundled Scenario. Throws for an entry whose Scenario is not bundled, or declares roles: a
 * screen of it would need a role set the catalogue does not name.
 */
export const liveSurfaceItemsFor = (catalogue: ReadonlyArray<unknown>, scenarios: ReadonlyArray<{ readonly id: string }>): ReadonlyArray<LiveSurfaceItem> =>
  liveSurfaceListSchema.parse(catalogue.map(entry => catalogueEntrySchema.parse(entry)).filter(entry => entry.requiresModules === undefined).map(entry => {
    const source = scenarios.find(candidate => candidate.id === entry.scenarioId)
    if (source === undefined) throw new Error(`The catalogue's Scenario ${entry.scenarioId} is not bundled`)
    const scenario = scenarioSourceSchema.parse(source)
    if (scenario.roles !== undefined) throw new Error(`The catalogue's Scenario ${entry.scenarioId} declares roles; a screen of it would need a role set`)
    return { item: itemIdOf(scenario.id, scenario.title), label: scenario.title, scenarioId: scenario.id, views: viewsOf(scenario) }
  }))

/** The list the catalogue makes now, from the bundled Scenarios. */
export const catalogueLiveSurfaceItems = (): ReadonlyArray<LiveSurfaceItem> => liveSurfaceItemsFor([...featured, ...listed], builtinScenarioDefinitions)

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
