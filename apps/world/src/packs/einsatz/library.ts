import { join } from 'node:path'
import { check, component, find, read, resolve, type Finding, type Library } from '@shared/components'
import { z } from 'zod'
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
 * once, and each library type states its values.
 */

/**
 * The Pack's map from each library property to the unit-type key that holds
 * it, in that key's unit. Every key that holds one value (a word, a number,
 * true or false, or a list of words) is here; a key that holds a table
 * (`lexicon`, `properties`, `standingOrders.onStepLost`) is not in the library
 * and a use writes it in full.
 */
export const libraryMap: ReadonlyArray<{ readonly name: string; readonly path: ReadonlyArray<string>; readonly unit?: string }> = [
  { name: 'icon', path: ['icon'] },
  { name: 'tags', path: ['tags'] },
  { name: 'public', path: ['public'] },
  { name: 'mobility-mode', path: ['components', 'mobility', 'mode'] },
  { name: 'speed-factor', path: ['components', 'mobility', 'speedFactor'], unit: '1' },
  { name: 'speed', path: ['components', 'mobility', 'speedMps'], unit: 'm/s' },
  { name: 'mobilize-time', path: ['components', 'mobility', 'mobilizeS'], unit: 's' },
  { name: 'provides', path: ['components', 'service', 'provides'] },
  { name: 'on-scene-time', path: ['components', 'service', 'onSceneS'], unit: 's' },
  { name: 'carry-capacity', path: ['components', 'carry', 'capacity'], unit: 'count' },
  { name: 'carry-classes', path: ['components', 'carry', 'classes'] },
  { name: 'accepts', path: ['components', 'receiving', 'accepts'] },
  { name: 'slots', path: ['components', 'receiving', 'slots'], unit: 'count' },
  { name: 'handover-time', path: ['components', 'receiving', 'handoverS'], unit: 's' },
  { name: 'accepting', path: ['components', 'receiving', 'accepting'] },
  { name: 'detect-range', path: ['components', 'sensor', 'detectM'], unit: 'm' },
  { name: 'identify-range', path: ['components', 'sensor', 'identifyM'], unit: 'm' },
  { name: 'signature-factor', path: ['components', 'signature', 'factor'], unit: '1' },
  { name: 'halted-factor', path: ['components', 'signature', 'haltedFactor'], unit: '1' },
  { name: 'conceal-after', path: ['components', 'signature', 'concealAfterS'], unit: 's' },
  { name: 'fired-factor', path: ['components', 'signature', 'firedFactor'], unit: '1' },
  { name: 'weapon-range', path: ['components', 'effector', 'rangeM'], unit: 'm' },
  { name: 'fire-rate', path: ['components', 'effector', 'fireRate'], unit: '1' },
  { name: 'targets', path: ['components', 'effector', 'targets'] },
  { name: 'step-fire-time', path: ['components', 'durability', 'stepFireS'], unit: 's' },
  { name: 'deliver-rule', path: ['standingOrders', 'deliver'] },
  { name: 'return-after-idle', path: ['standingOrders', 'return', 'afterIdleS'], unit: 's' },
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

/** The document a Definition's unit type is read into: its values are the Definition author's choice. */
const definition = 'definition'
const definitionOrigin = { made: 'person', class: 'decided', evidence: 'Stated in the Scenario Definition.' }

const expandUnitType = (raw: Table, library: Library): { readonly type: Table } | { readonly problems: ReadonlyArray<string> } => {
  const { is, ...type } = structuredClone(raw)
  if (typeof is !== 'string' || typeof type.id !== 'string') return { problems: ['"is" and "id" are each a name'] }
  const properties: Table = {}
  for (const row of libraryMap) {
    const value = take(type, row.path)
    if (value !== undefined) properties[row.name] = typeof value === 'number' && row.unit !== undefined && row.unit !== '1' ? `${value} ${row.unit}` : value
  }
  const findings: Finding[] = []
  const document = component(definition, { origin: definitionOrigin, types: { [type.id]: { is, properties } } }, `scenario/${definition}/config`, findings)
  const scope: Library = { comps: new Map([...library.comps, [definition, document]]), words: library.words, findings }
  const ref = `${definition}/${type.id}`
  const errors = check(scope, ref).filter(finding => finding.level === 'error').map(finding => finding.text)
  if (errors.length > 0) return { problems: errors }
  const local = find(scope, ref)!, problems: string[] = []
  type.components ??= {} // every unit type has its components table, even an empty one
  for (const row of libraryMap) {
    // The base declares each property in its key's unit, so a value in force is already in that unit.
    const answer = resolve(scope, local, row.name)
    if (answer.status === 'value' ? !put(type, row.path, answer.value) : answer.status !== 'unset') problems.push(`${row.name}: ${answer.status === 'value' ? `${row.path.slice(0, -1).join('.')} is not a table` : answer.trail.join('; ')}`)
  }
  return problems.length > 0 ? { problems } : { type: { id: type.id, label: type.label ?? library.comps.get(is)?.label, ...type, 'expanded-from': is } }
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

/** The seven numeric defaults of the unit-type schema (`config-schema.ts`), which programme step 6 removes; `mobilizeS` is one in each mobility mode. */
const defaultedKeys = [['mobility', 'speedFactor'], ['mobility', 'mobilizeS'], ['signature', 'haltedFactor'], ['signature', 'concealAfterS'], ['signature', 'firedFactor'], ['effector', 'fireRate']] as const

/** The unit types written in full that leave a defaulted value unstated, and which; a type that names a library type is not one. */
export const unitTypesLeaningOnDefaults = (config: unknown): ReadonlyArray<{ readonly id: unknown; readonly keys: ReadonlyArray<string> }> =>
  (isRecord(config) && Array.isArray(config.unitTypes) ? config.unitTypes : []).filter(type => isRecord(type) && type.is === undefined).flatMap(type => {
    const keys = defaultedKeys.filter(([name, key]) => {
      const part = at(type, ['components', name])
      return isRecord(part) && part[key] === undefined && (key !== 'speedFactor' || part.mode === 'road')
    }).map(path => `components.${path.join('.')}`)
    return keys.length > 0 ? [{ id: (type as Table).id, keys }] : []
  })
