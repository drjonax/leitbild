import type { OperationalObject } from '../../core/model/index.ts'
import { canonicalPhysicalJson, type RetainedPhysicalLayoutData } from './model.ts'
import {physicalSourceDependencyFailure,type PhysicalSourceDependency} from './source-dependencies.ts'

/** What a layout's dependency check reads: its pins and placement, and of its source only the id and authored witnesses. */
export interface PhysicalLayoutDependencyFacts extends Pick<RetainedPhysicalLayoutData, 'owner' | 'design' | 'physicalApplicability' | 'placement' | 'relatedMembers'> {
  readonly sourceId: string
  readonly sourceDependencies: ReadonlyArray<PhysicalSourceDependency>
}
export interface PhysicalLayoutInstance { readonly object: OperationalObject; readonly data: PhysicalLayoutDependencyFacts }

export const physicalLayoutDependencyFacts = (data: RetainedPhysicalLayoutData): PhysicalLayoutDependencyFacts =>
  ({ ...data, sourceId: data.source.id, sourceDependencies: data.source.sourceDependencies ?? [] })

/** Conservative geometry dependency: no label, first-match, latest revision or inferred orientation. */
export const physicalLayoutDependencyFailure = (data: PhysicalLayoutDependencyFacts, layouts: ReadonlyArray<PhysicalLayoutInstance>): string | null => {
  const actual:PhysicalSourceDependency[]=[]
  for (const member of data.relatedMembers) {
    const expected = member.physicalLayout
    if (expected === undefined) continue
    const matches = layouts.filter(layout => layout.object.lifecycle === 'active' && layout.data.owner.objectId === member.objectId && layout.data.owner.packId === member.packId
      && layout.data.owner.modelRef === member.modelRef && layout.data.owner.targetsDigest === member.targetsDigest
      && layout.data.design.id === expected.physical.id && layout.data.physicalApplicability.digest === expected.physical.digest
      && layout.data.placement.bearing === expected.bearing && canonicalPhysicalJson(layout.data.placement.anchor) === canonicalPhysicalJson(member.anchor))
    if (matches.length !== 1) return `Physical layout dependency mismatch: ${member.role} requires exactly one matching physical configuration, bearing and anchor`
    const target=matches[0]!.data
    actual.push({role:member.role,sourceId:target.sourceId,physicalSourceDigest:target.physicalApplicability.sourceDigest,physicalShapeDigest:target.physicalApplicability.geometryDigest})
  }
  return physicalSourceDependencyFailure(data.sourceDependencies,actual)
}
