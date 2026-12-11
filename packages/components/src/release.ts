// Releases: a compiled component frozen, with its digest and a lock of every type it reaches; opened again by its pin, which
// is verified; and followed to a newer release by an explicit conversion that counts what it changed. Parsed answers in,
// records out: no file, clock or runtime. Where releases are kept is the app's affair.
import { canonical, digestInput } from './digest.ts'
import { declOf, find, isObj, num, str, type Finding, type Library } from './model.ts'
import { KINDS, names, type Kind, type Names } from './names.ts'
import { check } from './parts.ts'

/** The formats of a release, oldest first, the last the one written: the one place that says what a release holds and how its
 *  digest is made. Add one only when that changes; `open` verifies a release of any format on the list, and `follow` takes a
 *  document from one to the next. An edit of the package that changes neither (a comment, a faster way to the same answer)
 *  changes no release. */
export const FORMATS = ['components-release/1'] as const
export const FORMAT: string = FORMATS[FORMATS.length - 1]!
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
  /** The one further name its owner looks it up by (Synergon: the build's own pin), when it gives one. */
  build?: string
  /** What a document may hold of it, with each name's earlier names (src/names.ts). A retired name is never in it. */
  names: Names
  /** Each property with limits: [low, high] in its unit. */
  limits: Record<string, { allowed: [number, number] }>
  /** Each property's unit ("" when it has none), so that a value is never carried into another unit. */
  units: Record<string, string>
  /** sha256 over all of the above. */
  digest: string
}
const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
/** A SHA-256 digest as the package writes it: 64 small hexadecimal digits. */
export const HEX = /^[0-9a-f]{64}$/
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
 *  when absent); `build` is a further name its owner looks it up by. */
export function release(lib: Library, ref: string, o: { id?: string; build?: string } = {}): Release | Finding[] {
  const c = find(lib, ref), faults = check(lib, ref).filter(f => f.level === 'error')
  if (!c || faults.length) return faults
  const component = JSON.parse(digestInput(lib, ref)), lock: Record<string, string> = {}, files: Record<string, string> = {}
  for (const [id, t] of entries(component)) { lock[id] = sha(canonical(t)); filesOf(id, t, files) }
  const held = names(lib, c), limits: Release['limits'] = {}, units: Release['units'] = {}
  for (const n of Object.keys(held.property)) {
    const d = declOf(lib, c, n)
    units[n] = d?.unit ?? ''
    if (d?.allowed) limits[n] = { allowed: d.allowed }
  }
  const r = { format: FORMAT, id: o.id ?? c.id, type: c.id, component, lock, files, ...(o.build !== undefined ? { build: o.build } : {}), names: held, limits, units }
  return { ...r, digest: releaseDigest(r) }
}

/** A stored release opened by its pin: the release, or what is wrong. The pin must name it, its record must give its digest,
 *  and every type of its lock must be the type frozen in it. */
export function open(stored: unknown, pin: Pin): { release: Release } | { problem: string } {
  const r = stored as Release
  if (!isObj(r) || !(FORMATS as readonly unknown[]).includes(r.format) || !str(r.id) || !str(r.type) || !HEX.test(String(r.digest)) || !isObj(r.lock) || !isObj(r.names) || !isObj(r.limits) || !isObj(r.units) || (r.build !== undefined && !str(r.build)))
    return { problem: `what is stored for ${pin.id} is not a release of a known format (${FORMATS.join(', ')})` }
  if (r.id !== pin.id) return { problem: `the release is of ${r.id}, not of ${pin.id}` }
  if (r.digest !== pin.digest) return { problem: `${pin.id}: the pin names ${pin.digest.slice(0, 12)}, the release is ${r.digest.slice(0, 12)}` }
  if (releaseDigest(r) !== r.digest) return { problem: `${pin.id} ${r.digest.slice(0, 12)} has changed since it was released` }
  const types = entries(r.component)
  if (types.length !== Object.keys(r.lock).length || types.some(([id, t]) => r.lock[id] !== sha(canonical(t)))) return { problem: `${pin.id} ${r.digest.slice(0, 12)}: its lock does not match the types frozen in it` }
  return { release: r }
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
  /** Why it cannot follow: a held name that is gone, a held value whose property is in another unit now. When it is not empty
   *  nothing else may be applied. */
  refused: string[]
}

/** The explicit conversion of what a document holds from one release to another: each held name through the new release's
 *  earlier names, each held value set within the new limits. It refuses when a held name is gone, or when a held value's property is in another
 *  unit in the new release than in the old. Nothing is changed in place. */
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
    out.refused.push(`${to.id} has no ${kind} "${n}"${next.length ? `; ${next.join(' and ')} each name it as an earlier name` : ''}`)
  }
  name('type', from.type)
  for (const h of held.names ?? []) if (KINDS.includes(h.kind)) name(h.kind, h.name); else out.refused.push(`"${h.kind}" is not a kind of name a release holds`)
  for (const [n, v] of Object.entries(held.values ?? {})) {
    const m = name('property', n), lim = m === undefined ? undefined : to.limits[m]?.allowed
    if (m === undefined) continue
    const was = from.units[n] ?? '', now = to.units[m] ?? ''
    if (was !== now) { out.refused.push(`"${n}" is in ${was || 'no unit'} in ${from.id}, in ${now || 'no unit'} in ${to.id}`); continue }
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
