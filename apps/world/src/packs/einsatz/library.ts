import { join } from 'node:path'
import { check, component, declOf, find, num, quantity, read, resolve, type Finding, type Library } from '@shared/components'
import { z } from 'zod'
import { unitTypeSchema } from './config-schema.ts'
import { refusal } from './refusal.ts'

/**
 * Library types for dispatch units (component library programme, step 1).
 * A unit type in a Scenario Definition may name a library type with `is` and
 * state only what differs there, in this Pack's own keys. When the Definition
 * is published (created, updated or seeded) `publishEinsatzConfig` expands it
 * through `@shared/components` into a unit type that states every value and
 * keeps the note `expanded-from`, so the stored revision is self-contained
 * and compiles without the library. The library types live in `library/`:
 * the base `dispatch-unit` declares each library property's name and unit
 * once, and each library type states its values. A use's own values are
 * plain values in this Pack's units, and a use keeps its library type's
 * mobility mode.
 */

/**
 * The Pack's map from each library property to the unit-type key that holds
 * it; the base declares each property in its key's unit. Every key that
 * holds one value (a word, a number, true or false, or a list of words) is
 * here; a key that holds a table (`lexicon`, `properties`,
 * `standingOrders.onStepLost`) is not in the library and a use writes it in
 * full.
 */
export const libraryMap: ReadonlyArray<{ readonly name: string; readonly path: ReadonlyArray<string> }> = [
  { name: 'icon', path: ['icon'] },
  { name: 'tags', path: ['tags'] },
  { name: 'public', path: ['public'] },
  { name: 'mobility-mode', path: ['components', 'mobility', 'mode'] },
  { name: 'speed-factor', path: ['components', 'mobility', 'speedFactor'] },
  { name: 'speed', path: ['components', 'mobility', 'speedMps'] },
  { name: 'mobilize-time', path: ['components', 'mobility', 'mobilizeS'] },
  { name: 'provides', path: ['components', 'service', 'provides'] },
  { name: 'on-scene-time', path: ['components', 'service', 'onSceneS'] },
  { name: 'carry-capacity', path: ['components', 'carry', 'capacity'] },
  { name: 'carry-classes', path: ['components', 'carry', 'classes'] },
  { name: 'accepts', path: ['components', 'receiving', 'accepts'] },
  { name: 'slots', path: ['components', 'receiving', 'slots'] },
  { name: 'handover-time', path: ['components', 'receiving', 'handoverS'] },
  { name: 'accepting', path: ['components', 'receiving', 'accepting'] },
  { name: 'detect-range', path: ['components', 'sensor', 'detectM'] },
  { name: 'identify-range', path: ['components', 'sensor', 'identifyM'] },
  { name: 'signature-factor', path: ['components', 'signature', 'factor'] },
  { name: 'halted-factor', path: ['components', 'signature', 'haltedFactor'] },
  { name: 'conceal-after', path: ['components', 'signature', 'concealAfterS'] },
  { name: 'fired-factor', path: ['components', 'signature', 'firedFactor'] },
  { name: 'weapon-range', path: ['components', 'effector', 'rangeM'] },
  { name: 'fire-rate', path: ['components', 'effector', 'fireRate'] },
  { name: 'targets', path: ['components', 'effector', 'targets'] },
  { name: 'step-fire-time', path: ['components', 'durability', 'stepFireS'] },
  { name: 'deliver-rule', path: ['standingOrders', 'deliver'] },
  { name: 'return-after-idle', path: ['standingOrders', 'return', 'afterIdleS'] },
  { name: 'rules-of-engagement', path: ['standingOrders', 'roe'] },
  { name: 'withdraw-when-damaged', path: ['standingOrders', 'withdraw', 'whenDamaged'] },
]

type Table = Record<string, unknown>
const isRecord = (value: unknown): value is Table => typeof value === 'object' && value !== null && !Array.isArray(value)
const at = (value: unknown, path: ReadonlyArray<string>): unknown => path.reduce<unknown>((node, key) => isRecord(node) ? node[key] : undefined, value)
/** Removes the value at `path` and returns it; the tables around it stay. */
const take = (value: Table, path: ReadonlyArray<string>): unknown => {
  const parent = at(value, path.slice(0, -1)), key = path.at(-1)!
  if (!isRecord(parent)) return undefined
  const found = parent[key]
  delete parent[key]
  return found
}
/** Sets the value at `path`, making the tables around it; false where something else than a table is in the way. */
const put = (value: Table, path: ReadonlyArray<string>, leaf: unknown): boolean => {
  let node = value
  for (const key of path.slice(0, -1)) {
    node[key] ??= {}
    if (!isRecord(node[key])) return false
    node = node[key]
  }
  node[path.at(-1)!] = leaf
  return true
}

let loaded: Library | undefined
/** The library, read once; a library that does not check clean is never used. */
export const dispatchLibrary = (): Library => {
  if (loaded !== undefined) return loaded
  const library = read([join(import.meta.dir, 'library')])
  const errors = [...library.findings, ...[...library.comps.keys()].flatMap(id => check(library, id))].filter(finding => finding.level === 'error')
  if (errors.length > 0) throw new Error(`The dispatch library does not check clean: ${errors.map(finding => `${finding.where}: ${finding.text}`).join('; ')}`)
  return loaded = library
}

/**
 * The document a Definition's unit type is read into. A program types its
 * values in, from a Definition whose author is not recorded; the values are
 * that author's choice.
 */
const definition = 'definition'
const definitionOrigin = { made: 'generated', class: 'decided', evidence: 'Carried over from the Scenario Definition when it was published; who wrote the Definition is not recorded.' }

/** A word, true or false, or a list of those: never a number, nor a text that reads as a number with a unit. */
const wordsOnly = (value: unknown): boolean =>
  (typeof value === 'string' && quantity(value).unit === undefined) || typeof value === 'boolean' || (Array.isArray(value) && value.every(wordsOnly))

/** The library properties a unit type leaves for the unit-type schema to fill in with its own default (`config-schema.ts`). */
const leftToDefaults = (type: Table): ReadonlyArray<string> => {
  const parsed = unitTypeSchema.safeParse(type)
  // A unit type the schema refuses is refused when the Definition compiles, in the schema's own words.
  return parsed.success ? libraryMap.filter(row => at(type, row.path) === undefined && at(parsed.data, row.path) !== undefined).map(row => row.path.join('.')) : []
}

const expandUnitType = (raw: Table, library: Library): { readonly type: Table } | { readonly problems: ReadonlyArray<string> } => {
  const { is, ...type } = structuredClone(raw)
  if (typeof is !== 'string' || typeof type.id !== 'string') return { problems: ['"is" and "id" are each a name'] }
  const libraryType = library.comps.get(is)
  if (libraryType === undefined) return { problems: [`there is no library type "${is}"`] }
  const properties: Table = {}, problems: string[] = []
  for (const row of libraryMap) {
    const value = take(type, row.path), key = row.path.join('.')
    if (value === undefined) continue
    const unit = declOf(library, libraryType, row.name)?.unit
    if (unit === undefined ? !wordsOnly(value) : !num(value)) {
      problems.push(`${key} is ${unit === undefined ? 'a word, true or false, or a list of words' : `a plain number${unit === '1' ? '' : ` in ${unit}`}`}, not ${JSON.stringify(value)}`)
    } else properties[row.name] = unit === undefined || unit === '1' ? value : `${value} ${unit}`
  }
  const mode = resolve(library, libraryType, 'mobility-mode'), ownMode = properties['mobility-mode']
  if (ownMode !== undefined && mode.status === 'value' && mode.value !== ownMode) problems.push(`it moves "${String(mode.value)}"; a unit type that moves "${String(ownMode)}" is a different library type`)
  if (problems.length > 0) return { problems }
  const findings: Finding[] = []
  const document = component(definition, { origin: definitionOrigin, types: { [type.id]: { is, properties } } }, `scenario/${definition}/config`, findings)
  const scope: Library = { comps: new Map([...library.comps, [definition, document]]), words: library.words, findings }
  const ref = `${definition}/${type.id}`
  const errors = check(scope, ref).filter(finding => finding.level === 'error').map(finding => finding.text)
  if (errors.length > 0) return { problems: errors }
  const local = find(scope, ref)!
  type.components ??= {} // every unit type has its components table, even an empty one
  for (const row of libraryMap) {
    // The base declares each property in its key's unit, so a value in force is already in that unit.
    const answer = resolve(scope, local, row.name)
    if (answer.status === 'value' ? !put(type, row.path, answer.value) : answer.status !== 'unset') problems.push(`${row.name}: ${answer.status === 'value' ? `${row.path.slice(0, -1).join('.')} is not a table` : answer.trail.join('; ')}`)
  }
  if (problems.length > 0) return { problems }
  const expanded = { id: type.id, label: libraryType.label, ...type, 'expanded-from': is }, unset = leftToDefaults(expanded)
  if (unset.length > 0) return { problems: [`neither it nor its library type states ${unset.join(', ')}; state ${unset.length === 1 ? 'it' : 'them'}, so that no default of the dispatch schema decides ${unset.length === 1 ? 'it' : 'them'}`] }
  return { type: expanded }
}

/**
 * The publish hook (`WorldPack.publishScenarioConfig`): each unit type that
 * names a library type with `is` becomes a self-contained unit type. A
 * configuration without one is returned as it is, so publishing it again
 * changes nothing. Refusals are thrown at the unit type's path.
 */
export const publishEinsatzConfig = (config: unknown): unknown => {
  const unitTypes = isRecord(config) && Array.isArray(config.unitTypes) ? config.unitTypes : []
  if (!unitTypes.some(type => isRecord(type) && type.is !== undefined)) return config
  const library = dispatchLibrary(), issues: z.core.$ZodIssue[] = []
  const expanded = unitTypes.map((raw, index) => {
    if (!isRecord(raw) || raw.is === undefined) return raw
    const outcome = expandUnitType(raw, library)
    if ('type' in outcome) return outcome.type
    issues.push(...outcome.problems.map(problem => ({ code: 'custom' as const, path: ['unitTypes', index], message: refusal('library_type_refused', `Unit type "${String(raw.id)}" is "${String(raw.is)}": ${problem}`) })))
    return raw
  })
  if (issues.length > 0) throw new z.ZodError(issues)
  return { ...config as Table, unitTypes: expanded }
}
