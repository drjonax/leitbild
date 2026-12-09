// Parts and connections: what a component is made of and how its parts join. Pure: parsed tables in, answers out.
// A component states them on itself; a derived type does not show its base's yet, but holds them in a cycle check.
import { find, has, isObj, lineage, str, type Comp, type Finding, type Library } from './model.ts'
import { body, check as checkSections } from './sections.ts'

/** A part's or a connection's name (see bad-name below). */
export const PART = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/
/** is: a library type, or "./<name>" a local type; with no is a part is only named. ports: the part's own, beside its type's. */
export type Part = { is?: string; label?: string; ports: Record<string, { kind: string; dir: string }> }
export type End = { part: string; port: string }
export type Connection = { a: End; b: End }
export type Assembly = { parts: Record<string, Part>; connections: Record<string, Connection>; findings: Finding[] }

/** The parts and connections of one component, every file merged, with their faults. */
export function assembly(lib: Library, ref: string | Comp): Assembly {
  const c = str(ref) ? find(lib, ref) : ref, out: Assembly = { parts: {}, connections: {}, findings: [] }
  for (const m of c?.more ?? []) {
    const fault = (code: string, text: string) => out.findings.push({ level: 'error', code, where: m.file, text })
    const words = (t: object, list: string[], at: string) => {
      for (const k of Object.keys(t)) if (!list.includes(k)) fault('unknown-key', `${at}"${k}" is not a word here; the words are ${list.join(', ')}`)
    }
    const each = (s: 'parts' | 'connections', put: (n: string, t: Record<string, any>, at: string) => void) => {
      if (m[s] === undefined) return
      if (!isObj(m[s])) return fault('bad-shape', `[${s}] holds named tables`)
      for (const [n, t] of Object.entries(m[s])) {
        const at = `${s}.${n}: `
        if (!PART.test(n)) fault('bad-name', `${at}name it with a letter or digit, then letters, digits, dots, colons, hyphens or underscores`)
        else if (!isObj(t)) fault('bad-shape', `${at}write it as a table [${s}."${n}"]`)
        else if (has(out[s], n)) fault('stated-twice', `${at}stated again; state it in one file`)
        else put(n, t, at)
      }
    }
    each('parts', (n, t, at) => {
      words(t, ['is', 'label', 'ports'], at)
      const p: Part = { ports: {} }
      if (t.is !== undefined) str(t.is) && t.is ? p.is = t.is : fault('bad-shape', `${at}is names a type, or "./<name>" a local type`)
      if (t.label !== undefined) str(t.label) ? p.label = t.label : fault('bad-shape', `${at}label is a text`)
      for (const [k, x] of Object.entries(isObj(t.ports) ? t.ports : t.ports === undefined ? {} : { '': 0 })) {
        if (isObj(x) && str(x.kind) && x.kind && ['in', 'out', 'both'].includes(x.dir) && Object.keys(x).length === 2) p.ports[k] = { kind: x.kind, dir: x.dir }
        else fault('bad-port', `${at}ports holds { kind = "<word>", dir = "in", "out" or "both" } for each of its own ports`)
      }
      out.parts[n] = p
    })
    each('connections', (n, t, at) => {
      words(t, ['a', 'b'], at)
      const end = (e: unknown): e is End => isObj(e) && str(e.part) && str(e.port) && Object.keys(e).length === 2
      if (end(t.a) && end(t.b)) out.connections[n] = { a: { part: t.a.part, port: t.a.port }, b: { part: t.b.part, port: t.b.port } }
      else fault('bad-connection', `${at}a and b are each { part = "<part>", port = "<port>" }`)
    })
  }
  return out
}

/** The type a part is: "./name" a local type of c, any other name a library type. */
export const typeOf = (lib: Library, c: Comp, p: Part): Comp | undefined =>
  p.is === undefined ? undefined : p.is.startsWith('./') ? (has(c.types, p.is.slice(2)) ? c.types[p.is.slice(2)] : undefined) : lib.comps.get(p.is)

/** What a component holds, through bases, local types and parts, each with its path. */
const within = (lib: Library, c: Comp, path = [c.id], out = new Map<Comp, string[]>()): Map<Comp, string[]> => {
  for (const b of lineage(lib, c)) {
    if (b !== c) { path = [...path, b.id]; out.has(b) || out.set(b, path) }
    for (const t of [b, ...Object.values(b.types)]) for (const p of Object.values(assembly(lib, t).parts)) {
      const y = typeOf(lib, b, p), at = [...path, ...(t === b ? [] : [t.id]), y?.id ?? '']
      if (y && !out.has(y)) { out.set(y, at); within(lib, y, at, out) }
    }
  }
  return out
}

/** The sections' check, and the faults of parts: a part of no type, a connection to a part or port not there, a
 *  component that is a part of itself. A part has the ports of its type's lineage, and its own. */
export function check(lib: Library, ref: string, complete = false): Finding[] {
  const out = checkSections(lib, ref, complete), c = find(lib, ref)
  if (!c) return out
  const cycle = within(lib, c).get(c)
  if (cycle) out.push({ level: 'error', code: 'part-cycle', where: c.more[0]?.file ?? c.files[0]!, text: `parts: ${c.id} is a part of itself, through ${cycle.join(' > ')}; a part may not hold what holds it` })
  for (const t of [c, ...Object.values(c.types)]) {
    const a = assembly(lib, t), ports = new Map<string, string[]>()
    for (const [n, p] of Object.entries(a.parts)) {
      const ty = typeOf(lib, c, p)
      if (p.is !== undefined && !ty) a.findings.push({ level: 'error', code: 'no-type', where: t.more[0]!.file, text: `parts.${n}: its type "${p.is}" does not exist; name a library type, or "./<name>" for one under [types]` })
      ports.set(n, [...(ty ? lineage(lib, ty).flatMap(x => Object.keys(body(lib, x).ports)) : []), ...Object.keys(p.ports)])
    }
    for (const [n, k] of Object.entries(a.connections)) for (const e of [k.a, k.b]) {
      const at = ports.get(e.part), text = !at ? `"${e.part}" is not a part here; add it under [parts]` : at.includes(e.port) ? '' : `part "${e.part}" has no port "${e.port}"; its ports are ${at.join(', ') || 'none'}`
      if (text) a.findings.push({ level: 'error', code: at ? 'no-port' : 'no-part', where: t.more[0]!.file, text: `connections.${n}: ${text}` })
    }
    out.push(...a.findings)
  }
  return out
}
