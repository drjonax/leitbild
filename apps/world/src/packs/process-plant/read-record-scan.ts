import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { processPlantComponentDefinitions } from './graph/index.ts'

/**
 * What the read record (read-record.ts) learns from this Pack's own source text, read once: where each code default
 * of the parameter helpers is, where each schema default is, which file defines each kind, and which file states the
 * id of each automation entry. A scan of the text, not a run: it finds a default in a branch no run takes. Sites are
 * file and line under the Pack; the committed record keeps only the file.
 */

export type Site = { readonly file: string; readonly line: number }

/** A call of optionalParameterNumber, -Boolean or -String: its key, its default as written, and the default's value
 *  where the text is a plain literal. kinds are the kinds the call serves; where the scan cannot tell, kinds is empty
 *  and candidates lists every kind whose parameters have the key and every kind its file names. */
export interface HelperSite extends Site {
  readonly key: string
  readonly written: string
  readonly value?: number | boolean | string
  readonly kinds: ReadonlyArray<string>
  readonly candidates: ReadonlyArray<string>
}

/** An id an automation entry is given in the source: a plain text, or a template whose parts in ${} vary. */
export interface IdSite extends Site {
  readonly pattern: RegExp
  /** The template with each ${…} written *, or the plain id. */
  readonly family: string
  readonly template: boolean
}

export interface PackSourceScan {
  readonly helpers: ReadonlyArray<HelperSite>
  readonly schemaDefaults: ReadonlyMap<string, ReadonlyArray<Site>>
  readonly kindFiles: ReadonlyMap<string, string>
  readonly ids: ReadonlyArray<IdSite>
}

const packDir = import.meta.dir
const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length

/** The arguments of the call whose "(" is at open, split at its top-level commas. */
const argumentsAt = (text: string, open: number): ReadonlyArray<string> => {
  const args: string[] = []
  let depth = 0, start = open + 1, quote = ''
  for (let index = open + 1; index < text.length; index++) {
    const char = text[index]!
    if (quote !== '') {
      if (char === '\\') index++
      else if (char === quote) quote = ''
      continue
    }
    if (char === '\'' || char === '"' || char === '`') quote = char
    else if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) {
      if (depth === 0) return [...args, text.slice(start, index)].map(arg => arg.replace(/\s+/gu, ' ').trim())
      depth--
    } else if (char === ',' && depth === 0) {
      args.push(text.slice(start, index))
      start = index + 1
    }
  }
  throw new Error(`the read record's scan found an unclosed call at offset ${open}`)
}

const literal = (written: string): number | boolean | string | undefined => {
  if (/^-?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/u.test(written)) return Number(written.replace(/_/gu, ''))
  if (written === 'true' || written === 'false') return written === 'true'
  if (written === 'Infinity' || written === 'Number.POSITIVE_INFINITY') return Infinity
  const quoted = /^'([^'\\]*)'$/u.exec(written)
  return quoted === null ? undefined : quoted[1]
}

let scanned: PackSourceScan | undefined
export const packSourceScan = (): PackSourceScan => {
  if (scanned !== undefined) return scanned
  const kinds = processPlantComponentDefinitions.map(definition => String(definition.kind))
  const parameterKeys = new Map(processPlantComponentDefinitions.map(definition =>
    [String(definition.kind), new Set(Object.keys((definition.parametersSchema as { readonly shape?: object }).shape ?? {}))]))
  const helpers: HelperSite[] = [], ids: IdSite[] = []
  const schemaDefaults = new Map<string, Site[]>(), kindFiles = new Map<string, string[]>()
  for (const file of [...new Bun.Glob('**/*.ts').scanSync({ cwd: packDir })].filter(path => !path.endsWith('.test.ts')).sort()) {
    const text = readFileSync(join(packDir, file), 'utf8')
    const named = new Set([...text.matchAll(/'([A-Za-z][A-Za-z0-9]*)'/gu)].map(match => match[1]!))
    for (const match of text.matchAll(/\boptionalParameter(?:Number|Boolean|String)\(/gu)) {
      if (file === 'runtime/component-helpers.ts') continue
      const args = argumentsAt(text, match.index + match[0].length - 1)
      const key = /^'([A-Za-z0-9_]+)'$/u.exec(args[1] ?? '')?.[1]
      if (key === undefined) throw new Error(`${file}:${lineAt(text, match.index)}: a parameter helper is called with a key that is not written out; the read record cannot name it`)
      // A kind whose parameters have the key and whose name the file writes; else the only kind with the key; else not
      // attributed: then every kind with the key, and every kind the file names, are candidates.
      const withKey = kinds.filter(kind => parameterKeys.get(kind)!.has(key))
      const inFile = withKey.filter(kind => named.has(kind))
      const served = inFile.length > 0 ? inFile : withKey.length === 1 ? withKey : []
      const candidates = served.length > 0 ? served : kinds.filter(kind => withKey.includes(kind) || named.has(kind))
      const value = literal(args[2]!)
      helpers.push({ file, line: lineAt(text, match.index), key, written: args[2]!, ...(value === undefined ? {} : { value }), kinds: served, candidates })
    }
    for (const match of text.matchAll(/\b([A-Za-z0-9_]+): z\.[^\n]*?\.default\(/gu)) {
      schemaDefaults.set(match[1]!, [...(schemaDefaults.get(match[1]!) ?? []), { file, line: lineAt(text, match.index) }])
    }
    if (/^graph\/[^/]+-component-definitions\.ts$/u.test(file)) for (const kind of kinds) {
      if (text.includes(`kind: '${kind}'`)) kindFiles.set(kind, [...(kindFiles.get(kind) ?? []), file])
    }
    for (const match of text.matchAll(/\bid:\s*(?:'([A-Za-z0-9][A-Za-z0-9-]*)'|`([^`]*\$\{[^`]*)`)/gu)) {
      const line = lineAt(text, match.index)
      if (match[1] !== undefined) ids.push({ file, line, pattern: new RegExp(`^${match[1]}$`, 'u'), family: match[1], template: false })
      else {
        const parts = match[2]!.split(/\$\{[^}]*\}/u)
        ids.push({ file, line, pattern: new RegExp(`^${parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('.+')}$`, 'u'), family: parts.join('*'), template: true })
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

/** The sites that give an automation entry its id: a plain id where one is written, else every template it fits. */
export const idSites = (id: string): ReadonlyArray<IdSite> => {
  const fits = packSourceScan().ids.filter(site => site.pattern.test(id))
  const plain = fits.filter(site => !site.template)
  return plain.length > 0 ? plain : fits
}
