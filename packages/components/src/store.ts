// The release store: one file per release, named by its digest, in a folder its owner app chooses; and the package's own
// digest, which every release records. Beside the reader, the only file that touches the disk.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from './digest.ts'
import { open, type Pin, type Release } from './release.ts'

const sha = (b: string | Buffer) => new Bun.CryptoHasher('sha256').update(b).digest('hex')
/** The package's digest: sha256 of the lines "<sha256 of the file>  <name>", one for each file of src/, sorted by name. The
 *  same in every copy of the package, since both apps copy src/ as it is. */
export function packageDigest(dir = import.meta.dir): string {
  return sha(readdirSync(dir).filter(n => !n.startsWith('.')).sort().map(n => `${sha(readFileSync(join(dir, n)))}  ${n}`).join('\n'))
}
/** Writes a release to the store as <digest>.json, whole or not at all; one already there is left as it is. Returns its path. */
export function keepRelease(dir: string, r: Release): string {
  const path = join(dir, `${r.digest}.json`)
  if (existsSync(path)) return path
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.${r.digest}.${process.pid}.tmp`)
  try { writeFileSync(tmp, canonical(r)); renameSync(tmp, path) } finally { rmSync(tmp, { force: true }) }
  return path
}
/** A release from the store, opened by its pin (src/release.ts open): the release, or what is wrong. */
export function openRelease(dir: string, pin: Pin): { release: Release } | { problem: string } {
  const path = join(dir, `${pin.digest}.json`)
  if (!/^[0-9a-f]{64}$/.test(pin.digest) || !existsSync(path)) return { problem: `${pin.id} ${pin.digest.slice(0, 12)} is not in the store` }
  try { return open(JSON.parse(readFileSync(path, 'utf8')), pin) } catch (e) { return { problem: `${pin.id} ${pin.digest.slice(0, 12)} cannot be read: ${String(e).slice(0, 120)}` } }
}
/** The digests of every release in the store. */
export const storedReleases = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).filter(n => /^[0-9a-f]{64}\.json$/.test(n)).map(n => n.slice(0, 64)).sort() : []
