import type { OperationalObject } from '../../core/model/index.ts'
import type { PackPhysicalScene, PackPhysicalSceneDescriptor } from '../../core/packs/scene.ts'
import { canonicalPhysicalJson, physicalLayoutDataSchema, physicalLayoutPackId, type RetainedPhysicalLayoutData } from './model.ts'
import { physicalRequiredConnections } from './connections.ts'
import { physicalLayoutDependencyFailure, type PhysicalLayoutDependencyFacts } from './dependencies.ts'
import { loadPhysicalSourceAsset } from './source-loader.ts'
import { physicalLayoutPageDataSchema, physicalLayoutPageObject, physicalLayoutPageObjects, type PhysicalLayoutPageData } from './page-object.ts'

const parsed = new WeakMap<OperationalObject, RetainedPhysicalLayoutData>()
const dataFor = (object: OperationalObject): RetainedPhysicalLayoutData => {
  const cached = parsed.get(object)
  if (cached) return cached
  const data = physicalLayoutDataSchema.parse(object.packData)
  parsed.set(object, data)
  return data
}
const pageParsed = new WeakMap<OperationalObject, PhysicalLayoutPageData>()
const pageDataFor = (object: OperationalObject): PhysicalLayoutPageData => {
  const cached = pageParsed.get(object)
  if (cached) return cached
  const data = physicalLayoutPageDataSchema.parse(object.packData)
  pageParsed.set(object, data)
  return data
}
const dependencyFacts = (data: PhysicalLayoutPageData): PhysicalLayoutDependencyFacts =>
  ({ ...data, sourceId: data.overview.sourceId, sourceDependencies: data.overview.sourceDependencies })

/** Describe a layout from its page form (physicalLayoutPageObject); `objects` are the page's objects, layouts in page form. */
export const describePhysicalLayoutPage = (object: OperationalObject, objects: ReadonlyArray<OperationalObject>): PackPhysicalSceneDescriptor | null => {
  if (object.packId !== physicalLayoutPackId) return null
  const data = pageDataFor(object)
  const owner = objects.find(candidate => candidate.id === data.owner.objectId && candidate.packId === data.owner.packId)
  const attached = (candidate: OperationalObject | undefined, anchor: readonly [number, number]): boolean => {
    const point = candidate?.spatial?.position?.point.coordinates
    return point !== undefined && Math.hypot((point[0] - anchor[0]) * Math.cos(anchor[1] * Math.PI / 180), point[1] - anchor[1]) * 111_320 < 0.5
  }
  const relatedMembers = data.relatedMembers
  const invalidMember = relatedMembers.find(member => !attached(objects.find(candidate => candidate.id === member.objectId && candidate.packId === member.packId), member.anchor))
  const dependencyFailure = relatedMembers.some(member => member.physicalLayout !== undefined)
    ? physicalLayoutDependencyFailure(dependencyFacts(data), objects.filter(candidate => candidate.packId === physicalLayoutPackId).map(object => ({ object, data: dependencyFacts(pageDataFor(object)) }))) : null
  const locationValid = attached(owner, data.placement.anchor) && invalidMember === undefined && dependencyFailure === null
  const { overview } = data
  return {
    id: object.id, revision: data.design.digest, targetObjectId: data.owner.objectId,
    geometryKey: `${physicalLayoutPackId}/${data.design.digest}`,
    // The whole admitted diagonal safely bounds omitted overview detail. A
    // representation-specific tighter bound can be admitted with that asset.
    overviewGeometricErrorMetres: Math.hypot(...data.bounds.max.map((value, axis) => value - data.bounds.min[axis]!)),
    ...(overview.inspectionFeatureMetres === undefined ? {} : { inspectionFeatureMetres: overview.inspectionFeatureMetres }),
    anchor: data.placement.anchor, bearing: data.placement.bearing, bounds: data.bounds,
    levels: overview.levels.map(level => ({ ...level, cutHeight: level.elevation + level.cutHeight })),
    subjectIds: data.coverage.representedSubjectIds, targetsDigest: data.owner.targetsDigest,
    viewDefaults: overview.viewDefaults,
    scopes: data.presentation.scopes, layers: data.presentation.layers,
    ...(data.group === undefined ? {} : { group: data.group }),
    ...(relatedMembers.length === 0 ? {} : { relatedTargets: relatedMembers.map(member => ({ objectId: member.objectId, packId: member.packId, targetsDigest: member.targetsDigest })) }),
    ...(data.requirements.connections.length > 0 ? { requiredConnections: physicalRequiredConnections(data) } : {}),
    overviewFootprints: overview.footprints,
    locationValid, ...(locationValid ? {} : { reason: dependencyFailure ?? (invalidMember ? `Location mismatch: related member ${invalidMember.role} moved or is unavailable` : owner ? 'Location mismatch: the owner moved after layout admission' : 'Layout owner is unavailable') }),
  }
}

/** The same description from retained objects, as the Run holds them. */
export const describePhysicalLayoutScene = (object: OperationalObject, objects: ReadonlyArray<OperationalObject>): PackPhysicalSceneDescriptor | null =>
  object.packId !== physicalLayoutPackId ? null : describePhysicalLayoutPage(physicalLayoutPageObject(object), physicalLayoutPageObjects(objects))

/** Check retained source before compiling it. A mutable library head is never read. */
export const loadPhysicalLayoutScene = async (object: OperationalObject): Promise<PackPhysicalScene> => {
  const data = dataFor(object)
  const asset = await loadPhysicalSourceAsset(data)
  // Shared local geometry never acquires the first placement's owner/location.
  return { ...asset, id: object.id, targetObjectId: data.owner.objectId,
    anchor: data.placement.anchor, bearing: data.placement.bearing,
    ...(data.group !== undefined ? { group: data.group } : {}) }
}

/** The retained pins and placement exactly as the Run stores them. Nothing here is computed, so two engines read the same values. */
const storedIdentity = (data: PhysicalLayoutPageData | RetainedPhysicalLayoutData) => ({
  design: data.design, compiler: data.compiler, sourceDigest: data.sourceDigest, bindingDigest: data.bindingDigest, coverageDigest: data.coverageDigest,
  physicalApplicability: data.physicalApplicability, presentationDigest: data.presentationDigest, owner: data.owner, placement: data.placement, group: data.group,
})

/**
 * Load the scene of a described page form from the retained object, which must be the very layout the page describes:
 * the same object with the same stored pins and placement. The page form's source-derived values are never recomputed
 * here to compare them: they come from the server's engine, and a browser's trigonometry may differ in the last digit.
 */
export const loadPhysicalLayoutPage = async (object: OperationalObject, retained: () => Promise<OperationalObject>): Promise<PackPhysicalScene> => {
  const held = pageDataFor(object), read = await retained()
  if (read.id !== object.id || read.packId !== physicalLayoutPackId) throw new Error(`The retained object read for layout ${object.id} is another object`)
  if (canonicalPhysicalJson(storedIdentity(dataFor(read))) !== canonicalPhysicalJson(storedIdentity(held))) throw new Error(`Layout ${object.id} changed since this page described it; read the Run again`)
  return await loadPhysicalLayoutScene(read)
}
