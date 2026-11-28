import { expect, test } from 'bun:test'
import { RESERVED_WORKSPACE } from '@leitbild/contracts'

// Deliberately not a Caddy parser (as scripts/local-stack.ts reads the routes): the test fails when the
// snippet's format changes rather than silently checking a different split.
const caddy = await Bun.file(new URL('../deploy/sites/leitbild.caddy', import.meta.url)).text()
const site = caddy.slice(0, caddy.indexOf('\n}\n'))

const block = (opening: string): string => {
  const start = site.indexOf(`\t${opening} {\n`)
  if (start < 0) throw new Error(`No "${opening}" block in the leitbild.app site`)
  return site.slice(start, site.indexOf('\n\t}', start))
}
const single = (pattern: RegExp): string => {
  const matches = [...site.matchAll(pattern)]
  if (matches.length !== 1) throw new Error(`Expected one match of ${pattern}`)
  return matches[0]![1]!
}

test('leitbild.app sets the framing headers on every path but World\'s, which sets its own', () => {
  const siteWide = block('header')
  for (const kept of ['Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"', 'X-Content-Type-Options nosniff', 'Referrer-Policy strict-origin-when-cross-origin', '-Server']) {
    expect(siteWide).toContain(kept)
  }
  expect(siteWide).not.toContain('X-Frame-Options')
  expect(siteWide).not.toContain('Content-Security-Policy')

  const notWorld = block('header @notWorld')
  expect(notWorld).toContain('X-Frame-Options SAMEORIGIN')
  expect(notWorld).toContain('Content-Security-Policy "frame-ancestors \'self\'"')

  // The matcher is exactly the negation of World's route: no path is left without a framing policy.
  const world = single(/^\s*@world path_regexp world (.+)$/gm)
  expect(single(/^\s*@notWorld not path_regexp (.+)$/gm)).toBe(world)
  const routedToWorld = new RegExp(world)
  for (const path of [`/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-ext-${'a'.repeat(26)}`, `/workspaces/${RESERVED_WORKSPACE.id}/world/embed/vignette`, '/assets/world/index.js', '/map/style.json']) {
    expect(routedToWorld.test(path)).toBe(true)
  }
  for (const path of ['/workspaces', `/workspaces/${RESERVED_WORKSPACE.id}`, '/wiki', '/api/workspaces', '/assets/index.js', `/workspaces/${RESERVED_WORKSPACE.id}/agents`]) {
    expect(routedToWorld.test(path)).toBe(false)
  }
})
