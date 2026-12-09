// The reader: folders of TOML become the model. The only file that touches the disk.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { component, earlier, has, isObj, merge, type Comp, type Finding, type Library, type Words } from './model.ts'
import { renamed } from './names.ts'

const toml = (file: string): any => Bun.TOML.parse(readFileSync(file, 'utf8'))

/** Roots read as one library. A root holds an optional library.toml ([units], [roles], retired) and one folder per component.
 *  Every reference is then read through the renames (src/names.ts). */
export function read(roots: string[]): Library {
  const findings: Finding[] = [], comps = new Map<string, Comp>(), names = new Set<string>()
  const words: Words = { units: Object.assign(Object.create(null), toml(join(import.meta.dir, 'units.toml'))), roles: Object.create(null) }
  const fault = (code: string, where: string, text: string, level: Finding['level'] = 'error') => findings.push({ level, code, where, text })
  const list = (dir: string, at: string) => { try { return readdirSync(dir).filter(n => !n.startsWith('.')).sort() } catch (e) { fault('unreadable', at, String(e).slice(0, 120)); return [] } }
  for (const root of roots) {
    const name = basename(root), lf = join(root, 'library.toml'), at = `${name}/library.toml`
    if (!existsSync(root) || !statSync(root).isDirectory()) { fault('no-root', name, `${root} is not a folder`); continue }
    if (names.has(name)) { fault('same-root-name', name, `two roots are named "${name}"; give each root its own folder name`); continue }
    names.add(name)
    if (existsSync(lf)) {
      let w: any = {}
      try { w = toml(lf) } catch (e) { fault('not-toml', at, 'not readable TOML: ' + String(e).slice(0, 120)) }
      for (const k of Object.keys(w)) if (!['units', 'roles', 'retired'].includes(k)) fault('unknown-key', at, `"${k}" is not a word here; the words are units, roles, retired`)
      if (w.retired !== undefined) earlier(w.retired) ? (words.retired ??= []).push(...w.retired) : fault('bad-retired', at, 'retired lists names never used again: retired = ["old-name"]')
      for (const [kind, list] of [['units', words.units], ['roles', words.roles]] as const) {
        for (const [k, d] of Object.entries(isObj(w[kind]) ? w[kind] : {})) {
          const ok = kind === 'roles' ? isObj(d) : isObj(d) && typeof d.of === 'string' && (d.factor === undefined || (Number.isFinite(d.factor) && d.factor > 0)) && k !== '?' && Object.keys(d).every(x => x === 'of' || x === 'factor')
          if (!ok) fault(`bad-${kind.slice(0, -1)}`, at, kind === 'roles' ? `role "${k}" is a table: [roles.${k}]` : `unit "${k}" is { of = "<sort>", factor = <a number above 0> }`)
          else if (has(list, k) && (kind === 'roles' ? JSON.stringify(list[k]) !== JSON.stringify(d) : (list[k] as any).of !== d.of || (list[k] as any).factor !== d.factor)) fault(`${kind.slice(0, -1)}-redefined`, at, `"${k}" is already defined differently; a root may add ${kind}, never change one`)
          else (list as Record<string, unknown>)[k] = d
        }
      }
    }
    for (const id of list(root, name)) {
      if (!statSync(join(root, id), { throwIfNoEntry: false })?.isDirectory()) { if (id !== 'library.toml') fault('stray-file', `${name}/${id}`, 'only library.toml and component folders belong at the top of a root; this file is not read', 'warn'); continue }
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) { fault('bad-name', `${name}/${id}`, 'name a component folder in small letters, digits and hyphens'); continue }
      for (const f of list(join(root, id), `${name}/${id}`)) {
        const file = `${name}/${id}/${f}`
        if (!f.endsWith('.toml')) { fault('stray-file', file, 'only .toml files directly in the component folder are read; this one is not', 'warn'); continue }
        let raw: unknown
        try { raw = toml(join(root, id, f)) } catch (e) { fault('not-toml', file, 'not readable TOML: ' + String(e).slice(0, 120)); continue }
        const c = component(id, raw, file, findings)
        comps.set(id, comps.has(id) ? merge(comps.get(id)!, c, findings) : c)
      }
    }
  }
  return renamed({ comps, words, findings })
}
