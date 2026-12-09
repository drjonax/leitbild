import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { einsatzQueryIds } from '../src/packs/einsatz/capabilities.ts'
import { publishedDefinition } from '../src/packs/einsatz/fixtures/published.ts'
import { renameDefinition } from '../src/packs/einsatz/fixtures/renaming.ts'
import { openRun } from '../src/packs/einsatz/fixtures/run-harness.ts'
import type { Situation } from '../src/packs/einsatz/situation/schema.ts'
import emergencyFile from '../src/scenarios/halden-emergency.scenario.json'

// No asset type is built into Einsatz: its code, tests included, never names a
// demo asset, role, place or casualty concept of a shipped Definition
// (halden-emergency, supply-run, halden-border), not even inside an identifier such as
// `isTank`. Every such word comes from configuration. This file lies outside
// the scope because it must spell the words out. The scope widens at the cut
// to ui/**, core/**, simulation/**, tests/helpers* and the integration tests.

const worldRoot = join(import.meta.dir, '..')
const scopeRoots: ReadonlyArray<string> = ['src/packs/einsatz']
/**
 * JSON and TOML (scenario data, the library types and the icon catalogue),
 * the walkthrough observations written against a Definition in its own words,
 * and built UI output.
 */
const exempt = (path: string): boolean => path.endsWith('.json') || path.endsWith('.toml')
  || (path.startsWith('src/packs/einsatz/fixtures/') && path.endsWith('.md'))
  || path.startsWith('src/ui/dist/')

const demoWord = /^(?:ambulances?|patients?|hospitals?|police|firefighting|firefighters?|paramedics?|recces?|tanks?|armou?r(?:ed)?|casualt(?:y|ies)|ems|triage|helicopters?|patrol|trucks?|lorr(?:y|ies)|kitchens?|shelters?)$/
/** "fire" alone is mechanism vocabulary; only the sequence names an asset. */
const demoSequences: ReadonlyArray<readonly [string, RegExp]> = [['fire', /^engines?$/]]

/** Lower-case tokens, split at non-alphanumerics (so `_`, `-`, `.` and `/`), digits, and camelCase or PascalCase boundaries. */
const tokenize = (text: string): string[] => text
  .split(/[^A-Za-z0-9]+/)
  .flatMap(word => word.split(/[0-9]+/))
  .flatMap(word => word.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' '))
  .filter(token => token.length > 0)
  .map(token => token.toLowerCase())

/** Each demo word among the tokens, at the index of its first token; sequences are joined by a space. */
const demoMatches = (tokens: ReadonlyArray<string>): Array<{ readonly index: number; readonly word: string }> => tokens.flatMap((token, index) => {
  if (demoWord.test(token)) return [{ index, word: token }]
  const next = tokens[index + 1]
  return demoSequences.some(([first, second]) => token === first && next !== undefined && second.test(next)) ? [{ index, word: `${token} ${next}` }] : []
})
const demoWordsIn = (text: string): string[] => demoMatches(tokenize(text)).map(match => match.word)

const filesInScope = async (): Promise<string[]> => {
  const files: string[] = []
  for (const root of scopeRoots) {
    for await (const path of new Bun.Glob('**/*').scan({ cwd: join(worldRoot, root), onlyFiles: true, dot: true })) {
      const relative = `${root}/${path}`
      if (!exempt(relative)) files.push(relative)
    }
  }
  return files.sort()
}

describe('Einsatz vocabulary', () => {
  test('the scanner catches demo words inside identifiers, snake case, kebab case and phrases', () => {
    expect(demoWordsIn('recceId')).toEqual(['recce'])
    expect(demoWordsIn('fireEngine')).toEqual(['fire engine'])
    expect(demoWordsIn('tank_count')).toEqual(['tank'])
    expect(demoWordsIn('casualties')).toEqual(['casualties'])
    expect(demoWordsIn("'fire-engine'")).toEqual(['fire engine'])
    expect(demoWordsIn('isTank || EMSBoard || unit2Patrol')).toEqual(['tank', 'ems', 'patrol'])
    expect(demoWordsIn('shelterId, kitchen_count, paramedicCrew')).toEqual(['shelter', 'kitchen', 'paramedic'])
  })

  test('the scanner leaves mechanism words and words that merely contain a demo word alone', () => {
    for (const text of ['fireRate', 'firedFactor', 'fire', 'items', 'systems', 'XMLParser', 'tanker']) expect(demoWordsIn(text)).toEqual([])
  })

  test('the scope holds the Pack code and its tests, never its JSON fixtures or walkthrough observations', async () => {
    const files = await filesInScope()
    expect(files.some(path => path.endsWith('.test.ts'))).toBe(true)
    expect(files.some(path => path.endsWith('.ts') && !path.endsWith('.test.ts'))).toBe(true)
    expect(files.filter(path => path.endsWith('.json') || path.endsWith('.toml') || path.endsWith('.md'))).toEqual([])
  })

  test('no file in scope names a demo asset', async () => {
    const findings: string[] = []
    for (const path of await filesInScope()) {
      const text = await Bun.file(join(worldRoot, path)).text()
      const located = text.split('\n').flatMap((line, index) => tokenize(line).map(token => ({ token, line: index + 1 })))
      for (const match of demoMatches(located.map(entry => entry.token))) findings.push(`${path}:${located[match.index]!.line}: ${match.word}`)
    }
    expect(findings).toEqual([])
  })
})

/** The words a situation shows: every label, code and word, by where it stands. */
const shownWords = (situation: Situation) => ({
  words: situation.words,
  calls: situation.calls.map(call => [call.label, call.templateLabel, call.priority.label, call.priority.code, ...call.needs.map(need => need.label)]),
  units: situation.units.map(unit => [unit.label, unit.typeLabel, unit.status.word, unit.group?.label ?? null, ...unit.properties.map(property => property.label)]),
  sites: situation.sites.map(site => [site.label, site.typeLabel]),
  columns: situation.features.propertyColumns.map(column => column.label),
})

const emergency = publishedDefinition(emergencyFile)

describe('Einsatz generality', () => {
  test('a renamed copy of the dispatch demo shows exactly the renamed words in its situation, so every word comes from configuration', async () => {
    const renaming = renameDefinition(emergency)
    const read = async (definition: unknown): Promise<Situation> => {
      const run = await openRun({ definition, paused: true })
      try { return await run.query<Situation>(einsatzQueryIds.situation, {}) } finally { await run.close() }
    }
    const [original, renamed] = [await read(emergency), await read(renaming.definition)]
    const { words, ...rest } = shownWords(original)
    // The configured words are renamed; a word the configuration leaves out stays the neutral one in both.
    const configured = (emergency.packs[0]!.config as { readonly lexicon: Readonly<Record<string, string>> }).lexicon
    const translated = {
      words: Object.fromEntries(Object.entries(words).map(([key, value]) => [key, key in configured ? renaming.text(value) : value])),
      ...JSON.parse(JSON.stringify(rest, (_key, value) => typeof value === 'string' ? renaming.text(value) : value)),
    }
    expect(shownWords(renamed)).toEqual(translated)
    expect(JSON.stringify(shownWords(renamed))).not.toContain('Dispatch')
  })
})
