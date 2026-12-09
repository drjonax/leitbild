import { z } from 'zod'

const id = z.string().min(1).max(200)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const endpoint = z.object({ role: id, portId: id }).strict()
export const physicalAnchorSchema = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-85).max(85)])
const physicalRelatedMemberRequirementSchema = z.object({
  /** targetsDigest: what the layout reads of the member's model (core/packs/physical-targets.ts). */
  role: id, packId: id, modelRef: id, targetsDigest: digest, anchor: physicalAnchorSchema,
  physicalLayout: z.object({ physical: z.object({ id, digest }).strict(), bearing: z.number().finite().min(-360).max(360) }).strict().optional(),
}).strict()
export const physicalDesignRequirementsSchema = z.object({
  ownerRole: id, ownerPackId: id,
  /** Designs may cover graph links as well as owner components. */
  includeGraphConnections: z.literal(true).optional(),
  placement: z.object({ anchor: physicalAnchorSchema, bearing: z.number().finite().min(-360).max(360), subjectId: id }).strict().optional(),
  relatedMembers: z.array(physicalRelatedMemberRequirementSchema).max(64),
  connections: z.array(z.object({ system: endpoint, network: endpoint }).strict()).max(64),
}).strict().superRefine((value, context) => {
  const roles = [value.ownerRole, ...value.relatedMembers.map(member => member.role)]
  if (new Set(roles).size !== roles.length) context.addIssue({ code: 'custom', message: 'Design member roles must be unique' })
  for (const connection of value.connections) if (!roles.includes(connection.system.role) || !roles.includes(connection.network.role)) context.addIssue({ code: 'custom', message: 'Connection requirement names an unknown Design member role' })
  const systems = value.connections.map(connection => `${connection.system.role}/${connection.system.portId}`), networks = value.connections.map(connection => `${connection.network.role}/${connection.network.portId}`)
  if (new Set(systems).size !== systems.length || new Set(networks).size !== networks.length) context.addIssue({ code: 'custom', message: 'Design connection requirements must name unique endpoints' })
})
export const physicalResolvedMemberSchema = physicalRelatedMemberRequirementSchema.extend({ objectId: id }).strict()
