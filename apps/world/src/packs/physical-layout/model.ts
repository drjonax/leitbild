import { z } from 'zod'
import { physicalSceneBoundsSchema, physicalSceneScopeSchema } from '../../core/packs/scene.ts'
import { physicalSourceSchema } from './native/drafting/source.ts'
import { draftingPhysicalCompilerRef } from './compiler-identity.ts'
import { physicalCoverageEvidenceSchema, physicalCoverageIssues } from './coverage.ts'
import { physicalDesignRequirementsSchema, physicalResolvedMemberSchema } from './requirements.ts'

import { design as currentUnitDesign } from './pwr-full-unit-shutdown-cooling.design.json'
import { design as currentCampusDesign } from './pwr-campus-shutdown-cooling.design.json'

export const physicalLayoutPackId = 'physical-layout' as const
const id = z.string().min(1).max(200)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const physicalDesignRefSchema = z.object({ id, revision: id, digest }).strict()
export const isCurrentPhysicalDesign = (design: z.infer<typeof physicalDesignRefSchema>): boolean =>
  [currentUnitDesign, currentCampusDesign].some(({ id, revision, digest }) =>
    design.id === id && design.revision === revision && design.digest === digest)
export const physicalCorrespondenceSchema = z.object({ physicalElementId: id, elementId: id, relation: z.enum(['represents', 'partOf', 'houses']) }).strict()
const layoutShape = {
  type: z.literal('physical-layout'),
  design: physicalDesignRefSchema,
  sourceDigest: digest,
  bindingDigest: digest,
  bindings: z.array(physicalCorrespondenceSchema).max(10_000),
  owner: z.object({ objectId: id, packId: id, modelRef: id, targetsDigest: digest }).strict(),
  placement: z.object({ anchor: z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-85).max(85)]), bearing: z.number().finite().min(-360).max(360) }).strict(),
  bounds: physicalSceneBoundsSchema,
  coverage: z.object({ representedSubjectIds: z.array(id).max(10_000), unplacedSubjectIds: z.array(id).max(10_000), totalSubjects: z.number().int().nonnegative() }).strict(),
}
type CoverageInput = {
  readonly source: { readonly elements: ReadonlyArray<{ readonly id: string }> }
  readonly bindings: ReadonlyArray<z.infer<typeof physicalCorrespondenceSchema>>
  readonly coverage: { readonly representedSubjectIds: ReadonlyArray<string>; readonly unplacedSubjectIds: ReadonlyArray<string>; readonly totalSubjects: number }
}
const validateCoverage = (data: CoverageInput, context: z.core.$RefinementCtx, additionalPhysicalIds: ReadonlyArray<string> = []): void => {
  const issue = (message: string): void => context.addIssue({ code: 'custom', message })
  const ids = new Set([...data.source.elements.map(element => element.id), ...additionalPhysicalIds])
  const bindingKeys = data.bindings.map(binding => `${binding.physicalElementId}/${binding.elementId}`)
  if (new Set(bindingKeys).size !== bindingKeys.length) issue('Duplicate correspondence')
  for (const binding of data.bindings) if (!ids.has(binding.physicalElementId)) issue(`Unknown physical correspondence occurrence: ${binding.physicalElementId}`)
  const subjects = new Set(data.bindings.map(binding => binding.elementId))
  if (data.coverage.representedSubjectIds.some(id => !subjects.has(id)) || subjects.size !== data.coverage.representedSubjectIds.length) issue('Binding and represented coverage differ')
  const coverage = [...data.coverage.representedSubjectIds, ...data.coverage.unplacedSubjectIds]
  if (new Set(coverage).size !== coverage.length || coverage.length !== data.coverage.totalSubjects) issue('Coverage must partition the owner subjects')
}

export const physicalApplicabilitySchema = z.object({ sourceDigest: digest, geometryDigest: digest, digest }).strict()
export const physicalPresentationSchema = z.object({ scopes: z.array(physicalSceneScopeSchema), layers: z.array(z.object({ id, label: z.string().min(1).max(300), defaultVisible: z.boolean() }).strict()) }).strict()
export const physicalPlacementGroupSchema = z.object({ id, label: z.string().min(1).max(300) }).strict()
export const physicalLayoutDataShape = z.object({ ...layoutShape,
  compiler: z.object({ id: z.literal(draftingPhysicalCompilerRef.id), digest: z.literal(draftingPhysicalCompilerRef.digest) }).strict(),
  source: physicalSourceSchema,
  coverageDigest: digest, coverageEvidence: physicalCoverageEvidenceSchema,
  requirements: physicalDesignRequirementsSchema, relatedMembers: z.array(physicalResolvedMemberSchema).max(64),
  physicalApplicability: physicalApplicabilitySchema,
  presentation: physicalPresentationSchema, presentationDigest: digest,
  group: physicalPlacementGroupSchema.optional(),
}).strict()
export const physicalLayoutDataSchema = physicalLayoutDataShape.superRefine((data, context) => {
  const additionalPhysicalIds = data.source.routing?.connections.map(connection => connection.id) ?? []
  validateCoverage(data, context, additionalPhysicalIds)
  const issue = (message: string): void => context.addIssue({ code: 'custom', message })
  if (!isCurrentPhysicalDesign(data.design)) {
    issue(`Unsupported physical Design Revision: ${data.design.id}/${data.design.revision}`)
  }
  if (data.owner.packId !== data.requirements.ownerPackId) issue('The retained owner Pack differs from the Design requirement')
  if (data.coverageEvidence.modelRequirement.modelRef !== data.owner.modelRef || data.coverageEvidence.modelRequirement.targetsDigest !== data.owner.targetsDigest) issue('Coverage evidence names a different owner model')
  for (const message of physicalCoverageIssues({ evidence: data.coverageEvidence, physicalIds: [...data.source.elements.map(element => element.id), ...additionalPhysicalIds], ownerSubjectIds: [...data.coverage.representedSubjectIds, ...data.coverage.unplacedSubjectIds], bindings: data.bindings })) issue(message)
  const required = data.requirements.relatedMembers
  if (data.relatedMembers.length !== required.length || new Set(data.relatedMembers.map(member => member.role)).size !== required.length) issue('Related member resolution must match every Design role')
  for (const requirement of required) {
    const member = data.relatedMembers.find(member => member.role === requirement.role)
    if (!member) { issue(`Related member does not satisfy its Design requirement: ${requirement.role}`); continue }
    const { objectId: _objectId, ...resolution } = member
    if (canonicalPhysicalJson(resolution) !== canonicalPhysicalJson(requirement)) issue(`Related member does not satisfy its Design requirement: ${requirement.role}`)
  }
  if (new Set([data.owner.objectId, ...data.relatedMembers.map(member => member.objectId)]).size !== data.relatedMembers.length + 1) issue('Design member roles must resolve to distinct owner objects')
  const placement = data.requirements.placement
  if (placement && (canonicalPhysicalJson(data.placement.anchor) !== canonicalPhysicalJson(placement.anchor) || data.placement.bearing !== placement.bearing || canonicalPhysicalJson(data.source.siteAnchor) !== canonicalPhysicalJson(placement.anchor))) issue('The fixed site source and admitted placement differ')
  if (data.source.siteAnchor && !placement) issue('A georeferenced site requires an explicit placement requirement')
  const scopeIds = new Set(data.presentation.scopes.map(scope => scope.id))
  if (scopeIds.size !== data.presentation.scopes.length || !scopeIds.has(data.source.rootScope.id)) issue('Presentation scope manifest must contain the unique source root')
  const levels = new Set(data.source.levels.map(level => level.id)), scopes = new Map(data.presentation.scopes.map(scope => [scope.id, scope]))
  for (const scope of data.presentation.scopes) {
    if (scope.parentId !== undefined && !scopeIds.has(scope.parentId)) issue('Unknown presentation scope parent')
    if (scope.levelIds.some(level => !levels.has(level))) issue('Unknown presentation scope level')
    const ancestors = new Set([scope.id])
    let parent = scope.parentId
    while (parent !== undefined) {
      if (ancestors.has(parent)) { issue('Presentation scope membership must be acyclic'); break }
      ancestors.add(parent); parent = scopes.get(parent)?.parentId
    }
  }
  if(data.source.routing && !data.requirements.includeGraphConnections)context.addIssue({code:'custom',message:'Routed graph connections require explicit owner connection coverage'})
  for(const dependency of data.source.sourceDependencies??[]){const member=data.requirements.relatedMembers.find(member=>member.role===dependency.role);if(!member?.physicalLayout||member.physicalLayout.physical.id!==dependency.sourceId)context.addIssue({code:'custom',message:`Derived source witness needs its exact physical member requirement: ${dependency.role}`})}
  for(const member of data.requirements.relatedMembers)if(member.physicalLayout&&!data.source.sourceDependencies?.some(witness=>witness.role===member.role))context.addIssue({code:'custom',message:`Physical member dependency needs an authored source/shape witness: ${member.role}`})
})
export type RetainedPhysicalLayoutData = z.infer<typeof physicalLayoutDataSchema>

/** Exact source authority; resolved Run member IDs are separate from reusable Design identity. */
export const physicalDesignManifest = (data: RetainedPhysicalLayoutData) => ({
  sourceDigest: data.sourceDigest, bindingDigest: data.bindingDigest,
  modelRequirement: { modelRef: data.owner.modelRef, targetsDigest: data.owner.targetsDigest }, compiler: data.compiler,
  coverageDigest: data.coverageDigest, requirements: data.requirements,
  physicalApplicability: data.physicalApplicability, presentationDigest: data.presentationDigest,
})

/** Stable JSON equality/hash input; arrays retain their authored order. */
export const canonicalPhysicalJson = (value: unknown): string => JSON.stringify(sort(value))
const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, sort(child)]))
  : value
