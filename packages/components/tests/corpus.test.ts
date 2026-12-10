// The conformance corpus: each folder under fixtures/corpus holds one or more roots and a case.toml of answers.
// The same corpus runs from Leitbild and from Synergon's checked copy.
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { assembly, body, carried, check, digest, ends, find, follow, read, release, resolve, show, tree, type Kind, type Library, type Offer, type Release } from '../src/index.ts'

type Case = {
  roots: string[]
  resolve?: { ref: string; name: string; status: string; value?: unknown; unit?: string; class?: string; from?: string; flags?: number }[]
  check?: { ref: string; complete?: boolean; codes: string[]; warnings?: number; texts?: string[] }[]
  library?: { codes: string[] }
  digest?: { ref: string; roots: string[]; other: string[]; other_ref?: string; same: boolean; missing?: boolean }[]
  show?: { ref: string; contains: string[] }
  body?: { ref: string; frames: number; joints: number; ports: number; shape: number; carried: Record<string, number> }[]
  assembly?: { ref: string; parts: number; connections: number }[]
  release?: { ref: string; roots?: string[]; id?: string; lock?: string[]; files?: string[]; limits?: string[]; names?: string[]; refused?: string[] }[]
  place?: { doc: string; codes: string[]; texts?: string[]; order?: string[]; parents?: Record<string, string>; unplaced?: string[]; poses?: Record<string, number[]> }[]
  ends?: { doc: string; connections: string; codes: string[]; texts?: string[] }[]
  follow?: { from: At; to: At; names?: [Kind, string][]; values?: Record<string, number | number[]>; renamed?: number; clamped?: number; after?: Record<string, unknown>; renames?: Record<string, string>; refused: string[] }[]
}
type At = { roots: string[]; ref: string }
// What a type offers a document, here from the library: its frames (and whether a joint moves each) and its ports. An app
// answers from its own source; Synergon from the locked release.
const offers = (lib: Library) => (is: string): Offer | undefined => {
  if (!find(lib, is)) return undefined
  const b = body(lib, is)
  const moves = (n: string): boolean => { for (let f = b.frames[n], i = 0; f && i < 99; f = b.frames[f.parent], i++) if (f.joint) return true; return false }
  return {
    frames: Object.fromEntries(Object.keys(b.frames).map(n => [n, { jointAbove: moves(n) }])),
    ports: Object.fromEntries(Object.entries(b.ports).map(([n, p]) => [n, { count: p.count ?? 1 }])),
  }
}
const corpus = join(import.meta.dir, '..', 'fixtures', 'corpus')

for (const name of readdirSync(corpus).sort()) {
  const dir = join(corpus, name), c = Bun.TOML.parse(readFileSync(join(dir, 'case.toml'), 'utf8')) as Case
  const lib = read(c.roots.map(r => join(dir, r)))
  describe(name, () => {
    for (const r of c.resolve ?? []) test(`resolve ${r.ref} ${r.name}`, () => {
      const a = resolve(lib, r.ref, r.name)
      expect(a.status).toBe(r.status as never)
      if (typeof r.value === "number") expect(a.value as number).toBeCloseTo(r.value, 9)
      else if (r.value !== undefined) expect(a.value).toEqual(r.value)
      for (const k of ['unit', 'from'] as const) if (r[k] !== undefined) expect(a[k]).toBe(r[k])
      if (r.class !== undefined) expect(a.stmt?.class).toBe(r.class)
      if (r.flags !== undefined) expect(a.flags.length).toBe(r.flags)
      expect(a.trail.length).toBeGreaterThan(0)
    })
    for (const k of c.check ?? []) test(`check ${k.ref}${k.complete ? ' complete' : ''}`, () => {
      const f = check(lib, k.ref, k.complete)
      expect(f.map(x => x.code).sort()).toEqual([...k.codes].sort())
      expect(f.filter(x => x.level === 'warn').length).toBe(k.warnings ?? 0)
      for (const x of f) expect(x.text.length).toBeGreaterThan(10)
      for (const t of k.texts ?? []) expect(f.map(x => x.text).join('\n')).toContain(t)
    })
    if (c.library) test('library findings', () => {
      for (const code of c.library!.codes) expect(lib.findings.map(f => f.code)).toContain(code)
    })
    for (const g of c.digest ?? []) test(`digest ${g.ref} ${g.same ? 'same' : 'differs'}`, () => {
      const at = (rs: string[], ref = g.ref) => digest(read(rs.map(r => join(dir, r))), ref)
      expect(at(g.roots)).toMatch(g.missing ? /^$/ : /^[0-9a-f]{64}$/)
      expect(at(g.roots) === at(g.other, g.other_ref)).toBe(g.same)
      expect(at(g.roots)).toBe(at(g.roots))
    })
    for (const b of c.body ?? []) test(`sections of ${b.ref}`, () => {
      const x = body(lib, b.ref), frames = Object.values(x.frames)
      expect([frames.length, frames.filter(f => f.joint).length, Object.keys(x.ports).length, Object.keys(x.shape).length]).toEqual([b.frames, b.joints, b.ports, b.shape])
      expect(carried(lib, b.ref)).toEqual(b.carried)
    })
    for (const a of c.assembly ?? []) test(`parts of ${a.ref}`, () => {
      const x = assembly(lib, a.ref)
      expect([Object.keys(x.parts).length, Object.keys(x.connections).length, x.findings]).toEqual([a.parts, a.connections, []])
    })
    const made = (roots: string[], ref: string, id?: string) => release(read(roots.map(r => join(dir, r))), ref, id ? { id } : {})
    for (const r of c.release ?? []) test(`release ${r.ref}${r.refused ? ' refused' : ''}`, () => {
      const x = made(r.roots ?? c.roots, r.ref, r.id)
      if (r.refused) return expect(Array.isArray(x) ? x.map(f => f.code).sort() : x).toEqual([...r.refused].sort())
      if (Array.isArray(x)) throw new Error(x.map(f => f.text).join('; '))
      expect([x.id, x.type, x.digest]).toEqual([r.id ?? r.ref, r.ref, (made(r.roots ?? c.roots, r.ref, r.id) as Release).digest])
      expect(x.digest).toMatch(/^[0-9a-f]{64}$/)
      if (r.lock) expect(Object.keys(x.lock).sort()).toEqual([...r.lock].sort())
      if (r.files) expect(Object.keys(x.files).sort()).toEqual([...r.files].sort())
      if (r.limits) expect(Object.keys(x.limits).sort()).toEqual([...r.limits].sort())
      for (const n of r.names ?? []) { const [k, rest] = n.split(':') as [Kind, string], [name, old] = rest.split('<'); expect(x.names[k][name!]).toContain(old!) }
    })
    for (const [i, k] of (c.follow ?? []).entries()) test(`follow ${i + 1}: ${k.from.ref} ${k.from.roots.join('+')} to ${k.to.ref} ${k.to.roots.join('+')}`, () => {
      const [a, b] = [made(k.from.roots, k.from.ref), made(k.to.roots, k.to.ref)] as Release[]
      const x = follow(a!, b!, { names: (k.names ?? []).map(([kind, name]) => ({ kind, name })), values: k.values ?? {} })
      expect(x.refused).toEqual(k.refused)
      expect(x.pin).toEqual({ id: b!.id, digest: b!.digest })
      if (k.renamed !== undefined) expect(x.counts.renamed).toBe(k.renamed)
      if (k.clamped !== undefined) expect(x.counts.clamped).toBe(k.clamped)
      if (k.after) expect(x.values).toEqual(k.after as never)
      if (k.renames) expect(x.renamed).toEqual(k.renames)
    })
    const json = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'))
    for (const p of c.place ?? []) test(`place ${p.doc}`, () => {
      const x = tree(json(p.doc), offers(lib))
      expect(x.findings.map(f => f.code)).toEqual(p.codes)
      for (const f of x.findings) expect(f.text.length).toBeGreaterThan(10)
      for (const s of p.texts ?? []) expect(x.findings.map(f => f.text).join('\n')).toContain(s)
      if (p.order) expect([...x.parts.keys()]).toEqual(p.order)
      for (const [id, parent] of Object.entries(p.parents ?? {})) expect(x.parts.get(id)?.parent).toBe(parent || undefined)
      for (const id of p.unplaced ?? []) expect(x.parts.get(id)?.pose).toBeUndefined()
      for (const [id, want] of Object.entries(p.poses ?? {})) {
        const at = x.parts.get(id)?.pose
        if (!at) throw new Error(`${id} has no pose`)
        for (const i of [0, 1, 2]) expect(at.pos[i]!).toBeCloseTo(want[i]!, 12)
        expect(at.turn).toBe(want[3]!)
      }
    })
    for (const e of c.ends ?? []) test(`ends ${e.connections}`, () => {
      const x = ends(tree(json(e.doc), offers(lib)), json(e.connections), offers(lib))
      expect(x.map(f => f.code)).toEqual(e.codes)
      for (const f of x) expect(f.text.length).toBeGreaterThan(10)
      for (const s of e.texts ?? []) expect(x.map(f => f.text).join('\n')).toContain(s)
    })
    if (c.show) test(`show ${c.show.ref}`, () => {
      const page = show(lib, c.show!.ref)
      for (const s of c.show!.contains) expect(page).toContain(s)
    })
  })
}
