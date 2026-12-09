import { createHash } from 'node:crypto'
import type { PackPhysicalTargetDescription } from './protocol.ts'

const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])])) : value

/**
 * What a physical layout reads of an owner's model, as one digest: the model it names, each subject's id and any
 * location, and each graph connection's id and two ends. Labels, kinds and every number of the model are left out, so
 * a change the layout does not read (a solver number, an operating point, a wording) admits the same layout, and a
 * change it reads (a subject or connection added, removed, renamed or rejoined, a location moved) refuses it
 * (component library programme, step 8). Order is not meaning: subjects and connections are sorted by id.
 */
export const physicalTargetsDigest = (description: Omit<PackPhysicalTargetDescription, 'objectId'>): string => {
  const byId = <T extends { readonly id: string }>(items: ReadonlyArray<T>): T[] => [...items].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const read = {
    modelRef: description.modelRef,
    subjects: byId(description.subjects).map(({ id, location }) => location === undefined ? { id } : { id, location: [...location] }),
    ...(description.connections === undefined ? {} : { connections: byId(description.connections).map(({ id, from, to }) => ({ id, from: { subjectId: from.subjectId, port: from.port }, to: { subjectId: to.subjectId, port: to.port } })) }),
  }
  return createHash('sha256').update(JSON.stringify(sorted(read))).digest('hex')
}
