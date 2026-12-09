// Releases: a compiled component frozen, with its digest and a lock of every type it reaches; opened again by its pin, which
// is verified; and followed to a newer release by an explicit conversion that counts what it changed. Parsed answers in,
// records out: no file, clock or runtime (src/store.ts keeps releases on a disk).
import { canonical, digestInput } from './digest.ts'
import { declOf, find, isObj, num, str, type Finding, type Library } from './model.ts'
import { KINDS, names, type Kind, type Names } from './names.ts'
import { check } from './parts.ts'

export const FORMAT = 'components-release/1'
/** What a document holds of a release: its id and its digest. */
export type Pin = { id: string; digest: string }
export type Release = {
  format: string
  /** The release's name: the component's, or the one its owner app gives (Synergon's edition, "desk@1"). */
  id: string
  /** The component it freezes. */
  type: string
  /** What the type digest covers (src/digest.ts): the merged component, every type it reaches and the word lists. */
  component: unknown
  /** Every type it reaches, through a base, a local type or a part: the sha256 of that type's own entry in `component`. */
  lock: Record<string, string>
  /** Every file a section names (a mesh, code), "<type>/<file>": its checksum as stated ("" when none is). */
  files: Record<string, string>
  /** The digest of the package that compiled it (src/store.ts packageDigest), and further keys its owner gives it. */
  package: string
  keys: string[]
  /** What a document may hold of it, with each name's earlier names (src/names.ts), and the retired names. */
  names: Names
  retired: string[]
  /** Each property with limits: [low, high] in its unit. */
  limits: Record<string, { allowed: [number, number]; unit?: string }>
  /** sha256 over all of the above. */
  digest: string
}
const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
const HEX = /^[0-9a-f]{64}$/
/** The digest a release's record gives: sha256 of its canonical JSON without `digest`. */
export function releaseDigest(r: Omit<Release, 'digest'> & { digest?: string }): string {
  const { digest: _, ...rest } = r
  return sha(canonical(rest))
}
/** Each type's entry in a frozen component, by id. */
const entries = (component: unknown): [string, unknown][] =>
  isObj(component) && Array.isArray(component.types) ? component.types.map((t: unknown) => [isObj(t) && str(t.id) ? t.id : '', t]) : []
/** Every file a type entry names, with its checksum. */
function filesOf(id: string, x: unknown, out: Record<string, string>) {
  if (Array.isArray(x)) for (const y of x) filesOf(id, y, out)
  else if (isObj(x)) {
    for (const k of ['file', 'module']) if (str(x[k])) out[`${id}/${x[k]}`] = str(x.checksum) ? x.checksum : ''
    for (const y of Object.values(x)) filesOf(id, y, out)
  }
}

/** Freezes a component: refused (its faults returned) when it has an error. `id` names the release (the component's name
 *  when absent); `keys` are further names its owner looks it up by; `package` is the package's digest. */
export function release(lib: Library, ref: string, o: { id?: string; keys?: string[]; package?: string } = {}): Release | Finding[] {
  const c = find(lib, ref), faults = check(lib, ref).filter(f => f.level === 'error')
  if (!c || faults.length) return faults
  const component = JSON.parse(digestInput(lib, ref)), lock: Record<string, string> = {}, files: Record<string, string> = {}
  for (const [id, t] of entries(component)) { lock[id] = sha(canonical(t)); filesOf(id, t, files) }
  const held = names(lib, c), limits: Release['limits'] = {}
  for (const n of Object.keys(held.property)) {
    const d = declOf(lib, c, n)
    if (d?.allowed) limits[n] = { allowed: d.allowed, ...(d.unit ? { unit: d.unit } : {}) }
  }
  const r = { format: FORMAT, id: o.id ?? c.id, type: c.id, component, lock, files, package: o.package ?? '', keys: [...new Set(o.keys ?? [])].sort(), names: held, retired: lib.words.retired ?? [], limits }
  return { ...r, digest: releaseDigest(r) }
}

/** A stored release opened by its pin: the release, or what is wrong. The pin must name it, its record must give its digest,
 *  and every type of its lock must be the type frozen in it. */
export function open(stored: unknown, pin: Pin): { release: Release } | { problem: string } {
  const r = stored as Release
  if (!isObj(r) || r.format !== FORMAT || !str(r.id) || !str(r.type) || !HEX.test(String(r.digest)) || !isObj(r.lock) || !isObj(r.names) || !isObj(r.limits) || !Array.isArray(r.keys) || !Array.isArray(r.retired))
    return { problem: `what is stored for ${pin.id} is not a release of the format ${FORMAT}` }
  if (r.id !== pin.id) return { problem: `the release is of ${r.id}, not of ${pin.id}` }
  if (r.digest !== pin.digest) return { problem: `${pin.id}: the pin names ${pin.digest.slice(0, 12)}, the release is ${r.digest.slice(0, 12)}` }
  if (releaseDigest(r) !== r.digest) return { problem: `${pin.id} ${r.digest.slice(0, 12)} has changed since it was released` }
  const types = entries(r.component)
  if (types.length !== Object.keys(r.lock).length || types.some(([id, t]) => r.lock[id] !== sha(canonical(t)))) return { problem: `${pin.id} ${r.digest.slice(0, 12)}: its lock does not match the types frozen in it` }
  return { release: r }
}

/** Two releases type by type, by their locks: which types are the same, which changed, which came and went. */
export function compare(a: Release, b: Release) {
  const ids = [...new Set([...Object.keys(a.lock), ...Object.keys(b.lock)])].sort(), out = { same: [] as string[], changed: [] as string[], added: [] as string[], removed: [] as string[] }
  for (const id of ids) out[!(id in a.lock) ? 'added' : !(id in b.lock) ? 'removed' : a.lock[id] === b.lock[id] ? 'same' : 'changed'].push(id)
  return out
}

/** What a document holds of a release: names by kind, and stated values of its properties (a number or a list of numbers). */
export type Held = { names?: { kind: Kind; name: string }[]; values?: Record<string, number | number[]> }
export type Followed = {
  /** The new pin, and each held name that changed, "<kind>:<old>" to its new name. */
  pin: Pin; renamed: Record<string, string>
  /** Every held value under its name in the new release, within its limits there. */
  values: Record<string, number | number[]>
  /** How many held names changed, how many values were set to a limit. */
  counts: { renamed: number; clamped: number }
  /** Why it cannot follow: a held name that is gone or retired. When it is not empty nothing else may be applied. */
  refused: string[]
}

/** The explicit conversion of what a document holds from one release to another: each held name through the new release's
 *  earlier names, each held value set within the new limits. It refuses when a held name is gone. Nothing is changed in place. */
export function follow(from: Release, to: Release, held: Held = {}): Followed {
  const out: Followed = { pin: { id: to.id, digest: to.digest }, renamed: {}, values: {}, counts: { renamed: 0, clamped: 0 }, refused: [] }
  const name = (kind: Kind, n: string): string | undefined => {
    const now = to.names[kind] ?? {}
    if (Object.hasOwn(now, n)) return n
    const next = Object.keys(now).filter(m => now[m]!.includes(n))
    if (next.length === 1) {
      if (out.renamed[`${kind}:${n}`] === undefined) { out.renamed[`${kind}:${n}`] = next[0]!; out.counts.renamed++ }
      return next[0]
    }
    out.refused.push(to.retired.includes(n) ? `the ${kind} "${n}" is retired in ${to.id}` : `${to.id} has no ${kind} "${n}"${next.length ? `; ${next.join(' and ')} each name it as an earlier name` : ''}`)
  }
  name('type', from.type)
  for (const h of held.names ?? []) if (KINDS.includes(h.kind)) name(h.kind, h.name); else out.refused.push(`"${h.kind}" is not a kind of name a release holds`)
  for (const [n, v] of Object.entries(held.values ?? {})) {
    const m = name('property', n), lim = m === undefined ? undefined : to.limits[m]?.allowed
    if (m === undefined) continue
    const [lo, hi] = lim ?? [-Infinity, Infinity], eps = 1e-9 * Math.max(1, Math.abs(lo), Math.abs(hi))
    const fit = (x: number) => x < lo - eps ? lo : x > hi + eps ? hi : x
    if (!(num(v) || (Array.isArray(v) && v.every(num)))) { out.refused.push(`the value of "${n}" is not a number or a list of numbers`); continue }
    const w = Array.isArray(v) ? v.map(fit) : fit(v)
    if (JSON.stringify(w) !== JSON.stringify(v)) out.counts.clamped++
    out.values[m] = w
  }
  out.refused = [...new Set(out.refused)]
  return out
}
