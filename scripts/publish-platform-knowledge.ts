import { publishKnowledge } from '../packages/knowledge/src/publish.ts'
import { createKnowledge, type KnowledgeSnapshot } from '../packages/knowledge/src/index.ts'
import { isProcedureMarkdown, parseProcedure } from '../packages/procmd/src/index.ts'
import { worldPacks } from '../apps/world/src/app-assembly.ts'

/** Build-time composition only: validate the links contributed by installed Packs
 * against the exact publication, without a second list of canonical wiki paths. */
export const validateContributedKnowledgeLinks = (
  snapshot: KnowledgeSnapshot,
  contributions: ReadonlyArray<{ readonly owner: string; readonly url: string }>,
): void => {
  const knowledge = createKnowledge(snapshot)
  for (const contribution of contributions) {
    // External references remain supported; this gate proves only the local
    // publication, not availability or contents of third-party documentation.
    if (/^https?:\/\//i.test(contribution.url)) continue
    const url = new URL(contribution.url, 'https://leitbild.invalid')
    if (!contribution.url.startsWith('/wiki?') || url.pathname !== '/wiki') {
      throw new Error(`Invalid local wiki contribution from ${contribution.owner}: ${contribution.url}`)
    }
    const path = url.searchParams.get('path')
    if (!path) throw new Error(`Missing wiki path from ${contribution.owner}`)
    try {
      knowledge.read(path, url.hash ? { section: decodeURIComponent(url.hash.slice(1)) } : {})
    } catch (error) {
      throw new Error(`Invalid wiki contribution from ${contribution.owner}: ${contribution.url}`, { cause: error })
    }
  }
}

/** Every model and automation identity a published procedure pins: an observation basis (modelRef, modelDigest) and
 *  an applicability's model and automation (ref, digest), wherever they stand in the parsed procedure. */
export const procedurePins = (content: string): ReadonlyArray<{ readonly ref: string; readonly digest: string }> => {
  const pins: Array<{ ref: string; digest: string }> = []
  const pin = (value: unknown): value is { ref: string; digest: string } => value !== null && typeof value === 'object'
    && typeof (value as { ref?: unknown }).ref === 'string' && typeof (value as { digest?: unknown }).digest === 'string'
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    const node = value as Record<string, unknown>
    if (typeof node.modelRef === 'string' && typeof node.modelDigest === 'string') pins.push({ ref: node.modelRef, digest: node.modelDigest })
    for (const key of ['model', 'automation']) if (pin(node[key])) pins.push({ ref: (node[key] as { ref: string }).ref, digest: (node[key] as { digest: string }).digest })
    for (const inner of Object.values(node)) walk(inner)
  }
  walk(parseProcedure(content))
  return pins
}

/** Refuses a publication whose procedures pin an identity that is not current: a ref the Packs name with another
 *  digest, or a ref no Pack names. Each stale pin is listed once, with the documents that hold it. */
export const validateProcedurePins = (snapshot: KnowledgeSnapshot, current: ReadonlyArray<{ readonly ref: string; readonly digest: string }>): void => {
  const digests = new Map<string, Set<string>>()
  for (const { ref, digest } of current) digests.set(ref, new Set([...(digests.get(ref) ?? []), digest]))
  const stale = new Map<string, Set<string>>()
  for (const document of snapshot.documents) {
    if (!isProcedureMarkdown(document.content)) continue
    for (const { ref, digest } of procedurePins(document.content)) {
      if (digests.get(ref)?.has(digest) === true) continue
      const key = `${ref} ${digest.slice(0, 12)}${digests.has(ref) ? ` (current ${[...digests.get(ref)!].map(value => value.slice(0, 12)).join(', ')})` : ' (no Pack names this ref)'}`
      stale.set(key, new Set([...(stale.get(key) ?? []), document.path]))
    }
  }
  if (stale.size > 0) throw new Error(`Published procedures pin identities that are not current; repin them: ${[...stale].map(([pin, paths]) => `${pin} in ${[...paths].sort().join(', ')}`).join('; ')}`)
}

export const publishPlatformKnowledge = async (root: string, sourceRoot: string): Promise<KnowledgeSnapshot> => {
  const snapshot = await publishKnowledge(root, sourceRoot)
  validateContributedKnowledgeLinks(snapshot, worldPacks.flatMap(pack =>
    (pack.knowledge?.wikiRefs ?? []).map(ref => ({ owner: pack.descriptor.id, url: ref.url }))))
  validateProcedurePins(snapshot, worldPacks.flatMap(pack => pack.knowledge?.pinnedIdentities?.() ?? []))
  return snapshot
}
