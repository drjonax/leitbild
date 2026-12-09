// Releases opened by pin, and the store: a pin is verified, never trusted. The corpus (fixtures/corpus/23-25) holds the
// answers that both apps share; these are the ones a record has to be altered for.
import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical, keepRelease, open, openRelease, packageDigest, read, release, releaseDigest, storedReleases, type Release } from '../src/index.ts'

const corpus = join(import.meta.dir, '..', 'fixtures', 'corpus', '23-release')
const made = (root = 'core') => release(read([join(corpus, root)]), 'desk-station', { id: 'desk-station@1', keys: ['b', 'a', 'b'], package: packageDigest() }) as Release
const pin = (r: Release) => ({ id: r.id, digest: r.digest })

test('a release records its keys once each, sorted, and the package that made it', () => {
  const r = made()
  expect([r.keys, r.package, r.package === packageDigest()]).toEqual([['a', 'b'], expect.stringMatching(/^[0-9a-f]{64}$/), true])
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
test('the store keeps a release whole, once, under its digest, and opens it by pin', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'components-store-')), 'releases'), r = made()
  const path = keepRelease(dir, r)
  expect(storedReleases(dir)).toEqual([r.digest])
  expect(keepRelease(dir, r)).toBe(path)
  expect(openRelease(dir, pin(r))).toEqual({ release: r })
  expect(openRelease(dir, { ...pin(r), digest: '0'.repeat(64) })).toEqual({ problem: `desk-station@1 000000000000 is not in the store` })
  writeFileSync(path, readFileSync(path, 'utf8').replace('0.72', '0.73'))
  expect('problem' in openRelease(dir, pin(r))).toBe(true)
  writeFileSync(path, '{')
  expect(openRelease(dir, pin(r))).toMatchObject({ problem: expect.stringContaining('cannot be read') })
})
test('a release is the same from any copy of the same files, and another root changes only what it reaches', () => {
  expect(made().digest).toBe(made('moved').digest)
  expect(made().digest).not.toBe(made('changed').digest)
})
