// Releases opened by pin: a pin is verified, never trusted. The corpus (fixtures/corpus/23-25) holds the
// answers that both apps share; these are the ones a record has to be altered for.
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { canonical, FORMAT, open, read, release, releaseDigest, type Release } from '../src/index.ts'

const corpus = join(import.meta.dir, '..', 'fixtures', 'corpus', '23-release')
const made = (root = 'core') => release(read([join(corpus, root)]), 'desk-station', { id: 'desk-station@1', build: 'desk-station@1#b' }) as Release
const pin = (r: Release) => ({ id: r.id, digest: r.digest })

test('a release records its build key and the format it is in, and nothing of the package that made it', () => {
  const r = made()
  expect([r.build, r.format, Object.keys(r).sort()]).toEqual(['desk-station@1#b', FORMAT, ['build', 'component', 'digest', 'files', 'format', 'id', 'limits', 'lock', 'names', 'type', 'units']])
  expect(Object.keys(release(read([join(corpus, 'core')]), 'seat') as Release)).not.toContain('build')
  expect(releaseDigest(r)).toBe(r.digest)
})
test('open verifies the pin: the id, the digest, the record and its lock', () => {
  const r = made(), copy = () => JSON.parse(canonical(r)) as Release
  expect(open(copy(), pin(r))).toEqual({ release: r })
  expect(open(copy(), { ...pin(r), id: 'other@1' })).toEqual({ problem: 'the release is of desk-station@1, not of other@1' })
  expect('problem' in open(copy(), { ...pin(r), digest: 'f'.repeat(64) })).toBe(true)
  const changed = copy(); changed.limits['desk-height']!.allowed = [0, 9]
  expect(open(changed, pin(r))).toEqual({ problem: `desk-station@1 ${r.digest.slice(0, 12)} has changed since it was released` })
  // a lock that no longer matches what is frozen, even with its digest made again
  const relocked = copy(); relocked.lock.seat = '0'.repeat(64); relocked.digest = releaseDigest(relocked)
  expect(open(relocked, pin(relocked))).toEqual({ problem: `desk-station@1 ${relocked.digest.slice(0, 12)}: its lock does not match the types frozen in it` })
  expect('problem' in open({ format: 'x' }, pin(r))).toBe(true)
  expect('problem' in open(null, pin(r))).toBe(true)
})
test('a release is the same from any copy of the same files, and another root changes only what it reaches', () => {
  expect(made().digest).toBe(made('moved').digest)
  expect(made().digest).not.toBe(made('changed').digest)
})
