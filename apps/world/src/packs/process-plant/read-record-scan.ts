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
 * The kind a call on the component `subject` serves, from the nearest test or definition of a kind that encloses it:
 * the kind an enclosing definition object names (componentKind: or kind:, for a call on `component`); the kind a
 * ternary tests just before the call (subject.kind === 'k' ? call); the kind an enclosing `if` tests alone
 * (if (subject.kind === 'k') …); the kind a guard before it in its block requires (if (subject.kind !== 'k')
 * throw / return). The innermost wins; where it names more than one kind, or none encloses the call, it is undefined.
 */
type Context = { readonly from: number; readonly to: number; readonly kind: string; readonly subject?: string }
const kindContexts = (text: string, kinds: ReadonlySet<string>, close: ReadonlyMap<number, number>, code: (index: number) => boolean): ReadonlyArray<Context> => {
  const openers = [...close].filter(([open]) => text[open] === '{' || text[open] === '(')
  const enclosing = (index: number, char: string): [number, number] | undefined => {
    let best: [number, number] | undefined
    for (const [open, end] of openers) if (text[open] === char && open < index && end > index && (best === undefined || open > best[0])) best = [open, end]
    return best
  }
  const contexts: Context[] = []
  for (const match of text.matchAll(/\b(?:componentKind|kind)\s*:\s*'([A-Za-z0-9]+)'/gu)) {
    if (!kinds.has(match[1]!) || !code(match.index)) continue
    const object = enclosing(match.index, '{')
    if (object !== undefined) contexts.push({ from: object[0], to: object[1], kind: match[1]!, subject: 'component' })
  }
  for (const match of text.matchAll(/([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*?)\??\.kind\s*(===|!==)\s*'([A-Za-z0-9]+)'/gu)) {
    if (!kinds.has(match[3]!) || !code(match.index)) continue
    const subject = match[1]!.replace(/\?/gu, ''), after = match.index + match[0].length
    const ternary = /^\s*\?\s*/u.exec(text.slice(after))
    if (match[2] === '===' && ternary !== null) {
      const start = after + ternary[0].length
      const call = /^[\w$.]+\(/u.exec(text.slice(start))
      if (call !== null) contexts.push({ from: start, to: close.get(start + call[0].length - 1) ?? start, kind: match[3]!, subject })
      continue
    }
    const condition = enclosing(match.index, '(')
    if (condition === undefined || !/\bif\s*$/u.test(text.slice(0, condition[0]))) continue
    const inside = text.slice(condition[0] + 1, condition[1])
    if (/\|\||&&|\?/u.test(inside) || [...inside.matchAll(/\.kind\b/gu)].length !== 1) continue
    const rest = text.slice(condition[1] + 1), lead = /^\s*/u.exec(rest)![0].length, next = condition[1] + 1 + lead
    if (match[2] === '===') {
      const to = text[next] === '{' ? close.get(next) ?? next : text.indexOf('\n', next)
      contexts.push({ from: next, to, kind: match[3]!, subject })
    } else if (/^(throw|return)\b/u.test(rest.slice(lead))) {
      const block = enclosing(match.index, '{')
      if (block !== undefined) contexts.push({ from: next, to: block[1], kind: match[3]!, subject })
    }
  }
  return contexts
}

/** The lines where a source text uses a parameter helper other than by calling it by its own name: imported under
 *  another name, or named without being called (passed on, assigned, destructured). Such a use is a default no scan finds. */
export const renamedHelperUses = (text: string): ReadonlyArray<number> => {
  const { code } = brackets(text)
  const imports = [...text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+'[^']+'/gmu)].map(match => [match.index, match.index + match[0].length] as const)
  return [...text.matchAll(/\boptionalParameter(?:Number|Boolean|String)\b(\s+as\b|(?!\s*\())/gu)]
    .filter(match => code(match.index) && (!imports.some(([from, to]) => match.index >= from && match.index < to) || match[1] !== ''))
    .map(match => lineAt(text, match.index))
}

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
      const around = contexts.filter(context => context.from <= match.index && context.to >= match.index && (context.subject === undefined || context.subject === subject))
      const innermost = Math.max(-1, ...around.map(context => context.from))
      const nearest = new Set(around.filter(context => context.from === innermost).map(context => context.kind))
      const withKey = kinds.filter(kind => parameterKeys.get(kind)!.has(key))
      const served = nearest.size === 1 ? [...nearest] : nearest.size === 0 && withKey.length === 1 ? withKey : []
      const candidates = served.length > 0 ? served : kinds.filter(kind => withKey.includes(kind) || named.has(kind) || nearest.has(kind))
      const value = literal(args[2]!)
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
        ids.push({ file, line, pattern: new RegExp(`^${parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('.+')}$`, 'u'), family: parts.join('*'), template: true, keys })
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

/** Where an I&C entry is defined: a plain id where one is written, else every template it fits; of these, the ones
 *  whose object states every top-level key the entry has, where any does. */
export const idSites = (id: string, entryKeys: ReadonlyArray<string>): ReadonlyArray<IdSite> => {
  const fits = packSourceScan().ids.filter(site => site.pattern.test(id))
  const plain = fits.filter(site => !site.template), chosen = plain.length > 0 ? plain : fits
  const whole = chosen.filter(site => entryKeys.every(key => site.keys.has(key)))
  return whole.length > 0 ? whole : chosen
}
