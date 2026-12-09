import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { processPlantComponentDefinitions } from './graph/index.ts'

/**
 * What the read record (read-record.ts) learns from this Pack's own source text, read once: where each code default
 * of the parameter helpers is and which kind it serves, where each schema default is, which file defines each kind,
 * and which file defines each I&C entry. A scan of the text, not a run: it finds a default in a branch no run takes.
 * Sites are file and line under the Pack; the committed record keeps only the file.
 */

export type Site = { readonly file: string; readonly line: number }

/** A call of optionalParameterNumber, -Boolean or -String: its key, its default as written, and the default's value
 *  where the text is a plain literal. kinds are the kinds the call serves, where the scan can tell; else kinds is
 *  empty and candidates lists every kind whose parameters have the key and every kind its file names. */
export interface HelperSite extends Site {
  readonly key: string
  readonly written: string
  readonly value?: number | boolean | string
  readonly kinds: ReadonlyArray<string>
  readonly candidates: ReadonlyArray<string>
}

/** Where an I&C entry is defined: an object with this id, plain or a template whose parts in ${} vary, in one of the
 *  reference I&C files; keys are the object's own top-level keys as written. */
export interface IdSite extends Site {
  readonly pattern: RegExp
  /** The template with each ${…} written *, or the plain id. */
  readonly family: string
  readonly template: boolean
  readonly keys: ReadonlySet<string>
}

export interface PackSourceScan {
  readonly helpers: ReadonlyArray<HelperSite>
  readonly schemaDefaults: ReadonlyMap<string, ReadonlyArray<Site>>
  readonly kindFiles: ReadonlyMap<string, string>
  readonly ids: ReadonlyArray<IdSite>
}

const packDir = import.meta.dir
const helperFile = 'runtime/component-helpers.ts'
const icFile = /^specs\/reference-ic-[^/]+\.ts$/u
const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length

/**
 * The brackets of a source text: for each "(", "[" and "{" of code, the index of its partner, and for each index of
 * code the innermost bracket open there. Strings, template texts, comments and regular expressions are not code.
 */
const brackets = (text: string): { readonly close: ReadonlyMap<number, number>; readonly code: (index: number) => boolean } => {
  const close = new Map<number, number>(), stack: Array<{ readonly at: number; readonly template: boolean }> = [], quoted: Array<[number, number]> = []
  let previous = ''
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    const skip = (end: number): void => { quoted.push([index, end]); index = end }
    if (char === '/' && text[index + 1] === '/') { skip(text.indexOf('\n', index) === -1 ? text.length : text.indexOf('\n', index)); continue }
    if (char === '/' && text[index + 1] === '*') { skip(text.indexOf('*/', index + 2) + 1); continue }
    if (char === '\'' || char === '"' || (char === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$|return$/u.test(previous))) {
      let end = index + 1
      for (let inClass = false; end < text.length && (text[end] !== char || inClass); end++) {
        if (text[end] === '\\') end++
        else if (char === '/' && text[end] === '[') inClass = true
        else if (char === '/' && text[end] === ']') inClass = false
      }
      skip(end)
      previous = 'x'
      continue
    }
    if (char === '`' || (char === '}' && stack.at(-1)?.template === true)) {
      if (char === '}') close.set(stack.pop()!.at, index)
      let end = index + 1
      for (; end < text.length && text[end] !== '`'; end++) {
        if (text[end] === '\\') end++
        else if (text[end] === '$' && text[end + 1] === '{') break
      }
      if (text[end] === '$') { stack.push({ at: end + 1, template: true }); skip(end + 1) } else skip(end)
      previous = 'x'
      continue
    }
    if ('([{'.includes(char)) stack.push({ at: index, template: false })
    else if (')]}'.includes(char)) { const open = stack.pop(); if (open !== undefined) close.set(open.at, index) }
    if (!/\s/u.test(char)) previous = /[A-Za-z0-9_$]/u.test(char) ? (/[A-Za-z0-9_$]/u.test(previous.slice(-1)) ? previous + char : char).slice(-6) : char
  }
  const code = (index: number): boolean => !quoted.some(([from, to]) => index >= from && index <= to)
  return { close, code }
}

/** The arguments of the call whose "(" is at open, split at its top-level commas. */
const argumentsAt = (text: string, open: number, close: ReadonlyMap<number, number>): ReadonlyArray<string> => {
  const end = close.get(open)
  if (end === undefined) throw new Error(`the read record's scan found an unclosed call at offset ${open}`)
  const args: string[] = []
  let start = open + 1
  for (let index = open + 1; index < end; index++) {
    const partner = close.get(index)
    if (partner !== undefined) index = partner
    else if (text[index] === '\'' || text[index] === '"' || text[index] === '`') {
      const quote = text[index]!
      for (index++; index < end && text[index] !== quote; index++) if (text[index] === '\\') index++
    } else if (text[index] === ',') { args.push(text.slice(start, index)); start = index + 1 }
  }
  return [...args, text.slice(start, end)].map(arg => arg.replace(/\s+/gu, ' ').trim()).filter((arg, index, all) => arg !== '' || index < all.length - 1)
}

const literal = (written: string): number | boolean | string | undefined => {
  if (/^-?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/u.test(written)) return Number(written.replace(/_/gu, ''))
  if (written === 'true' || written === 'false') return written === 'true'
  if (written === 'Infinity' || written === 'Number.POSITIVE_INFINITY') return Infinity
  const quoted = /^'([^'\\]*)'$/u.exec(written)
  return quoted === null ? undefined : quoted[1]
}

/**
 * The kind a call on the component `subject` serves, from the nearest enclosing test or definition of one kind: the
 * definition object of a behaviour or initializer that names its kind (componentKind: or kind:), for a call on
 * `component` with no rebinding of that name between the object's start and the call; or a ternary whose whole
 * condition is subject.kind === 'k', for the call that is its first branch. The innermost wins. Nothing else counts:
 * no if, guard, || or &&. Where no such test encloses the call, packSourceScan gives the call the one kind whose
 * parameters have the key, if only one has it; else the call is not attributed.
 */
type Context = { readonly from: number; readonly to: number; readonly kind: string; readonly subject: string }
const kindContexts = (text: string, kinds: ReadonlySet<string>, close: ReadonlyMap<number, number>, code: (index: number) => boolean): ReadonlyArray<Context> => {
  const contexts: Context[] = []
  const rebound = [...text.matchAll(/\b(?:const|let|var)\s+component\b|\bcomponent\s*(?:=(?![=>])|=>)|\(\s*component\s*\)\s*=>|\bof\s+component\b/gu)].map(match => match.index)
  for (const match of text.matchAll(/\b(?:componentKind|kind)\s*:\s*'([A-Za-z0-9]+)'/gu)) {
    if (!kinds.has(match[1]!) || !code(match.index)) continue
    let object: [number, number] | undefined
    for (const [open, end] of close) if (text[open] === '{' && open < match.index && end > match.index && (object === undefined || open > object[0])) object = [open, end]
    if (object === undefined) continue
    // Cut short where the name component is bound anew: a call after that may be on another component.
    const cut = Math.min(object[1], ...rebound.filter(index => index > object[0] && index < object[1]))
    contexts.push({ from: object[0], to: cut, kind: match[1]!, subject: 'component' })
  }
  for (const match of text.matchAll(/([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*?)\??\.kind\s*===\s*'([A-Za-z0-9]+)'\s*\?(?![?.])\s*/gu)) {
    if (!kinds.has(match[2]!) || !code(match.index)) continue
    // The whole condition: nothing joins it to what comes before (no ||, &&, !, comparison or call).
    const before = text.slice(0, match.index).replace(/\s+$/u, '')
    if (!/(?:[(,=?:{;]|=>|\breturn)$/u.test(before) || /(?:[=!<>]=|&&|\|\|)$/u.test(before)) continue
    const start = match.index + match[0].length, call = /^[\w$.]+\(/u.exec(text.slice(start))
    if (call !== null) contexts.push({ from: start, to: close.get(start + call[0].length - 1) ?? start, kind: match[2]!, subject: match[1]!.replace(/\?/gu, '') })
  }
  return contexts
}

/** The lines where a source text uses a parameter helper other than by calling it by its own name: imported under
 *  another name, named without being called (passed on, assigned, destructured), or looked up by a string
 *  (helpers['optionalParameterNumber']). Such a use is a default no scan finds. */
export const renamedHelperUses = (text: string): ReadonlyArray<number> => {
  const { code } = brackets(text)
  const imports = [...text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'[^']+'/gmu)].map(match => [match.index, match.index + match[0].length] as const)
  return [...text.matchAll(/\boptionalParameter(?:Number|Boolean|String)\b(\s+as\b|(?!\s*\())/gu)]
    .filter(match => code(match.index) && (!imports.some(([from, to]) => match.index >= from && match.index < to) || match[1] !== ''))
    .map(match => lineAt(text, match.index))
    .concat([...text.matchAll(/\[\s*['"`]optionalParameter(?:Number|Boolean|String)['"`]\s*\]/gu)].filter(match => code(match.index)).map(match => lineAt(text, match.index)))
    .sort((a, b) => a - b)
}

/** Whether a helper's default as written is a bare name the file never binds with const, let or var: a function's
 *  parameter or an import, so a wrapper that passes its caller's default on, which the scan cannot see. */
export const passesDefaultOn = (text: string, written: string): boolean =>
  /^[A-Za-z_$][\w$]*$/u.test(written) && literal(written) === undefined && !new RegExp(`\\b(?:const|let|var)\\s+${written.replace(/\$/gu, '\\$')}\\b`, 'u').test(text)

let scanned: PackSourceScan | undefined
export const packSourceScan = (): PackSourceScan => {
  if (scanned !== undefined) return scanned
  const kinds = processPlantComponentDefinitions.map(definition => String(definition.kind)), known = new Set(kinds)
  const parameterKeys = new Map(processPlantComponentDefinitions.map(definition =>
    [String(definition.kind), new Set(Object.keys((definition.parametersSchema as { readonly shape?: object }).shape ?? {}))]))
  const helpers: HelperSite[] = [], ids: IdSite[] = []
  const schemaDefaults = new Map<string, Site[]>(), kindFiles = new Map<string, string[]>()
  for (const file of [...new Bun.Glob('**/*.ts').scanSync({ cwd: packDir })].filter(path => !path.endsWith('.test.ts')).sort()) {
    const text = readFileSync(join(packDir, file), 'utf8')
    if (file === helperFile) continue
    const { close, code } = brackets(text)
    const renamed = renamedHelperUses(text)
    if (renamed.length > 0) throw new Error(`${file}:${renamed[0]}: a parameter helper is used under another name, or passed on rather than called; the read record's scan finds a default only where a helper is called by its own name`)
    const named = new Set([...text.matchAll(/'([A-Za-z][A-Za-z0-9]*)'/gu)].map(match => match[1]!).filter(name => known.has(name)))
    const contexts = kindContexts(text, known, close, code)
    for (const match of text.matchAll(/\boptionalParameter(?:Number|Boolean|String)\(/gu)) {
      if (!code(match.index)) continue
      const open = match.index + match[0].length - 1, args = argumentsAt(text, open, close)
      const key = /^'([A-Za-z0-9_]+)'$/u.exec(args[1] ?? '')?.[1]
      if (key === undefined) throw new Error(`${file}:${lineAt(text, match.index)}: a parameter helper is called with a key that is not written out; the read record cannot name it`)
      const subject = args[0]!.replace(/\?/gu, '')
      const around = contexts.filter(context => context.from <= match.index && context.to >= match.index && context.subject === subject)
      const innermost = Math.max(-1, ...around.map(context => context.from))
      const nearest = new Set(around.filter(context => context.from === innermost).map(context => context.kind))
      const withKey = kinds.filter(kind => parameterKeys.get(kind)!.has(key))
      const served = nearest.size === 1 ? [...nearest] : nearest.size === 0 && withKey.length === 1 ? withKey : []
      const candidates = served.length > 0 ? served : kinds.filter(kind => withKey.includes(kind) || named.has(kind) || nearest.has(kind))
      const value = literal(args[2]!)
      if (passesDefaultOn(text, args[2]!)) {
        throw new Error(`${file}:${lineAt(text, match.index)}: a parameter helper's default is ${args[2]!}, a name the file does not bind with const, let or var (a parameter or an import); a wrapper that passes a default on hides it from the read record's scan, so call the helper with the default itself`)
      }
      helpers.push({ file, line: lineAt(text, match.index), key, written: args[2]!, ...(value === undefined ? {} : { value }), kinds: served, candidates })
    }
    for (const match of text.matchAll(/\b([A-Za-z0-9_]+): z\.[^\n]*?\.default\(/gu)) {
      schemaDefaults.set(match[1]!, [...(schemaDefaults.get(match[1]!) ?? []), { file, line: lineAt(text, match.index) }])
    }
    if (/^graph\/[^/]+-component-definitions\.ts$/u.test(file)) for (const kind of kinds) {
      if (text.includes(`kind: '${kind}'`)) kindFiles.set(kind, [...(kindFiles.get(kind) ?? []), file])
    }
    if (icFile.test(file)) for (const match of text.matchAll(/\bid:\s*(?:'([A-Za-z0-9][A-Za-z0-9-]*)'|`([^`]*\$\{[^`]*)`)/gu)) {
      if (!code(match.index)) continue
      // The object the id is given in, and its own top-level keys.
      let object: [number, number] | undefined
      for (const [open, end] of close) if (text[open] === '{' && open < match.index && end > match.index && (object === undefined || open > object[0])) object = [open, end]
      // Its top level as written: nested brackets, strings and comments left out.
      let top = ""
      if (object !== undefined) for (let index = object[0] + 1; index < object[1]; index++) {
        const partner = close.get(index)
        if (partner !== undefined) { top += "()"; index = partner } else if (code(index)) top += text[index]
      }
      const keys = new Set([...("," + top).matchAll(/,\s*([A-Za-z_$][\w$]*)\s*:/gu)].map(key => key[1]!))
      const line = lineAt(text, match.index)
      if (match[1] !== undefined) ids.push({ file, line, pattern: new RegExp(`^${match[1]}$`, 'u'), family: match[1], template: false, keys })
      else {
        const parts = match[2]!.split(/\$\{[^}]*\}/u)
        ids.push({ file, line, pattern: new RegExp(`^${parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('(.+)')}$`, 'u'), family: parts.join('*'), template: true, keys })
      }
    }
  }
  const files = new Map<string, string>()
  for (const kind of kinds) {
    const found = kindFiles.get(kind) ?? []
    if (found.length !== 1) throw new Error(`kind ${kind}: the read record finds it defined in ${found.length === 0 ? 'no' : found.length} file(s) under graph/*-component-definitions.ts, not one`)
    files.set(kind, found[0]!)
  }
  return scanned = { helpers, schemaDefaults, kindFiles: files, ids }
}

/**
 * Where an I&C entry is defined: a plain id where one is written, else every template it fits. A template's caller
 * counts for it where the caller gives the template its id: where a part the template fills in (${…}) is itself a plain
 * id in another file, that site is named instead (deadbandController({ id: 'pzr-pressure', … }) for
 * pzr-pressure-low-demand). Of several sites, those whose top-level keys differ least from the entry's, counted both
 * ways, are named.
 */
export const idSites = (id: string, entryKeys: ReadonlyArray<string>): ReadonlyArray<IdSite> => {
  const all = packSourceScan().ids, fits = all.filter(site => site.pattern.test(id))
  const plain = fits.filter(site => !site.template)
  const chosen = plain.length > 0 ? plain : fits.flatMap(site => {
    const filled = (site.pattern.exec(id) ?? []).slice(1)
    const callers = all.filter(other => !other.template && other.file !== site.file && filled.some(part => other.pattern.test(part)))
    return callers.length > 0 ? callers : [site]
  })
  const unique = [...new Set(chosen)], keys = new Set(entryKeys)
  const apart = (site: IdSite): number => [...keys].filter(key => !site.keys.has(key)).length + [...site.keys].filter(key => !keys.has(key)).length
  const least = Math.min(...unique.map(apart))
  return unique.filter(site => apart(site) === least)
}
