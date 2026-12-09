// The conformance corpus: each folder under fixtures/corpus holds one or more roots and a case.toml of answers.
// The same corpus runs from Leitbild and from Synergon's checked copy.
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { assembly, body, carried, check, digest, read, resolve, show } from '../src/index.ts'

type Case = {
  roots: string[]
  resolve?: { ref: string; name: string; status: string; value?: unknown; unit?: string; class?: string; from?: string; flags?: number }[]
  check?: { ref: string; complete?: boolean; codes: string[]; warnings?: number; texts?: string[] }[]
  library?: { codes: string[] }
  digest?: { ref: string; roots: string[]; other: string[]; other_ref?: string; same: boolean; missing?: boolean }[]
  show?: { ref: string; contains: string[] }
  body?: { ref: string; frames: number; joints: number; ports: number; shape: number; carried: Record<string, number> }[]
  assembly?: { ref: string; parts: number; connections: number }[]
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
    if (c.show) test(`show ${c.show.ref}`, () => {
      const page = show(lib, c.show!.ref)
      for (const s of c.show!.contains) expect(page).toContain(s)
    })
  })
}
