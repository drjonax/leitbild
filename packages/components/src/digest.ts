// The type digest: sha256 over the meaning of a type. It covers the type, its base chain, every local type and its chain,
// their frames, ports, shape and carried sections, and the word lists. File names are left out, so moving a statement to
// another file does not change it.
import { find, isObj, lineage, type Comp, type Library } from './model.ts'
import { body } from './sections.ts'

/** Canonical JSON: sorted keys. */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`
  if (isObj(x)) return `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`
  if (x instanceof Date) return JSON.stringify(x.toISOString())
  return JSON.stringify(x) ?? 'null'
}
const props = (t: Comp) => Object.fromEntries(Object.entries(t.props).map(([n, p]) => [n, { decl: p.decl, stmts: p.stmts.map(({ file, ...s }) => canonical(s)).sort() }]))
/** What the digest covers; empty when there is no such component. */
export function digestInput(lib: Library, ref: string): string {
  const all = new Set<Comp>(), take = (t: Comp) => { for (const x of lineage(lib, t)) if (!all.has(x)) { all.add(x); Object.values(x.types).forEach(take) } }
  const c = find(lib, ref)
  if (!c) return ''
  take(c)
  const meaning = [...all].map(t => {
    const { findings, ports, ...more } = body(lib, t)
    return {
      id: t.id, label: t.label, is: t.is, roles: t.roles, props: props(t),
      ...(t.more.length ? { more: { ...more, ports: Object.fromEntries(Object.entries(ports).map(([n, p]) => [n, { ...p, props: props(p.props) }])) } } : {}),
    }
  }).sort((a, b) => a.id < b.id ? -1 : 1)
  return canonical({ types: meaning, words: lib.words })
}
/** The sha256 of digestInput, or '' when there is no such component. */
export const digest = (lib: Library, ref: string): string => {
  const input = digestInput(lib, ref)
  return input && new Bun.CryptoHasher('sha256').update(input).digest('hex')
}
