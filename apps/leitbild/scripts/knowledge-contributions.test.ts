import { expect, test } from 'bun:test'
import { validateContributedKnowledgeLinks, validateProcedurePins } from '../../../scripts/publish-platform-knowledge.ts'

test('Pack wiki contributions resolve exact published paths and sections; no obsolete aliases', () => {
  const snapshot = { revision: 'a'.repeat(40), documents: [{ path: 'world/packs/example/index.md', content: '# Example\n\n## Operation\n\nUseful information.' }] }
  const link = (url: string) => [{ owner: 'example', url }]
  expect(() => validateContributedKnowledgeLinks(snapshot, link('/wiki?path=world%2Fpacks%2Fexample%2Findex.md#operation'))).not.toThrow()
  expect(() => validateContributedKnowledgeLinks(snapshot, link('https://elsewhere.invalid/wiki?path=example.md'))).not.toThrow()
  for (const url of ['/wiki?path=packs%2Fexample%2Findex.md', '/wiki?path=world%2Fpacks%2Fexample%2Findex.md#absent', '/wiki', 'javascript:alert(1)']) {
    expect(() => validateContributedKnowledgeLinks(snapshot, link(url))).toThrow()
  }
})

test('published procedures pin only current identities: a stale digest or an unnamed ref refuses the publication (step 8)', () => {
  const decisions = (model: string, automation: string) => JSON.stringify([{ branchIndex: 0, applicability: { description: 'd', source: 's', model: { ref: 'plant.model', digest: model }, automation: { ref: 'plant.automation', digest: automation } },
    observation: { capabilityId: 'c', input: { basis: { modelRef: 'plant.model', modelDigest: model } }, source: 's', maxAgeSeconds: 2 } }])
  const procedure = (model: string, automation: string) => ['---', 'type: procedure', 'procedure-md: 0.7', 'procedure-id: P-1', 'title: Pinned', '---', '', '# P-1 — Pinned', '', '## Step 1 [id: one] Check it', 'Check: Pump — RUNNING.', '- Running [outcome: normal] → #one', '- Unresolved [outcome: unknown] → ↻', '```procedure-decisions', decisions(model, automation), '```', ''].join('\n')
  const current = [{ ref: 'plant.model', digest: 'a'.repeat(64) }, { ref: 'plant.automation', digest: 'b'.repeat(64) }]
  const snapshot = (content: string) => ({ revision: 'a'.repeat(40), documents: [{ path: 'world/packs/plant/procedures/P-1.md', content }, { path: 'notes.md', content: '# Notes\n\nNo procedure.' }] })
  expect(() => validateProcedurePins(snapshot(procedure('a'.repeat(64), 'b'.repeat(64))), current)).not.toThrow()
  expect(() => validateProcedurePins(snapshot(procedure('c'.repeat(64), 'b'.repeat(64))), current)).toThrow('plant.model cccccccccccc (current aaaaaaaaaaaa) in world/packs/plant/procedures/P-1.md')
  expect(() => validateProcedurePins(snapshot(procedure('a'.repeat(64), 'b'.repeat(64))), current.slice(0, 1))).toThrow('plant.automation bbbbbbbbbbbb (no Pack names this ref)')
})
