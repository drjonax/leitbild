// Renames and retired names. `was = ["old"]` on a type, a property, a frame or a port names what it was called before; a
// root's library.toml may list `retired` names, which nothing uses again. When roots are read, every reference to an old
// type or property is read once as its new name, with a warning that says what to write: an `is`, a part's `is`, and a
// statement of a property that a type above now declares under another name. An old or retired name still in use is a fault.
// A release keeps the names with their earlier ones (src/release.ts), so that `follow` can carry a document across a rename.
import { has, isObj, lineage, str, type Comp, type Finding, type Library } from './model.ts'
import { body } from './sections.ts'

export const KINDS = ['type', 'property', 'frame', 'port'] as const
export type Kind = typeof KINDS[number]
/** What a document may hold of a type, by kind, each name with its earlier names: the type itself, the properties of it and of
 *  the types above it, its own frames and ports. */
export type Names = Record<Kind, Record<string, string[]>>

export function names(lib: Library, c: Comp): Names {
  const b = body(lib, c), map = () => Object.create(null) as Record<string, string[]>
  const out: Names = { type: Object.assign(map(), { [c.id]: c.was ?? [] }), property: map(), frame: map(), port: map() }
  for (const x of lineage(lib, c)) for (const [n, p] of Object.entries(x.props)) out.property[n] = [...new Set([...out.property[n] ?? [], ...p.decl.was ?? []])]
  for (const [n, f] of Object.entries(b.frames)) out.frame[n] = f.was ?? []
  for (const [n, p] of Object.entries(b.ports)) out.port[n] = p.was ?? []
  return out
}

/** The library with every reference read through the renames, and the faults and warnings of names added to its findings. */
export function renamed(lib: Library): Library {
  const { comps, findings } = lib, all = [...comps.values()].flatMap(c => [c, ...Object.values(c.types)])
  if (lib.words.retired) lib.words.retired = [...new Set(lib.words.retired)].sort()
  const retired = new Set(lib.words.retired ?? [])
  const say = (c: Comp, code: string, text: string, level: Finding['level'] = 'error') =>
    findings.push({ level, code, where: c.id.includes('/') ? `${c.files[0]} [types.${c.id.split('/')[1]}]` : c.files[0]!, text })
  // a type's old names, each to its one successor; a name claimed twice has none, whatever the order of the files
  const claims = new Map<string, Comp[]>(), to = new Map<string, string>()
  for (const c of comps.values()) for (const old of c.was ?? []) claims.set(old, [...claims.get(old) ?? [], c])
  for (const [old, by] of claims) {
    if (comps.has(old)) for (const c of by) say(c, 'was-in-use', `was: "${old}" is still the name of a component; an earlier name is never used again`)
    else if (by.length > 1) for (const c of by) say(c, 'was-twice', `was: "${old}" is an earlier name of ${by.map(x => x.id).join(' and ')}; an earlier name has one successor`)
    else to.set(old, by[0]!.id)
  }
  const type = (c: Comp, at: string, x: unknown, put: (n: string) => void) => {
    const n = str(x) && !comps.has(x) ? to.get(x) : undefined
    if (n) { put(n); say(c, 'old-name', `${at}"${x}": that type is now called "${n}"; write ${at}"${n}"`, 'warn') }
  }
  for (const c of all) {
    type(c, 'is = ', c.is, n => c.is = n)
    for (const m of c.more) if (isObj(m.parts)) for (const [k, p] of Object.entries(m.parts)) if (isObj(p)) type(c, `parts.${k}: is = `, p.is, n => p.is = n)
  }
  // a statement under a property's old name, made where a type above declares it under its new one
  for (const c of all) {
    const above = lineage(lib, c).slice(1), now = new Map<string, string>()
    for (const x of above) for (const [n, p] of Object.entries(x.props)) for (const old of p.decl.was ?? []) now.set(old, now.has(old) && now.get(old) !== n ? '' : n)
    for (const n of Object.keys(c.props)) {
      const m = now.get(n)
      if (!m || above.some(x => has(x.props, n))) continue
      if (has(c.props, m)) { say(c, 'stated-twice', `"${n}" is the earlier name of "${m}", and both are stated; keep "${m}"`); continue }
      c.props[m] = c.props[n]!
      delete c.props[n]
      say(c, 'old-name', `"${n}": that property is now called "${m}"; state it as "${m}"`, 'warn')
    }
  }
  // earlier names of members: never a name in use, each with one successor; and no retired name anywhere
  for (const c of all) {
    const ns = names(lib, c), own = { ...ns, property: Object.fromEntries(Object.entries(c.props).map(([n, p]) => [n, p.decl.was ?? []])) }
    if (!c.id.includes('/') && retired.has(c.id)) say(c, 'retired', `"${c.id}" is a retired name (library.toml); give the component another name`)
    for (const k of ['property', 'frame', 'port'] as const) {
      const seen = new Map<string, string>()
      for (const [n, olds] of Object.entries(own[k])) {
        if (retired.has(n)) say(c, 'retired', `${k} "${n}" is a retired name (library.toml); give it another name`)
        for (const old of olds) {
          if (has(ns[k], old)) say(c, 'was-in-use', `${k} "${n}": its earlier name "${old}" is still a ${k} here; an earlier name is never used again`)
          else if (seen.has(old)) say(c, 'was-twice', `${k} "${n}": "${old}" is also an earlier name of "${seen.get(old)}"; an earlier name has one successor`)
          seen.set(old, n)
        }
      }
    }
  }
  return lib
}
