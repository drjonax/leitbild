// The component library's pure model: parsed tables in, answers out. No file, clock or runtime.
export type Finding = { level: 'error' | 'warn'; code: string; where: string; text: string }
/** A value someone stated, with how it is known. `file` is "<root>/<component>/<file>.toml". */
export type Stmt = { value: unknown; unit?: string; class?: string; evidence?: unknown; made?: string; checked?: unknown; range?: number; replaces?: string; file: string }
/** What one scope declares; `limitUnit` is the unit its limits were written in. */
export type Decl = { unit?: string; allowed?: [number, number]; limitUnit?: string; required?: boolean; label?: string; was?: string[] }
export type Comp = {
  id: string; label?: string; is?: string; was?: string[]; roles: string[]; props: Record<string, { decl: Decl; stmts: Stmt[] }>
  types: Record<string, Comp>; files: string[]
  /** Sections the model does not read (src/sections.ts, src/parts.ts), one entry per file, with that file's name and [origin]. */
  more: Record<string, any>[]
}
/** retired: names never used again (library.toml), present only when a root lists one. */
export type Words = { units: Record<string, { of: string; factor?: number }>; roles: Record<string, unknown>; retired?: string[] }
export type Library = { comps: Map<string, Comp>; words: Words; findings: Finding[] }
export type Answer = {
  status: 'value' | 'unset' | 'contested' | 'out-of-limits' | 'wrong-unit' | 'undeclared' | 'no-such-component'
  value?: unknown; unit?: string; range?: number; from?: string; stmt?: Stmt; trail: string[]; flags: string[]
}

export const CLASSES = ['measured', 'document', 'photo', 'computed', 'assumed', 'invented', 'unsourced', 'decided']
const RANKED = CLASSES.slice(0, 7) // strongest first; "decided" is a choice, not a claim, and is not ranked
const MADE = ['person', 'agent', 'generated']
export const MORE = ['frames', 'ports', 'shape', 'carried', 'parts', 'connections']
const HEAD = ['label', 'is', 'was', 'roles', 'origin', 'properties', 'types', ...MORE]
const ORIGIN = ['made', 'class', 'evidence', 'checked']
const FIELDS = ['value', 'unit', 'class', 'evidence', 'range', 'allowed', 'required', 'replaces', 'made', 'label', 'was']
export const isObj = (x: unknown): x is Record<string, any> => {
  const p = !!x && typeof x === 'object' && Object.getPrototypeOf(x)
  return p === Object.prototype || p === null
}
export const str = (x: unknown): x is string => typeof x === 'string'
export const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
export const has = (o: object, k: string) => Object.hasOwn(o, k)
/** What a value may be: a word, a finite number, true or false, or a list of those. */
const plain = (x: unknown): boolean => str(x) || num(x) || typeof x === 'boolean' || (Array.isArray(x) && x.every(plain))
export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
/** was: the earlier names of a type or member, at least one. */
export const earlier = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(y => str(y) && y !== '')
const PROP = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/ // a property name may hold dots: an owner app's own keys
const SHAPE: Record<string, [(x: unknown) => boolean, string]> = {
  unit: [str, 'a text'], label: [str, 'a text'], replaces: [str, 'a file name'], required: [x => typeof x === 'boolean', 'true or false'],
  range: [x => num(x) && x >= 0, 'a number, zero or more'],
  was: [x => earlier(x), 'a list of earlier names'],
  allowed: [x => Array.isArray(x) && x.length === 2 && x.every(num) && x[0]! <= x[1]!, '[low, high]: two numbers, low first'],
}

/** "60 s" is 60 in seconds. Anything else is a value as written. */
export function quantity(x: unknown): { value: unknown; unit?: string } {
  const m = str(x) ? /^([-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?) (\S+)$/i.exec(x) : null
  return m ? { value: Number(m[1]), unit: m[2]! } : { value: x }
}

/** One parsed file becomes a component; a local type inherits its document's [origin]. */
export function component(id: string, raw: unknown, file: string, f: Finding[], inherited: Record<string, any> = {}): Comp {
  const c: Comp = { id, roles: [], props: Object.create(null), types: Object.create(null), files: [file], more: [] }, local = id.includes('/')
  const where = local ? `${file} [types.${id.split('/')[1]}]` : file
  const add = (code: string, text: string) => f.push({ level: 'error', code, where, text })
  const shape = (ok: boolean, text: string) => { if (!ok) add('bad-shape', text); return ok }
  const words = (t: Record<string, any>, list: string[], at: string) => {
    for (const k of Object.keys(t)) if (!list.includes(k)) add('unknown-key', `${at}"${k}" is not a word here; the words are ${list.join(', ')}`)
  }
  if (!shape(isObj(raw), 'not a table')) return c
  const r = raw as Record<string, any>
  words(r, local ? HEAD.filter(k => k !== 'types') : HEAD, '')
  if (r.label !== undefined && shape(str(r.label), 'label is a text')) c.label = r.label
  if (r.is !== undefined && shape(str(r.is), 'is names one component')) c.is = r.is
  if (r.was !== undefined && shape(earlier(r.was), 'was is a list of earlier names')) c.was = r.was
  if (r.roles !== undefined && shape(Array.isArray(r.roles) && r.roles.every(str), 'roles is a list of words')) c.roles = r.roles
  const own = isObj(r.origin) ? r.origin : (shape(r.origin === undefined, '[origin] is a table'), {})
  words(own, ORIGIN, '[origin] ')
  const told = (x: unknown) => (str(x) && x.trim() !== '') || (Array.isArray(x) && x.length > 0 && x.every(told))
  if (own.checked !== undefined && !shape(isObj(own.checked) && told(own.checked.by) && /^\d{4}-\d\d-\d\d/.test(String(own.checked.on?.toJSON?.())), '[origin] checked is { by = "who", on = 2026-12-09 }')) delete own.checked
  if (own.evidence !== undefined && !shape(told(own.evidence), '[origin] evidence is a text that says where the values come from')) delete own.evidence
  const origin = { ...inherited, ...own }, m = Object.fromEntries(MORE.filter(k => r[k] !== undefined).map(k => [k, r[k]]))
  if (Object.keys(m).length) c.more.push({ ...m, file, origin })
  const known = (t: Record<string, any>, at: string) => {
    for (const [k, list] of [['class', CLASSES], ['made', MADE]] as const)
      if (t[k] !== undefined && !list.includes(t[k])) add(`bad-${k}`, `${at}${k} "${t[k]}" is not one of ${list.join(', ')}`)
  }
  known(own, '[origin] ')
  const props = isObj(r.properties) ? r.properties : (shape(r.properties === undefined, '[properties] is a table'), {})
  let noMade = false
  for (const [name, v] of Object.entries(props)) {
    const at = `${name}: `
    if (!shape(PROP.test(name), `"${name}" is not a property name; begin with a letter or digit, then letters, digits, dots, hyphens or underscores`)) continue
    if (!shape(isObj(v) || plain(v), `${at}a value is a word, a finite number, true or false, a list of those, or a table of fields`)) continue
    const t: Record<string, any> = isObj(v) ? { ...v } : { value: v }
    words(t, FIELDS, at)
    for (const [k, [ok, what]] of Object.entries(SHAPE)) if (t[k] !== undefined && !shape(ok(t[k]), `${at}${k} is ${what}`)) delete t[k]
    if (t.value !== undefined && !shape(plain(t.value), `${at}value is a word, a finite number, true or false, or a list of those`)) delete t.value
    if (t.evidence !== undefined && !shape(told(t.evidence), `${at}evidence is a text that says where the value comes from`)) delete t.evidence
    known(t, at)
    // `unit = "..."` declares the property's unit; a unit written with the value says what that value is in.
    const q = quantity(t.value), unit: string | undefined = q.unit ?? t.unit, decl: Decl = {}
    const huge = q.unit !== undefined && !shape(num(q.value), `${at}"${t.value}" is too large a number`)
    if (t.unit !== undefined && t.unit !== '?') decl.unit = t.unit
    if (t.allowed) { decl.allowed = t.allowed; const lu = t.unit ?? q.unit; if (lu && lu !== '?') decl.limitUnit = lu }
    if (t.required !== undefined) decl.required = t.required
    if (t.label !== undefined) decl.label = t.label
    if (t.was !== undefined) decl.was = t.was
    const p = c.props[name] = { decl, stmts: [] as Stmt[] }
    if (t.value === undefined || huge) continue
    const s: Stmt = { value: q.value, file }
    if (unit !== undefined) s.unit = unit
    if (t.range !== undefined) s.range = t.range
    if (t.replaces !== undefined) s.replaces = t.replaces
    for (const k of ['class', 'evidence', 'made', 'checked'] as const) if ((t[k] ?? origin[k]) !== undefined) s[k] = t[k] ?? origin[k]
    if (!s.made) noMade = true
    p.stmts.push(s)
  }
  if (noMade) add('needs-made', '[origin] needs made = "person", "agent" or "generated"')
  if (r.types !== undefined && !local && shape(isObj(r.types), '[types] holds named tables')) for (const [n, t] of Object.entries(r.types))
    if (shape(NAME.test(n), `"${n}" is not a type name; begin with a letter or digit, then letters, digits, hyphens or underscores`)) c.types[n] = component(`${id}/${n}`, t, file, f, origin)
  return c
}

/** Files of one component read as one. A word or declaration stated twice, differently, is a fault, never file order. */
export function merge(a: Comp, b: Comp, f: Finding[]): Comp {
  const put = (dst: Record<string, any>, src: Record<string, any>, keys: string[], at = '') => {
    for (const k of keys) {
      if (src[k] === undefined) continue
      if (dst[k] === undefined) dst[k] = src[k]
      else if (JSON.stringify(dst[k]) !== JSON.stringify(src[k])) f.push({ level: 'error', code: 'stated-twice', where: b.files[0]!, text: `"${at}${k}" differs from ${a.files[0]}` })
    }
  }
  put(a, b, ['label', 'is', 'was'])
  if (b.roles.length) a.roles.length ? put(a, b, ['roles']) : a.roles = b.roles
  for (const [n, p] of Object.entries(b.props)) {
    const q = a.props[n] ??= { decl: {}, stmts: [] }
    put(q.decl, p.decl, ['unit', 'allowed', 'limitUnit', 'required', 'label', 'was'], `${n}.`)
    q.stmts.push(...p.stmts)
  }
  for (const [n, t] of Object.entries(b.types)) a.types[n] = a.types[n] ? merge(a.types[n], t, f) : t
  a.files.push(...b.files)
  a.more.push(...b.more)
  return a
}

/** A library type, or a local type written "document/name". */
export function find(lib: Library, ref: string): Comp | undefined {
  const [doc, local] = ref.split('/'), c = lib.comps.get(doc!)
  return local === undefined ? c : c && has(c.types, local) ? c.types[local] : undefined
}
/** The scopes, nearest first: a local type, its library type, that type's base. Stops at a cycle. */
export function lineage(lib: Library, c: Comp): Comp[] {
  const out = [c]
  for (let b = lib.comps.get(c.is!); b && !out.includes(b); b = lib.comps.get(b.is!)) out.push(b)
  return out
}

export function convert(w: Words, v: number, from: string, to: string): number | string {
  if (from === to) return v
  if (!has(w.units, from) || !has(w.units, to)) return `the unit "${!has(w.units, from) ? from : to}" is unknown`
  const a = w.units[from]!, b = w.units[to]!
  if (a.of !== b.of) return `"${from}" is a ${a.of}, not a ${b.of} like "${to}"`
  return a.factor === undefined || b.factor === undefined ? `"${from}" cannot be converted` : +(v * a.factor / b.factor).toPrecision(15)
}
/** One scope's limits in the unit `to`, or why they cannot be. */
export function limits(w: Words, d: Decl, to?: string): [number, number] | string | undefined {
  if (!d.allowed) return undefined
  const from = d.limitUnit ?? to
  if (!from || !to) return d.allowed
  const [lo, hi] = d.allowed.map(x => convert(w, x, from, to))
  return num(lo) && num(hi) ? [lo, hi] : `limits in "${from}" do not fit the unit "${to}"`
}
/** Over the chain: the unit of the farthest scope that names one, the tightest limits, required if any scope says so. */
export function declOf(lib: Library, c: Comp, name: string): Decl | undefined {
  const ps = lineage(lib, c).map(x => x.props[name]).filter(p => !!p).reverse()
  if (!ps.length) return undefined
  const d: Decl = {}, u = ps.map(p => { const live = standing(p.stmts)[0]; return p.decl.unit ?? live.find(s => s.unit && s.unit !== '?')?.unit ?? (live.some(s => !s.unit && numbers(s.value)) ? '1' : undefined) }).find(x => x)
  if (u) d.unit = u
  for (const { decl } of ps) {
    if (decl.required) d.required = true
    if (decl.label) d.label = decl.label
    const a = limits(lib.words, decl, u)
    if (Array.isArray(a)) d.allowed = d.allowed ? [Math.max(d.allowed[0], a[0]), Math.min(d.allowed[1], a[1])] : a
  }
  return d
}
/** Numbers, or lists of them to any depth (a point, an outline), with `f` applied to each number. */
const numbers = (x: unknown): x is number | unknown[] => num(x) || (Array.isArray(x) && x.length > 0 && x.every(numbers))
const each = (x: unknown, f: (n: number) => number | string): unknown => Array.isArray(x) ? x.map(y => each(y, f)) : f(x as number)
const flat = (x: unknown): unknown[] => Array.isArray(x) ? x.flatMap(flat) : [x]
/** A statement's value (a number, or lists of numbers) in the unit `to`, or why it cannot be. */
export function valueIn(w: Words, s: Stmt, to?: string): { value: unknown; unit?: string; range?: number } | string {
  if (s.unit === '?' || (!s.unit && !to)) return s.unit ? { value: s.value, unit: s.unit } : { value: s.value }
  const target = to ?? s.unit!, from = s.unit ?? (target === '1' ? '1' : undefined)
  if (!numbers(s.value)) return target === '1' ? 'it needs a number' : `it needs a number with a unit, such as "1 ${target}"`
  if (!from) {
    if (!num(s.value)) return `it needs a unit; write it as { value = ${JSON.stringify(s.value)}, unit = "${target}" }`
    const r = convert(w, s.value, '1', target)
    return `it needs a unit; write it as "${s.value} ${target}"${num(r) ? `, or as "${+r.toPrecision(12)} ${target}" if ${s.value} is a ratio` : ''}`
  }
  const value = each(s.value, n => convert(w, n, from, target)), bad = flat(value).find(str)
  if (bad !== undefined) return bad as string
  const out: { value: unknown; unit: string; range?: number } = { value, unit: target }
  if (s.range !== undefined) out.range = convert(w, s.range, from, target) as number
  return out
}

const describe = (s: Stmt) => `${JSON.stringify(s.value)}${s.unit ? ' ' + s.unit : ''}${s.range !== undefined ? ' ± ' + s.range : ''} (${s.class ?? 'no class'}, ${s.file})`
/** `replaces` names another file: by its name in the same root, or as "<root>/<file>". */
const replaces = (a: Stmt, b: Stmt) => {
  const [r, , n] = b.file.split('/')
  return a !== b && a.replaces !== undefined && [`${r}/${n}`, ...(a.file.startsWith(r + '/') ? [n] : [])].includes(a.replaces)
}
/** Whether following `replaces` from s comes back to s. */
const inCircle = (stmts: Stmt[], s: Stmt) => {
  let x: Stmt | undefined = s
  for (let i = 0; x && i < stmts.length; i++) if ((x = stmts.find(o => replaces(x!, o))) === s) return true
  return false
}
/** Rule 2: the statements nobody outside a circle replaced, and those replaced. A circle replaces nothing. */
function standing(stmts: Stmt[]): [Stmt[], Stmt[]] {
  const ring = stmts.filter(s => inCircle(stmts, s)), live = stmts.filter(s => !stmts.some(o => !ring.includes(o) && replaces(o, s)))
  return [live, stmts.filter(s => !live.includes(s))]
}
/** Statements agree only when value, unit, range and class are all the same. */
const key = (s: Stmt) => JSON.stringify([s.value, s.unit, s.range, s.class])
const rank = (c?: string) => c === undefined ? RANKED.length : RANKED.indexOf(c)

/** The value in force, with its trail and flags. Rules 1 to 4: never filled in, never dropped. */
export function resolve(lib: Library, ref: string | Comp, name: string): Answer {
  const c = str(ref) ? find(lib, ref) : ref
  if (!c) return { status: 'no-such-component', trail: [`no component "${String(ref)}"`], flags: [] }
  const d = declOf(lib, c, name)
  if (!d) return { status: 'undeclared', trail: [`${c.id} declares no "${name}"`], flags: [] }
  const trail: string[] = [], below: Stmt[] = []
  let win: Stmt | undefined, from = ''
  for (const x of lineage(lib, c)) {
    const [live, gone] = standing(x.props[name]?.stmts ?? []), rivals = new Set(live.map(key)).size > 1
    if (!win && rivals) return { status: 'contested', trail: live.map(s => `contested at ${x.id}: ${describe(s)}`), flags: ['contested'] }
    live.forEach((s, i) => {
      if (!win) { win = s; from = x.id; trail.push(`in force, from ${x.id}: ${describe(s)}`); return }
      below.push(s)
      trail.push(`${rivals ? 'contested below' : i && from === x.id ? 'agrees' : 'below'}, at ${x.id}: ${describe(s)}`)
    })
    for (const s of gone) { below.push(s); trail.push(`replaced at ${x.id}: ${describe(s)}`) }
  }
  if (!win) return { status: 'unset', trail: [`nobody states "${name}"`], flags: [] }
  const w: Stmt = win, weaker = below.some(b => rank(b.class) >= 0 && rank(w.class) > rank(b.class))
  const out: Answer = { status: 'value', value: w.value, from, stmt: w, trail, flags: weaker ? ['less well known than a value it overrides'] : [] }
  if (w.range !== undefined) out.range = w.range
  if (w.unit) out.unit = w.unit
  const v = valueIn(lib.words, w, d.unit)
  if (str(v)) return { ...out, status: 'wrong-unit', trail: [...trail, v] }
  Object.assign(out, v)
  if (!d.allowed) return out
  if (out.unit !== undefined && out.unit !== d.unit) return { ...out, flags: [...out.flags, `limits not applied: the value is in "${out.unit}"`] }
  const xs = flat(out.value) as number[]
  if (!numbers(out.value) || xs.some(x => x < d.allowed![0] || x > d.allowed![1]))
    return { ...out, status: 'out-of-limits', trail: [...trail, `allowed ${d.allowed[0]} to ${d.allowed[1]} ${d.unit === '1' ? '' : d.unit ?? ''}`.trimEnd()] }
  return out
}

/** "1,000" may be a thousand; "1,500" may be either; "0,5" is a half. */
const quoteAs = (x: string, u: string) => {
  const dec = `"${Number(x.replace(',', '.'))} ${u}"`
  if (!/^[-+]?[1-9]\d{0,2}(,\d{3})+$/.test(x)) return dec
  const k = `"${Number(x.replaceAll(',', ''))} ${u}"`
  return x.split(',').length === 2 ? `${k}, or ${dec} if the comma is a decimal point` : k
}
/** One sentence per fault, saying what to write. With `complete`, every required value of every use must be stated. */
export function check(lib: Library, ref: string, complete = false): Finding[] {
  const c = find(lib, ref), U = lib.words.units
  const out = lib.findings.filter(f => f.where.split('/')[1] === ref.split('/')[0])
  if (!c) return out.some(f => f.code === 'not-toml') ? out : [...out, { level: 'error', code: 'no-such-component', where: ref, text: `there is no component "${ref}"` }]
  const add = (t: Comp, code: string, text: string, level: Finding['level'] = 'error') =>
    out.push({ level, code, where: t.id.includes('/') ? `${t.files[0]} [types.${t.id.split('/')[1]}]` : t.files[0]!, text })
  for (const t of [c, ...Object.values(c.types)]) {
    const chain = lineage(lib, t), last = chain.at(-1)!, libs = chain.filter(x => !x.id.includes('/')), local = t.id.includes('/')
    if (!t.label && !local) add(t, 'needs-label', 'write a label: label = "Plain name"', 'warn')
    if (local && !t.is) add(t, 'local-needs-is', 'say which library type it is: is = "..."')
    if (last.is) lib.comps.has(last.is) ? add(t, 'cycle', '"is" goes round in a circle') : add(t, 'no-base', `its base "${last.is}" does not exist`)
    if (libs.length > 2) add(t, 'base-has-base', `its base "${libs[1]!.id}" has a base of its own; a library type has at most one base`)
    for (const r of t.roles) if (!has(lib.words.roles, r)) add(t, 'unknown-role', `role "${r}" is not listed; add [roles.${r}] to library.toml`)
    for (const [n, p] of Object.entries(t.props)) {
      const above = [...new Set(chain.slice(1).flatMap(x => Object.keys(x.props)))], d = declOf(lib, t, n)!
      if (local && t.is && !above.includes(n)) add(t, 'undeclared', `"${n}" is not a property of ${t.is}, which has: ${above.join(', ') || 'none'}. Use one of those, or declare "${n}" on ${t.is} first`)
      for (const u of new Set([p.decl.unit, p.decl.limitUnit, ...p.stmts.map(s => s.unit)])) if (u && u !== '?' && !has(U, u))
        add(t, 'unknown-unit', `${n}: unknown unit "${u}"; write it in a unit of the table, or add it to library.toml under [units] with its sort and factor`)
      const du = p.decl.unit
      if (du && d.unit && has(U, du) && has(U, d.unit) && U[du]!.of !== U[d.unit]!.of) add(t, 'wrong-unit', `${n} is in "${d.unit}", a ${U[d.unit]!.of}; it cannot be declared in "${du}", a ${U[du]!.of}`)
      const mine = limits(lib.words, p.decl, d.unit), up = chain[1] && declOf(lib, chain[1], n)?.allowed
      if (str(mine)) add(t, 'bad-limits', `${n}: ${mine}`)
      else if (mine && up && (mine[0] < up[0] || mine[1] > up[1])) add(t, 'widens-limits', `${n}: limits may only narrow; the base allows ${up[0]} to ${up[1]}${d.unit && d.unit !== '1' ? ' ' + d.unit : ''}`)
      for (const s of p.stmts) {
        const name = s.file.split('/')[2], m = str(s.value) && !s.unit ? /^\s*([-+]?(?:\d+(?:,\d{3})+|\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?)(\s*)(\S+?)\s*$/i.exec(s.value) : null
        if (m && has(U, m[3]!) && (m[2] || !/^[A-Z]$/.test(m[3]!))) add(t, 'bad-quantity', `${n}: "${s.value}" in ${name} looks like a number with a unit; write it as ${quoteAs(m[1]!, m[3]!)}`)
        else if ([s.unit, d.unit].every(u => !u || u === '?' || has(U, u))) { const v = valueIn(lib.words, s, d.unit); if (str(v)) add(t, 'wrong-unit', `${n}: ${name} says ${JSON.stringify(s.value)}${s.unit ? ' ' + s.unit : ''}, but ${v}`) }
        if (s.replaces !== undefined && !p.stmts.some(o => replaces(s, o))) add(t, 'bad-replaces', `${n}: replaces = "${s.replaces}" in ${name} names no other file that states it`)
      }
      if (p.stmts.some(s => inCircle(p.stmts, s))) add(t, 'replaces-cycle', `${n}: the files replace each other in a circle; only the file that should win says replaces`)
      if (!p.stmts.length) continue
      const r = resolve(lib, t, n), why = r.trail.at(-1)
      const files = [...new Set(p.stmts.map(s => s.file.split('/')[2]))].join(', ')
      if (r.status === 'contested') add(t, 'contested', `${n}: files disagree (${r.trail.join('; ')}); in the one that should win, write replaces = "<the other>", choosing from ${files}`)
      if (r.status === 'out-of-limits') add(t, 'out-of-limits', `${n}: ${[JSON.stringify(r.value), r.unit].filter(x => x).join(' ')} is outside what is ${why}`, r.stmt!.class === 'measured' && numbers(r.value) ? 'warn' : 'error')
      if (p.stmts.some(s => s.class === undefined || s.evidence === undefined)) add(t, 'needs-origin', `${n}: say how it is known: class and evidence`)
    }
    for (const n of new Set(chain.flatMap(x => Object.keys(x.props)))) {
      if (t.props[n]?.stmts.length) continue
      const r = resolve(lib, t, n)
      if (!['value', 'unset'].includes(r.status)) add(t, 'unusable', `${n}: the value it inherits is ${r.status.replaceAll('-', ' ')} here (${r.trail.join('; ')}); state a value here, or fix it where it is stated`, r.status === 'out-of-limits' && r.stmt!.class === 'measured' && numbers(r.value) && resolve(lib, find(lib, r.from!)!, n).status === 'out-of-limits' ? 'warn' : 'error')
      else if (complete && r.status === 'unset' && declOf(lib, t, n)!.required) add(t, 'required-unset', `"${n}" is required and nobody states it; state it here`)
    }
  }
  return out
}
