import { z } from 'zod'
import { physicalPlanDrawingSchema } from './plan-drawing.ts'
export type { PhysicalPlanPrimitive, PhysicalPlanDrawing } from './plan-drawing.ts'

const vector3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])
const coordinatesSchema = z.union([
  z.array(z.number().finite()).max(6_000_000),
  z.instanceof(Float64Array).superRefine((values, context) => {
    if (values.length > 6_000_000) context.addIssue({ code: 'custom', message: 'Coordinate buffer exceeds the delivery budget' })
    if (!values.every(Number.isFinite)) context.addIssue({ code: 'custom', message: 'Coordinates must be finite' })
  }),
])
const indicesSchema = (maximum: number) => z.union([
  z.array(z.number().int().nonnegative()).max(maximum),
  z.instanceof(Uint32Array).refine(values => values.length <= maximum, 'Index buffer exceeds the delivery budget'),
])
const identifierSchema = z.string().min(1).max(200)

const planAnnotationMembership = {
  id: identifierSchema,
  levelIds: z.array(identifierSchema).min(1),
  scopeIds: z.array(identifierSchema).min(1),
  occurrenceId: identifierSchema.optional(),
  layerId: identifierSchema.optional(),
}
/** Authored 2D drafting presentation, separate from physical solids and live state. */
export const physicalPlanAnnotationSchema = z.discriminatedUnion('kind', [
  z.object({ ...planAnnotationMembership, kind: z.literal('label'), role: z.enum(['space', 'equipment', 'note']), text: z.string().min(1).max(1000), anchor: vector3Schema, rotation: z.number().finite() }).strict(),
  z.object({ ...planAnnotationMembership, kind: z.literal('dimension'), from: vector3Schema, to: vector3Schema, offset: vector3Schema, unit: z.literal('m') }).strict()
    .refine(value => value.from.some((coordinate, axis) => coordinate !== value.to[axis]), 'Dimension witnesses must be distinct'),
  z.object({ ...planAnnotationMembership, kind: z.literal('hatch'), role: z.enum(['laydown', 'access', 'withdrawal']), outline: z.array(vector3Schema).min(4), label: z.string().min(1).max(1000), basis: z.literal('illustrative') }).strict()
    .superRefine((value, context) => {
      const first = value.outline[0]!, last = value.outline.at(-1)!
      if (!first.every((coordinate, axis) => coordinate === last[axis])) context.addIssue({ code: 'custom', message: 'Plan hatch polygon must be closed' })
      if (value.outline.some(point => point[2] !== first[2])) context.addIssue({ code: 'custom', message: 'Plan hatch polygon must lie in one XY plane' })
      const area = value.outline.slice(0, -1).reduce((sum, point, index) => { const next = value.outline[index + 1]!; return sum + point[0] * next[1] - next[0] * point[1] }, 0)
      if (area === 0) context.addIssue({ code: 'custom', message: 'Plan hatch polygon must enclose an area' })
    }),
])
export type PhysicalPlanAnnotation = z.infer<typeof physicalPlanAnnotationSchema>

export const physicalSceneBoundsSchema = z.object({ min: vector3Schema, max: vector3Schema }).strict()
  .refine(({ min, max }) => min.every((value, index) => value <= max[index]!), 'Bounds must be ordered')

export const physicalSceneLevelSchema = z.object({
  id: identifierSchema,
  label: z.string().min(1).max(200),
  elevation: z.number().finite(),
  /** Absolute local Z of the inspection cut, in metres. */
  cutHeight: z.number().finite(),
}).strict().refine(level => level.cutHeight > level.elevation, 'A level cut must be above its floor')

const physicalFeatureStrokeSchema = z.object({
  positions: coordinatesSchema,
  material: identifierSchema.optional(),
}).strict().refine(line => line.positions.length % 6 === 0, 'Feature strokes must contain xyz segment pairs')

/** Source-derived navigation structure, independent of runtime ownership. */
export const physicalSceneScopeSchema = z.object({
  id: identifierSchema,
  label: z.string().min(1).max(300),
  kind: z.enum(['site', 'unit', 'building', 'space', 'assembly', 'area']),
  parentId: identifierSchema.optional(),
  bounds: physicalSceneBoundsSchema,
  levelIds: z.array(identifierSchema),
  /** Composite inspection area; members retain their physical hierarchy. */
  members: z.array(identifierSchema).min(1).optional(),
  /** Preferred Home orientation relative to local north; target is scene-local metres. */
  inspectionView: z.object({ bearing: z.number().finite(), pitch: z.number().finite().min(0).lt(90), target: vector3Schema.optional() }).strict().optional(),
  /** Floor-specific Home intent; all-floors and unspecified floors use inspectionView. */
  levelInspectionViews: z.array(z.object({ levelId: identifierSchema, view: z.object({ bearing: z.number().finite(), pitch: z.number().finite().min(0).lt(90), target: vector3Schema.optional() }).strict() }).strict()).optional(),
}).strict()

export const physicalSceneObjectSchema = z.object({
  id: identifierSchema,
  label: z.string().min(1).max(300),
  kind: identifierSchema,
  levelId: identifierSchema,
  /** Local right-handed coordinates: X east, Y north, Z up, in metres. */
  positions: coordinatesSchema,
  indices: indicesSchema(6_000_000).optional(),
  normals: coordinatesSchema.optional(),
  subjectIds: z.array(identifierSchema).max(256),
  /** Palette roles, resolved from the active display's tokens. Never literal colours. */
  material: identifierSchema.optional(),
  materials: z.array(identifierSchema).min(1).max(32).optional(),
  materialIndices: indicesSchema(2_000_000).optional(),
  /** Physical membership and vertical applicability, not a duplicated occurrence per floor. */
  scopeIds: z.array(identifierSchema).optional(),
  levelIds: z.array(identifierSchema).optional(),
  /** Actual authored floor volumes; a high bay need not end at another building's level. */
  inspectionLevels: z.array(z.object({ levelId: identifierSchema, low: z.number().finite(), high: z.number().finite() }).strict().refine(value => value.high > value.low, 'An inspection floor volume must have positive height')).min(1).optional(),
  bounds: physicalSceneBoundsSchema.optional(),
  /** Intentional 3D illustration features; section contours are derived separately. */
  featureLines: z.array(physicalFeatureStrokeSchema).optional(),
  edgePolicy: z.enum(['authored', 'crease', 'none']).optional(),
  /** Named representation layer, separate from operational status or source disposition. */
  layerId: identifierSchema.optional(),
  /** Architectural section versus whole-object projection, independent of 3D geometry. */
  planDisplay: z.enum(['section', 'projection']).optional(),
  /** Spatial traces can be displayed only inside a selected scope envelope.
   * Whole-site source geometry and graph identity remain unchanged. */
  clipToScope: z.literal(true).optional(),
  spatialPath: z.object({ points: z.array(vector3Schema).min(2), radius: z.number().finite().positive() }).strict().optional(),
  /** Authored outward unit normal of an enclosure boundary, for view-only cutaway. */
  inspectionBoundary: z.object({ outward: z.tuple([z.number().finite(), z.number().finite(), z.literal(0)]) }).strict()
    .refine(value => Math.abs(Math.hypot(...value.outward) - 1) <= Number.EPSILON * 8, 'An inspection boundary requires a unit outward normal').optional(),
  /** Complete authored 2D stroke representation; xyz pairs are independent segments.
   * When present it replaces 3D feature strokes in Plan, rather than adding them again. */
  planLines: z.array(z.object({ positions: coordinatesSchema, material: identifierSchema.optional() }).strict()).max(1000).optional(),
}).strict().superRefine((object, context) => {
  const issue = (message: string): void => context.addIssue({ code: 'custom', message })
  if (object.positions.length % 3) issue('Positions must contain xyz vertices')
  const vertices = object.positions.length / 3
  if (object.indices) {
    if (object.indices.length % 3 || object.indices.some(index => index >= vertices)) issue('Indices must address complete triangles')
  } else if (vertices % 3) issue('Unindexed geometry must contain complete triangles')
  if (object.normals && object.normals.length !== object.positions.length) issue('Normals must match positions')
  if (object.materialIndices && (!object.materials || object.materialIndices.length !== vertices || object.materialIndices.some(index => index >= object.materials!.length))) issue('Material indices must address one palette role per vertex')
  for (const line of object.planLines ?? []) if (line.positions.length % 6) issue('Plan lines must contain xyz segment pairs')
  if (object.clipToScope && !object.spatialPath) issue('A scoped spatial trace requires its actual source path')
})

/** Immutable delivery geometry; state is read separately from the owning Run. */
export const packPhysicalSceneSchema = z.object({
  id: identifierSchema,
  revision: identifierSchema,
  targetObjectId: identifierSchema,
  anchor: z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-85).max(85)]),
  /** Clockwise geographic bearing of local north, in degrees. */
  bearing: z.number().finite(),
  bounds: physicalSceneBoundsSchema,
  levels: z.array(physicalSceneLevelSchema).min(1).max(128),
  scopes: z.array(physicalSceneScopeSchema).optional(),
  layers: z.array(z.object({ id: identifierSchema, label: z.string().min(1).max(200), defaultVisible: z.boolean() }).strict()).optional(),
  /** Authored placement grouping; a reusable geometry template has no site owner. */
  group: z.object({ id: identifierSchema, label: z.string().min(1).max(300) }).strict().optional(),
  objects: z.array(physicalSceneObjectSchema).max(20_000),
  planAnnotations: z.array(physicalPlanAnnotationSchema).optional(),
  /** Complete architectural Plan presentation; its extents are not physical bounds. */
  planDrawing: physicalPlanDrawingSchema.optional(),
}).strict().superRefine((scene, context) => {
  const issue = (message: string): void => context.addIssue({ code: 'custom', message })
  const levelIds = new Set(scene.levels.map(level => level.id))
  const scopes = new Map((scene.scopes ?? []).map(scope => [scope.id, scope]))
  const layers = new Set((scene.layers ?? []).map(layer => layer.id))
  if (layers.size !== (scene.layers?.length ?? 0)) issue('Physical representation layer IDs must be unique')
  if (scopes.size !== (scene.scopes?.length ?? 0)) issue('Scope IDs must be unique')
  for (const scope of scopes.values()) {
    if (new Set(scope.levelIds).size !== scope.levelIds.length || scope.levelIds.some(id => !levelIds.has(id))) issue(`Invalid scope levels: ${scope.id}`)
    const views = scope.levelInspectionViews ?? []
    if (new Set(views.map(value => value.levelId)).size !== views.length || views.some(value => !scope.levelIds.includes(value.levelId))) issue(`Invalid scope floor inspection views: ${scope.id}`)
    if (scope.kind === 'area') {
      const members = scope.members?.map(id => scopes.get(id)) ?? []
      if (!members.length || new Set(scope.members).size !== members.length || members.some(member => !member || member.kind === 'area' || member.id === scope.id)) issue(`Invalid inspection area members: ${scope.id}`)
      else {
        const unionLevels = new Set(members.flatMap(member => member!.levelIds))
        if (unionLevels.size !== scope.levelIds.length || scope.levelIds.some(id => !unionLevels.has(id))) issue(`Inspection area must derive its levels from its members: ${scope.id}`)
        if ([0, 1, 2].some(axis => scope.bounds.min[axis] !== Math.min(...members.map(member => member!.bounds.min[axis]!)) || scope.bounds.max[axis] !== Math.max(...members.map(member => member!.bounds.max[axis]!)))) issue(`Inspection area must derive its bounds from its members: ${scope.id}`)
      }
    } else if (scope.members !== undefined) issue(`Only an inspection area has members: ${scope.id}`)
    const ancestors = new Set([scope.id])
    let parent = scope.parentId
    while (parent !== undefined) {
      if (ancestors.has(parent)) { issue(`Cyclic physical scope: ${scope.id}`); break }
      ancestors.add(parent)
      const next = scopes.get(parent)
      if (next === undefined) { issue(`Unknown physical scope parent: ${scope.id}`); break }
      parent = next.parentId
    }
  }
  if (levelIds.size !== scene.levels.length) issue('Level IDs must be unique')
  if (new Set(scene.objects.map(object => object.id)).size !== scene.objects.length) issue('Occurrence IDs must be unique')
  let coordinateCount = 0
  const occurrenceIds = new Set(scene.objects.map(object => object.id))
  for (const view of scene.planDrawing?.views ?? []) {
    if (!levelIds.has(view.levelId)) issue(`Unknown drawing floor: ${view.levelId}`)
    for (const primitive of view.primitives) {
      if (primitive.scopeIds.some(id => !scopes.has(id))) issue(`Unknown drawing scope: ${primitive.id}`)
      if (primitive.occurrenceId !== undefined && !occurrenceIds.has(primitive.occurrenceId)) issue(`Unknown drawing occurrence: ${primitive.id}`)
      if (primitive.layerId !== undefined && !layers.has(primitive.layerId)) issue(`Unknown drawing layer: ${primitive.id}`)
    }
  }
  if (new Set((scene.planAnnotations ?? []).map(annotation => annotation.id)).size !== (scene.planAnnotations?.length ?? 0)) issue('Plan annotation IDs must be unique')
  for (const annotation of scene.planAnnotations ?? []) {
    if (new Set(annotation.levelIds).size !== annotation.levelIds.length || annotation.levelIds.some(id => id !== 'site' && !levelIds.has(id))) issue(`Unknown or duplicate annotation level: ${annotation.id}`)
    if (new Set(annotation.scopeIds).size !== annotation.scopeIds.length || annotation.scopeIds.some(id => !scopes.has(id))) issue(`Unknown or duplicate annotation scope: ${annotation.id}`)
    if (annotation.layerId !== undefined && !layers.has(annotation.layerId)) issue(`Unknown annotation layer: ${annotation.id}`)
    if (annotation.occurrenceId !== undefined && !occurrenceIds.has(annotation.occurrenceId)) issue(`Unknown annotation occurrence: ${annotation.id}`)
    const points = annotation.kind === 'label' ? [annotation.anchor] : annotation.kind === 'hatch' ? annotation.outline : [annotation.from, annotation.to, annotation.from.map((value, axis) => value + annotation.offset[axis]!), annotation.to.map((value, axis) => value + annotation.offset[axis]!)]
    coordinateCount += points.length * 3
    // Dimensions and notes intentionally extend beyond the physical envelope.
    // Their finite coordinates and authorities are validated independently.
  }
  for (const object of scene.objects) {
    if (object.levelId !== 'site' && !levelIds.has(object.levelId)) issue(`Unknown level: ${object.levelId}`)
    coordinateCount += object.positions.length
    if (object.scopeIds && (new Set(object.scopeIds).size !== object.scopeIds.length || object.scopeIds.some(id => !scopes.has(id)))) issue(`Unknown or duplicate occurrence scope: ${object.id}`)
    if (object.scopeIds?.some(id => scopes.get(id)?.kind === 'area')) issue(`Occurrence physical membership cannot use an inspection area: ${object.id}`)
    if (object.layerId !== undefined && !layers.has(object.layerId)) issue(`Unknown physical representation layer: ${object.id}`)
    if (object.levelIds && (new Set(object.levelIds).size !== object.levelIds.length || object.levelIds.some(id => id !== 'site' && !levelIds.has(id)))) issue(`Invalid occurrence levels: ${object.id}`)
    if (object.inspectionLevels && (new Set(object.inspectionLevels.map(value => value.levelId)).size !== object.inspectionLevels.length || object.inspectionLevels.some(value => !levelIds.has(value.levelId)))) issue(`Invalid authored inspection floor volumes: ${object.id}`)
    for (const line of object.featureLines ?? []) coordinateCount += line.positions.length
    for (let index = 0; index < object.positions.length; index++) {
      const axis = index % 3
      if (object.positions[index]! < scene.bounds.min[axis]! - 0.001 || object.positions[index]! > scene.bounds.max[axis]! + 0.001) { issue(`Occurrence outside declared bounds: ${object.id}`); break }
    }
  }
  if (coordinateCount > 6_000_000) issue('Scene exceeds the bounded delivery budget')
})

export type PackPhysicalScene = z.infer<typeof packPhysicalSceneSchema>
export type PhysicalSceneObject = z.infer<typeof physicalSceneObjectSchema>
export type PhysicalSceneLevel = z.infer<typeof physicalSceneLevelSchema>
export type PhysicalSceneBounds = z.infer<typeof physicalSceneBoundsSchema>
export type PhysicalSceneScope = z.infer<typeof physicalSceneScopeSchema>

/** Small authored building outlines, available before triangle geometry is loaded. */
export const physicalOverviewFootprintSchema = z.object({
  id: identifierSchema,
  /** Declared hierarchy membership; renderers never infer it from the footprint ID. */
  scopeId: identifierSchema.optional(),
  label: z.string().min(1).max(300),
  ring: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(4).max(1024),
  base: z.number().finite(),
  height: z.number().finite().positive(),
}).strict().refine(value => {
  const first = value.ring[0]!, last = value.ring.at(-1)!
  return first[0] === last[0] && first[1] === last[1]
}, 'Overview footprint rings must be closed')
export type PhysicalOverviewFootprint = z.infer<typeof physicalOverviewFootprintSchema>
export const physicalSceneViewDefaultsSchema = z.object({ visibleLayerIds: z.array(identifierSchema) }).strict()
  .refine(value => new Set(value.visibleLayerIds).size === value.visibleLayerIds.length, 'Initial visible layer references must be unique')
export type PhysicalSceneViewDefaults = z.infer<typeof physicalSceneViewDefaultsSchema>

/** Cheap placement/LOD/owner metadata; obtaining it never compiles triangle geometry. */
export interface PackPhysicalSceneDescriptor extends Omit<PackPhysicalScene, 'objects'> {
  /** Exact Pack-qualified reusable render identity, separate from placement/owner. */
  readonly geometryKey?: string
  /** Conservative physical error of the overview representation, in metres. */
  readonly overviewGeometricErrorMetres?: number
  /** Authored inspection-feature size for automatic legibility demand, not geometric error.
   * Missing metadata leaves automatic inspection unsupported; explicit focus still works. */
  readonly inspectionFeatureMetres?: number
  readonly locationValid: boolean
  readonly reason?: string
  readonly subjectIds: ReadonlyArray<string>
  /** The digest of what the layout reads of its owner's model (core/packs/physical-targets.ts) when it was admitted. */
  readonly targetsDigest: string
  /** Additional immutable owner requirements; these do not create another live-state authority. */
  readonly relatedTargets?: ReadonlyArray<{ readonly objectId: string; readonly packId: string; readonly targetsDigest: string }>
  /** Exact topology required by authored physical routing; IDs and labels are not endpoint correspondence. */
  readonly requiredConnections?: ReadonlyArray<{
    readonly system: { readonly objectId: string; readonly portId: string }
    readonly network: { readonly objectId: string; readonly portId: string }
  }>
  readonly overviewFootprints?: ReadonlyArray<PhysicalOverviewFootprint>
  /** Current Pack-owned UI policy, separate from retained physical/source defaults.
   * A viewer materializes it only when creating an initial local view. */
  readonly viewDefaults?: PhysicalSceneViewDefaults
}

/** Validate a Pack's proposed initial view without changing admitted layers. */
export const physicalSceneInitialVisibleLayers = (descriptor: Pick<PackPhysicalSceneDescriptor, 'layers' | 'viewDefaults'>): ReadonlyArray<string> => {
  if (descriptor.viewDefaults === undefined) return []
  const defaults = physicalSceneViewDefaultsSchema.parse(descriptor.viewDefaults), declared = new Set(descriptor.layers?.map(layer => layer.id) ?? [])
  if (defaults.visibleLayerIds.some(id => !declared.has(id))) throw Error('Initial physical view refers to an undeclared source layer')
  return defaults.visibleLayerIds
}
