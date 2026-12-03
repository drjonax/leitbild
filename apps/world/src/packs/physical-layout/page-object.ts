import { z } from 'zod'
import type { OperationalObject } from '../../core/model/index.ts'
import { physicalOverviewFootprintSchema, physicalSceneLevelSchema, physicalSceneViewDefaultsSchema } from '../../core/packs/scene.ts'
import { physicalSourceSchema } from './native/drafting/source.ts'
import { explorerBuildingFootprints } from './explorer-footprints.ts'
import { physicalInspectionFeatureMetres } from './inspection-feature.ts'
import { physicalLayoutDataSchema, physicalLayoutDataShape, isCurrentPhysicalDesign, physicalLayoutPackId } from './model.ts'
import { physicalLayoutViewDefaults } from './view-defaults.ts'

/**
 * What a Run page's reads carry of a layout: its retained pins, placement and
 * presentation, and in place of the retained source, bindings, coverage
 * evidence and unplaced owner subjects (most of a Run's first read) the few
 * values the map's description derives from the source. Loading the scene
 * reads the retained object itself.
 */
export const physicalLayoutPageDataSchema = physicalLayoutDataShape.omit({ source: true, bindings: true, coverageEvidence: true }).extend({
  /** The subjects the layout represents; the unplaced rest of the owner (a whole Grid for a campus) stays with the Run. */
  coverage: physicalLayoutDataShape.shape.coverage.pick({ representedSubjectIds: true }),
  overview: z.object({
    sourceId: physicalSourceSchema.shape.id,
    /** The source's levels with absolute cut heights, as the descriptor states them. */
    levels: z.array(physicalSceneLevelSchema),
    /** Building outlines in scene-local metres, north axis already applied. */
    footprints: z.array(physicalOverviewFootprintSchema),
    inspectionFeatureMetres: z.number().finite().positive().optional(),
    viewDefaults: physicalSceneViewDefaultsSchema,
    sourceDependencies: z.array(z.object({ role: z.string().min(1).max(200), sourceId: z.string().min(1).max(200), physicalSourceDigest: z.string().regex(/^[a-f0-9]{64}$/), physicalShapeDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()),
  }).strict(),
}).strict().superRefine((data, context) => {
  if (!isCurrentPhysicalDesign(data.design)) context.addIssue({ code: 'custom', message: `Unsupported physical Design Revision: ${data.design.id}/${data.design.revision}` })
  const layers = new Set(data.presentation.layers.map(layer => layer.id))
  if (data.overview.viewDefaults.visibleLayerIds.some(id => !layers.has(id))) context.addIssue({ code: 'custom', message: 'Initial physical view refers to an undeclared source layer' })
})
export type PhysicalLayoutPageData = z.infer<typeof physicalLayoutPageDataSchema>

const pages = new WeakMap<OperationalObject, OperationalObject>()

/** The page form of a retained layout object. The retained object is validated in full first. */
export const physicalLayoutPageObject = (object: OperationalObject): OperationalObject => {
  if (object.packId !== physicalLayoutPackId) throw new Error(`Not a physical layout object: ${object.id}`)
  const cached = pages.get(object)
  if (cached !== undefined) return cached
  const { source, bindings: _bindings, coverageEvidence: _evidence, coverage, ...retained } = physicalLayoutDataSchema.parse(object.packData)
  const authored = explorerBuildingFootprints(source)
  const footprints = source.northAxis === 'negative-y'
    ? authored.map(footprint => ({ ...footprint, ring: footprint.ring.map(([x, y]): [number, number] => [x, -y]) })) : authored
  const inspectionFeatureMetres = physicalInspectionFeatureMetres(source)
  const packData = physicalLayoutPageDataSchema.parse({ ...retained, coverage: { representedSubjectIds: coverage.representedSubjectIds }, overview: {
    sourceId: source.id,
    levels: source.levels.map(level => ({ ...level, cutHeight: level.elevation + level.cutHeight })),
    footprints,
    ...(inspectionFeatureMetres === undefined ? {} : { inspectionFeatureMetres }),
    viewDefaults: physicalLayoutViewDefaults(source, retained.presentation.layers),
    sourceDependencies: source.sourceDependencies ?? [],
  } })
  const page = { ...object, packData }
  pages.set(object, page)
  return page
}

/** Every layout among `objects` in its page form; other objects as they are. */
export const physicalLayoutPageObjects = (objects: ReadonlyArray<OperationalObject>): ReadonlyArray<OperationalObject> =>
  objects.map(object => object.packId === physicalLayoutPackId ? physicalLayoutPageObject(object) : object)
