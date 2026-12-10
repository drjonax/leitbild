import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CompiledComponent } from '../src/packs/process-plant/graph/index.ts'
import { packSourceScan } from '../src/packs/process-plant/read-record-scan.ts'
import { kindDefault, kindDefaultsOf, libraryName, processPlantKindDefaults } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { libraryParameterNumber } from '../src/packs/process-plant/runtime/component-helpers.ts'

// Component library programme, step 8: the kinds' code defaults that are one number per kind and key live in the
// plant library (library/<kind>/defaults.toml), with class and evidence; the solver reads them there by kind.

const pack = join(import.meta.dir, '../src/packs/process-plant')

describe('kind defaults in the plant library', () => {
  test('every default is one finite number, unsourced, with the file and line it was moved from', () => {
    const all = processPlantKindDefaults()
    expect(all.size).toBe(22)
    expect([...all.values()].reduce((count, table) => count + table.size, 0)).toBe(107)
    for (const [kind, table] of all) for (const [key, stated] of table) {
      expect(Number.isFinite(stated.value)).toBe(true)
      expect(stated.class).toBe('unsourced')
      expect(stated.evidence).toMatch(/^Moved from runtime\/[^ ]+\.ts:\d+/u)
      expect(stated.file).toBe(`library/${kind}/defaults.toml`)
      expect(key).not.toBe('')
    }
  })

  test('each library call serves kinds the library gives the key; no moved key keeps a number in code for the same kind', () => {
    const helpers = packSourceScan().helpers
    const library = helpers.filter(site => site.library === true)
    expect(library.length).toBe(124)
    for (const site of library) {
      const kinds = site.kinds.length > 0 ? site.kinds : site.candidates
      expect(kinds.some(kind => kindDefaultsOf(kind).has(site.key)) ? site.key : `${site.file}:${site.line} ${site.key}: no kind has it`).toBe(site.key)
    }
    for (const site of helpers.filter(found => found.library !== true && typeof found.value === 'number')) {
      for (const kind of site.kinds) expect(kindDefaultsOf(kind).has(site.key) ? `${site.file}:${site.line} ${kind} ${site.key} written in code and in the library` : 'one place').toBe('one place')
    }
    // No moved call keeps a written default.
    for (const site of library) expect(readFileSync(join(pack, site.file), 'utf8').split('\n')[site.line - 1]).toContain('libraryParameterNumber(')
  })

  test('a stated parameter wins over the library; an absent one takes it; a kind without it is refused', () => {
    const component = (kind: string, parameters: Record<string, unknown>) => ({ id: 'c', kind, parameters }) as unknown as CompiledComponent
    expect(kindDefault('accumulator', 'liquidDensityKgPerM3').value).toBe(950)
    expect(libraryParameterNumber(component('accumulator', {}), 'liquidDensityKgPerM3')).toBe(950)
    expect(libraryParameterNumber(component('accumulator', { liquidDensityKgPerM3: 900 }), 'liquidDensityKgPerM3')).toBe(900)
    expect(() => libraryParameterNumber(component('battery', {}), 'liquidDensityKgPerM3')).toThrow('the plant library states no default liquidDensityKgPerM3 for kind battery (library/battery/defaults.toml)')
    expect(libraryName('steamGenerator')).toBe('steam-generator')
  })
})
