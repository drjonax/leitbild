import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CompiledComponent } from '../src/packs/process-plant/graph/index.ts'
import { packSourceScan } from '../src/packs/process-plant/read-record-scan.ts'
import { kindDefault, kindDefaultsFile, kindDefaultsOf, libraryName, processPlantKindDefaults } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { libraryParameterNumber } from '../src/packs/process-plant/runtime/component-helpers.ts'

// Component library programme, step 8: the kinds' code defaults that are one number per kind and key live in the
// plant library (library/<kind>/defaults.toml), with class and evidence; the solver reads them there by kind.

const pack = join(import.meta.dir, '../src/packs/process-plant')

describe('kind defaults in the plant library', () => {
  test('every default is one finite number in its kind\'s defaults file, with evidence', () => {
    for (const [kind, table] of processPlantKindDefaults()) for (const [key, stated] of table) {
      expect(Number.isFinite(stated.value)).toBe(true)
      expect(stated.file).toBe(`library/${kind}/${kindDefaultsFile}`)
      expect(stated.evidence).not.toBe('')
      expect(key).not.toBe('')
    }
  })

  test('each library read serves kinds the library gives the key, and every kind a call names reads it; no number is written in code and in the library', () => {
    const helpers = packSourceScan().helpers
    const library = helpers.filter(site => site.library === true)
    for (const site of library) {
      // A call the scan attributes: each of its kinds has the key. One it cannot: some candidate has it, and the call
      // refuses a component whose kind has none.
      const missing = site.kinds.length > 0 ? site.kinds.filter(kind => !kindDefaultsOf(kind).has(site.key)) : site.candidates.some(kind => kindDefaultsOf(kind).has(site.key)) ? [] : site.candidates
      expect(missing.length === 0 ? site.key : `${site.file}:${site.line} ${site.key}: ${missing.join(', ')} have none`).toBe(site.key)
      expect(readFileSync(join(pack, site.file), 'utf8').split('\n')[site.line - 1]).toMatch(/libraryParameterNumber\(|kindDefault\(/u)
    }
    // A number written as a default in code for a kind is not in that kind's library too; for a call the scan cannot
    // attribute, not in the library of every kind it may serve.
    for (const site of helpers.filter(found => found.library !== true && typeof found.value === 'number')) {
      const both = site.kinds.length > 0 ? site.kinds.filter(kind => kindDefaultsOf(kind).has(site.key))
        : site.candidates.every(kind => kindDefaultsOf(kind).get(site.key)?.value === site.value) ? site.candidates : []
      expect(both.length === 0 ? 'one place' : `${site.file}:${site.line} ${both.join(', ')} ${site.key} written in code and in the library`).toBe('one place')
    }
  })

  test('no default left in code is a finite number: each lives in its kind\'s library, one value for a kind and key', () => {
    // The move rule, as a check: a default written in code is computed in code, a flag, a word or infinity. A finite
    // number, written as a literal or chosen by the kind, is stated once in its kind's library, so no call can give a
    // kind's key a number another call gives differently.
    const numbers = packSourceScan().helpers.filter(site => site.library !== true)
      .filter(site => [site.value, ...Object.values(site.byKind ?? {})].some(value => typeof value === 'number' && Number.isFinite(value)))
    expect(numbers.map(site => `${site.file}:${site.line} ${site.key} ${site.written}`)).toEqual([])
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
