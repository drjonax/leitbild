import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { builtinScenarioDefinitions } from '../../scenarios/definitions.ts'
import { einsatzConfigSchema } from './config-validation.ts'
import { publishedDefinition } from './fixtures/published.ts'
import { einsatzPackId } from './ids.ts'
import { dispatchLibrary, libraryMap, publishEinsatzConfig } from './library.ts'

const einsatzConfigOf = (definition: { readonly packs: ReadonlyArray<{ readonly id: string; readonly config: unknown }> }) =>
  definition.packs.find(selection => selection.id === einsatzPackId)?.config as { readonly unitTypes?: ReadonlyArray<Record<string, unknown>> } | undefined
const builtins = builtinScenarioDefinitions.filter(definition => einsatzConfigOf(definition)?.unitTypes?.length)
const refusalOf = (config: unknown): ReadonlyArray<{ readonly path: ReadonlyArray<PropertyKey>; readonly message: string }> => {
  try { publishEinsatzConfig(config) } catch (error) { if (error instanceof z.ZodError) return error.issues; throw error }
  throw new Error('published without refusal')
}
const at = (value: unknown, path: ReadonlyArray<string>): unknown => path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], value)

/** A library type that states how it moves, found by its values, never by name. */
const movingType = () => [...dispatchLibrary().comps.values()].find(type => type.is !== undefined && type.props['mobility-mode']?.stmts.length)!

describe('Einsatz library types', () => {
  test('the library checks clean, and the base declares exactly the mapped properties', () => {
    expect(Object.keys(dispatchLibrary().comps.get('dispatch-unit')!.props).sort()).toEqual(libraryMap.map(row => row.name).sort())
  })

  test('every unit type in a bundled exercise names a library type (the freeze in apps/world/AGENTS.md)', () => {
    expect(builtins.length).toBeGreaterThan(0)
    for (const definition of builtins) for (const type of einsatzConfigOf(definition)!.unitTypes!) expect([definition.id, type.id, typeof type.is]).toEqual([definition.id, type.id, 'string'])
  })

  test('a published exercise is self-contained, states every value the schema would default, notes its library types and publishes again unchanged', () => {
    expect(builtins.length).toBeGreaterThan(0)
    for (const definition of builtins) {
      const config = einsatzConfigOf(publishedDefinition(definition))!
      expect(config.unitTypes!.map(type => [type.is, type['expanded-from']])).toEqual(einsatzConfigOf(definition)!.unitTypes!.map(type => [undefined, type.is]))
      expect(publishEinsatzConfig(config)).toBe(config)
      // Parsing fills in no default: each unit type already states every mapped value the schema has one for.
      const parsed = einsatzConfigSchema.parse(config).unitTypes
      config.unitTypes!.forEach((type, index) => {
        for (const row of libraryMap) expect([type.id, row.path.join('.'), at(type, row.path)]).toEqual([type.id, row.path.join('.'), at(parsed[index], row.path)])
      })
    }
  })

  test('a use states only what differs; the nearest statement wins and the library fills in the rest', () => {
    const libraryType = movingType()
    const stated = (property: string) => libraryType.props[property]!.stmts[0]!.value
    const { unitTypes: [type] } = publishEinsatzConfig({ unitTypes: [{ id: 'u', is: libraryType.id, components: { mobility: { mobilizeS: 90 } }, lexicon: { 'on-task': 'Busy' } }] }) as { unitTypes: [Record<string, any>] }
    expect(type).toMatchObject({ id: 'u', label: libraryType.label, icon: stated('icon'), 'expanded-from': libraryType.id, lexicon: { 'on-task': 'Busy' }, components: { mobility: { mode: stated('mobility-mode'), mobilizeS: 90 } } })
    expect(type.is).toBeUndefined()
  })

  test('a use is refused at its unit type, in a plain sentence, for a value it cannot have', () => {
    const libraryType = movingType(), mode = String(libraryType.props['mobility-mode']!.stmts[0]!.value)
    for (const [type, words] of [
      [{ is: 'no-such-type' }, 'there is no library type "no-such-type"'],
      [{ is: libraryType.id, components: { mobility: { mobilizeS: '2 min' } } }, 'components.mobility.mobilizeS is a plain number in s, not "2 min"'],
      [{ is: libraryType.id, components: { mobility: { mobilizeS: '5 ?' } } }, 'components.mobility.mobilizeS is a plain number in s, not "5 ?"'],
      [{ is: libraryType.id, components: { mobility: { mobilizeS: { value: 2, unit: 'min' } } } }, 'components.mobility.mobilizeS is a plain number in s, not {'],
      [{ is: libraryType.id, components: { mobility: { speedFactor: '50 %' } } }, 'components.mobility.speedFactor is a plain number, not "50 %"'],
      [{ is: libraryType.id, icon: '5 s' }, 'icon is a word, true or false, or a list of words, not "5 s"'],
      [{ is: libraryType.id, components: { mobility: { mode: mode === 'road' ? 'direct' : 'road' } } }, `it moves "${mode}"; a unit type that moves`],
      [{ is: 'dispatch-unit', icon: 'circle', components: { effector: { rangeM: 100, fireRate: 1, targets: ['x'] } } }, 'neither it nor its library type states tags, public'],
      [{ is: libraryType.id, components: 'none' }, ''],
    ] as const) {
      const issues = refusalOf({ unitTypes: [{ id: 'kept', label: 'Kept', icon: 'circle', components: {} }, { id: 'a', ...type }] })
      expect(issues.length).toBeGreaterThan(0)
      for (const issue of issues) expect(issue.path).toEqual(['unitTypes', 1])
      expect(issues.map(issue => issue.message).join('\n')).toContain(`library_type_refused: Unit type "a" is "${type.is}": ${words}`)
    }
  })

  test('a use whose number neither it nor its library type states is refused by the schema, by its key', () => {
    const published = publishEinsatzConfig({ unitTypes: [{ id: 'a', is: 'dispatch-unit', icon: 'circle', tags: ['x'], public: false, components: { effector: { rangeM: 100, targets: ['x'] } } }] })
    expect(einsatzConfigSchema.safeParse(published).error?.issues.map(issue => [issue.path.join('.'), issue.message])).toEqual([['unitTypes.0.components.effector.fireRate', 'fireRate is not stated; state it, because no default decides it']])
  })
})
