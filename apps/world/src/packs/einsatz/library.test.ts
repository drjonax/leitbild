import { describe, expect, test } from 'bun:test'
import { declOf } from '@shared/components'
import { z } from 'zod'
import { builtinScenarioDefinitions } from '../../scenarios/definitions.ts'
import { einsatzConfigSchema } from './config-validation.ts'
import { publishedDefinition } from './fixtures/published.ts'
import { einsatzPackId } from './ids.ts'
import { dispatchLibrary, libraryMap, publishEinsatzConfig, unitTypesLeaningOnDefaults } from './library.ts'

const einsatzConfigOf = (definition: { readonly packs: ReadonlyArray<{ readonly id: string; readonly config: unknown }> }) =>
  definition.packs.find(selection => selection.id === einsatzPackId)?.config as { readonly unitTypes?: ReadonlyArray<Record<string, unknown>> } | undefined
const builtins = builtinScenarioDefinitions.filter(definition => einsatzConfigOf(definition)?.unitTypes?.length)
const refusalOf = (config: unknown): ReadonlyArray<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> => {
  try { publishEinsatzConfig(config) } catch (error) { if (error instanceof z.ZodError) return error.issues; throw error }
  throw new Error('published without refusal')
}

/** A library type that states how it moves, found by its values, never by name. */
const movingType = () => [...dispatchLibrary().comps.values()].find(type => type.is !== undefined && type.props['mobility-mode']?.stmts.length)!.id

describe('Einsatz library types', () => {
  test('the library checks clean, and the base declares exactly the mapped properties, each in its key\'s unit', () => {
    const library = dispatchLibrary(), base = library.comps.get('dispatch-unit')!
    expect(libraryMap.map(row => [row.name, declOf(library, base, row.name)?.unit])).toEqual(libraryMap.map(row => [row.name, row.unit]))
    expect(Object.keys(base.props).sort()).toEqual(libraryMap.map(row => row.name).sort())
  })

  test('the five dispatch exercises name a library type for every unit type: none is written inline in a scenario file', () => {
    expect(builtins.map(definition => definition.id).sort()).toEqual(['halden-border', 'halden-border-human-red', 'halden-delivery-planning', 'halden-emergency', 'supply-run'])
    for (const definition of builtins) for (const type of einsatzConfigOf(definition)!.unitTypes!) expect(typeof type.is).toBe('string')
  })

  test('a published exercise is self-contained, states every defaulted value, notes its library types and publishes again unchanged', () => {
    for (const definition of builtins) {
      const config = einsatzConfigOf(publishedDefinition(definition))!
      expect(config.unitTypes!.map(type => [type.is, type['expanded-from']])).toEqual(einsatzConfigOf(definition)!.unitTypes!.map(type => [undefined, type.is]))
      expect(unitTypesLeaningOnDefaults(config)).toEqual([])
      expect(publishEinsatzConfig(config)).toBe(config)
      einsatzConfigSchema.parse(config)
    }
  })

  test('a use states only what differs; the nearest statement wins and the library fills in the rest', () => {
    const library = dispatchLibrary(), name = movingType()
    const stated = (property: string) => library.comps.get(name)!.props[property]!.stmts[0]!.value
    const { unitTypes: [type] } = publishEinsatzConfig({ unitTypes: [{ id: 'u', is: name, components: { mobility: { mobilizeS: 90 } }, lexicon: { 'on-task': 'Busy' } }] }) as { unitTypes: [Record<string, any>] }
    expect(type).toMatchObject({ id: 'u', label: library.comps.get(name)!.label, icon: stated('icon'), 'expanded-from': name, lexicon: { 'on-task': 'Busy' }, components: { mobility: { mode: stated('mobility-mode'), mobilizeS: 90 } } })
    expect(type.is).toBeUndefined()
  })

  test('a library type that does not exist, or a value the library cannot use, is refused at its unit type', () => {
    for (const type of [
      { id: 'a', is: 'no-such-type' },
      { id: 'a', is: 'dispatch-unit', components: { mobility: { mobilizeS: 'soon' } } },
      { id: 'a', is: movingType(), components: 'none' },
    ]) {
      const issues = refusalOf({ unitTypes: [{ id: 'kept', label: 'Kept', icon: 'circle', components: {} }, type] })
      expect(issues.length).toBeGreaterThan(0)
      for (const issue of issues) {
        expect(issue.path).toEqual(['unitTypes', 1])
        expect(issue.message).toStartWith('library_type_refused: Unit type "a"')
      }
    }
  })

  test('a unit type written in full that leaves one of the seven schema defaults unstated is listed, with the keys it leans on', () => {
    expect(unitTypesLeaningOnDefaults({ unitTypes: [
      { id: 'road', components: { mobility: { mode: 'road' }, signature: { factor: 1, firedFactor: 2 }, effector: { rangeM: 10, targets: ['x'] } } },
      { id: 'air', components: { mobility: { mode: 'direct', speedMps: 50, mobilizeS: 0 } } },
      { id: 'library', is: 'dispatch-unit' },
    ] })).toEqual([{ id: 'road', keys: ['components.mobility.speedFactor', 'components.mobility.mobilizeS', 'components.signature.haltedFactor', 'components.signature.concealAfterS', 'components.effector.fireRate'] }])
  })
})
