import { join } from 'node:path'
import type { z } from 'zod'
import type { ScenarioDefinition } from '../../core/scenarios/definition.ts'
import { processPlantDefinitionSchema, type ProcessPlantDefinition } from './config.ts'
import type { ComponentDefinition } from './graph/index.ts'
import { processPlantComponentDefinitions } from './graph/component-registry.ts'
import { processPlantReadRecord, readRecordText, type ReadRecord } from './read-record.ts'
import { packSourceScan } from './read-record-scan.ts'
import { statedValuesFor, valuesAt } from './stated-values.ts'
import { kindDefaultsFile, libraryName } from './runtime/kind-defaults.ts'
import { runsOnNativeEngine } from './engine/port.ts'
import { resolveLd01UnitArtifact } from './engine/artifact.ts'
import { processPlantComponentBehaviorSourcePathByKind } from './runtime/behaviors/index.ts'


/**
 * The Pack's plant components (component library programme, step 7), generated from the code and committed:
 * one component per kind in the code registry, one composite per compiled Plant of the bundled Scenarios, and each
 * composite's read record (read-record.ts). They describe the code, which stays the authority: nothing in a Run reads
 * them, and a test fails when they differ from a fresh generation (scripts/process-plant/plant-library.ts writes them).
 *
 * A kind states its label, its ports and the names of its parameters, required or not, and carries its code name and
 * the file of its solver; it states no value: a Plant's numbers are in its read record. A composite names each
 * component of the Plant as a part of its kind, with any ports only that part has, and each connection; it carries the
 * Plant's selections and model digest. Inner parts (a pump's motor, flywheel, seals) are not in the registry: a person
 * names them in a second root, in a file of the kind's folder there, only where a study needs them.
 */

export const processPlantReadRecordDirectory = join(import.meta.dir, 'read-records')

/** The library files written by hand, not generated (step 8): each kind's defaults, which the solver reads, and the
 *  root's units file, under the Pack. */
export const handWrittenLibraryFile = (path: string): boolean => path === 'library/library.toml' || path.endsWith(`/${kindDefaultsFile}`)

type Table = { [key: string]: unknown }
const isTable = (value: unknown): value is Table => value !== null && typeof value === 'object' && !Array.isArray(value)
const key = (name: string): string => /^[A-Za-z0-9_-]+$/u.test(name) ? name : JSON.stringify(name)
const scalar = (value: unknown): string => {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return `[${value.map(scalar).join(', ')}]`
  if (isTable(value)) return Object.keys(value).length === 0 ? '{}' : `{ ${Object.entries(value).map(([name, inner]) => `${key(name)} = ${scalar(inner)}`).join(', ')} }`
  throw new Error(`the plant library cannot write ${String(value)} as TOML`)
}
/** A table written on one line where it fits in 100 characters; any other table gets a section of its own. */
const inline = (value: unknown): boolean => !isTable(value) || scalar(value).length <= 100

/** TOML for a document: a table's plain values first, then its tables as sections. */
export const toml = (document: Table, path: ReadonlyArray<string> = []): string => {
  const entries = Object.entries(document).filter(([, value]) => value !== undefined)
  const lines = entries.filter(([, value]) => inline(value)).map(([name, value]) => `${key(name)} = ${scalar(value)}`)
  const own = path.length === 0 || lines.length > 0 || entries.length === 0 ? [[...(path.length === 0 ? [] : [`[${path.map(key).join('.')}]`]), ...lines].join('\n')].filter(text => text !== '') : []
  return [...own, ...entries.filter(([, value]) => !inline(value)).map(([name, value]) => toml(value as Table, [...path, name]))].join('\n\n')
}

const direction = (value: string): string => value === 'bidirectional' ? 'both' : value
const parameterShape = (definition: ComponentDefinition): Record<string, z.ZodType> => {
  const shape = (definition.parametersSchema as { readonly shape?: Record<string, z.ZodType> }).shape
  if (shape === undefined) throw new Error(`kind ${definition.kind}: its parameters are not one table of named keys, so the plant library cannot declare them`)
  return shape
}

const kindComponent = (definition: ComponentDefinition): Table => {
  const kind = String(definition.kind), file = packSourceScan().kindFiles.get(kind)
  const solvedIn = processPlantComponentBehaviorSourcePathByKind.get(definition.kind)
  return {
    label: definition.label,
    origin: { made: 'generated', evidence: `The process-plant code registry: kind ${kind} in ${file}. Generated; edit the code, not this file.` },
    properties: Object.fromEntries(Object.entries(parameterShape(definition)).map(([name, schema]) => [name, {
      ...(schema.safeParse(undefined).success ? {} : { required: true }),
      ...(schema.description === undefined ? {} : { label: schema.description }),
    }])),
    ports: Object.fromEntries(Object.entries(definition.ports).map(([name, port]) => [name, {
      kind: port.kind, dir: direction(port.direction),
      ...(port.circuit === undefined && port.demand === undefined ? {} : { carried: { 'process-plant': { ...(port.circuit === undefined ? {} : { circuit: port.circuit }), ...(port.demand === undefined ? {} : { demand: port.demand }) } } }),
    }])),
    carried: { 'process-plant': { kind, ...(solvedIn === undefined ? {} : { 'solved-in': solvedIn.replace(/^.*\/packs\/process-plant\//u, '') }) } },
  }
}

/** A table with its keys sorted, all the way down: one text for one meaning, whatever order its keys were written in. */
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : isTable(value) ? Object.fromEntries(Object.keys(value).sort().map(name => [name, sorted(value[name])])) : value

/** An operating point less what overrides nothing: a component's empty table of parameter overrides, and an empty
 *  table of overrides. A parameter's own empty table stays: overrides replace whole parameters, so it is a value. */
const withoutEmptyOverrides = (point: unknown): unknown => {
  if (!isTable(point)) return point
  const out: Table = {}
  for (const [name, value] of Object.entries(point)) {
    const kept = name === 'parameterOverrides' && isTable(value) ? Object.fromEntries(Object.entries(value).filter(([, table]) => !(isTable(table) && Object.keys(table).length === 0))) : value
    if (!(name.endsWith('Overrides') && isTable(kept) && Object.keys(kept).length === 0)) out[name] = kept
  }
  return out
}

/** The first 12 hex digits of the sha256 of a definition's overrides, keys sorted; '' when it has none (see withoutEmptyOverrides). */
const overridesDigest = (definition: ProcessPlantDefinition): string => {
  const { parameterOverrides, valueOverrides } = withoutEmptyOverrides(definition.operatingPoint) as Table
  if (parameterOverrides === undefined && valueOverrides === undefined) return ''
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(sorted({ parameterOverrides, valueOverrides }))).digest('hex').slice(0, 12)
}

/** A Plant's folder name: its graph's id, and the digest of its overrides where it has any. Two Plants that differ only
 *  in their operating point or automation would share it; plantLibraryFiles refuses that rather than write one over the other. */
export const plantFolder = (record: ReadRecord, definition: ProcessPlantDefinition): string =>
  [libraryName(String(record.plant.graph.specId)), overridesDigest(definition)].filter(part => part !== '').join('-')

/** The values a Plant's model states (stated-values.ts) that are in force as stated, as properties of its composite with
 *  their class and evidence; a value an override changed is left to the read record. */
const statedProperties = (record: ReadRecord, definition: ProcessPlantDefinition): Table => {
  const stated = statedValuesFor(definition.model.ref)?.stated
  return Object.fromEntries(Object.entries(stated?.values ?? {}).flatMap(([name, entry]) => {
    const values = entry.at.flatMap(address => valuesAt(record.plant, address))
    if (values.length === 0 || values.some(({ value }) => value !== entry.value)) return []
    return [[name, { value: `${entry.value} ${entry.unit}`, class: entry.class, evidence: entry.evidence, label: entry.label }]]
  }))
}

/** The orders the model states between the stated properties, for the process-plant Pack (stated-values.ts); where
 *  each is read, and each order's verdict, are in the read record. */
const statedCarried = (properties: Table, definition: ProcessPlantDefinition): Table => {
  const stated = statedValuesFor(definition.model.ref)?.stated
  if (stated === undefined || Object.keys(properties).length === 0) return {}
  return { ordered: stated.ordered.map(list => list.filter(name => name in properties)).filter(list => list.length > 1) }
}

/**
 * An LD-01 Plant's identity beside its model digest (step 8): the artifact its unit runs, by the SHA-256 of the
 * artifact's manifest. The model digest names its graph (keys sorted; no kind defaults, since no TS solver reads it);
 * the artifact pins its state, which a restore on another artifact refuses. Nothing from outside the artifact enters
 * either: the model takes no parameters and the operating point no overrides.
 */
const nativeIdentity = (definition: ProcessPlantDefinition): Table => {
  if (!runsOnNativeEngine(definition.model.ref)) return {}
  const resolution = resolveLd01UnitArtifact()
  if (!resolution.ok) throw new Error(`an LD-01 Plant is refused: ${resolution.reason}`)
  return { 'artifact-sha256': resolution.artifact.manifestSha256 }
}

/** A Plant's composite: each component a part of its kind, each connection, its selections and model digest, and the
 *  values its model states, with the orders the Pack checks between them. */
const plantComposite = (record: ReadRecord, definition: ProcessPlantDefinition, folder: string): Table => {
  const { plant } = record
  const properties = statedProperties(record, definition)
  const kinds = new Map(processPlantComponentDefinitions.map(entry => [entry.kind, entry]))
  const endOf = (ref: string) => ({ part: ref.slice(0, ref.lastIndexOf('.')), port: ref.slice(ref.lastIndexOf('.') + 1) })
  const overrides = overridesDigest(definition)
  return {
    label: plant.graph.title,
    origin: { made: 'generated', evidence: `Compiled by the process-plant Pack from the model, operating point and automation it carries. Its numbers, with their sources and classes, are in read-records/${folder}.tsv. Generated; edit the code, not this file.` },
    ...(Object.keys(properties).length === 0 ? {} : { properties }),
    parts: Object.fromEntries(plant.graph.components.map(component => {
      const own = Object.entries(component.ports).filter(([name]) => kinds.get(component.kind)?.ports[name] === undefined)
      return [String(component.id), {
        is: libraryName(String(component.kind)), label: component.label,
        ...(own.length === 0 ? {} : { ports: Object.fromEntries(own.map(([name, port]) => [name, { kind: port.kind, dir: direction(port.direction) }])) }),
      }]
    })),
    connections: Object.fromEntries(plant.sourceGraph.connections.map(connection => [String(connection.id), { a: endOf(String(connection.from)), b: endOf(String(connection.to)) }])),
    carried: {
      'process-plant': {
        model: definition.model.ref,
        'model-parameters': definition.model.parameters,
        'operating-point': definition.operatingPoint.ref,
        ...(overrides === '' ? {} : { 'overrides-digest': overrides }),
        automation: definition.automation.ref,
        'model-digest': plant.modelDigest,
        ...nativeIdentity(definition),
        ...statedCarried(properties, definition),
      },
    },
  }
}

/** The distinct Plant definitions of the bundled Scenarios, each once: compared with keys sorted, and with what overrides
 *  nothing left out (withoutEmptyOverrides). */
export const builtinPlantDefinitions = (scenarios: ReadonlyArray<ScenarioDefinition>): ReadonlyArray<ProcessPlantDefinition> => {
  const found = new Map<string, ProcessPlantDefinition>()
  for (const scenario of scenarios) for (const pack of scenario.packs) if (pack.id === 'process-plant') for (const item of pack.items) {
    if (item.type !== 'plant') continue
    const definition = processPlantDefinitionSchema.parse({ id: 'plant', model: item.model, operatingPoint: withoutEmptyOverrides(item.operatingPoint), automation: item.automation })
    found.set(JSON.stringify(sorted([definition.model, definition.operatingPoint, definition.automation])), definition)
  }
  return [...found.values()]
}

/** The files of one Plant, by path under the Pack: its composite and its committed read record. */
export const plantFiles = (definition: ProcessPlantDefinition, record: ReadRecord = processPlantReadRecord(definition)): ReadonlyMap<string, string> => {
  const folder = plantFolder(record, definition)
  return new Map([
    [`library/${folder}/component.toml`, `${toml(plantComposite(record, definition, folder))}\n`],
    [`read-records/${folder}.tsv`, readRecordText(record)],
  ])
}

/** Every generated file, by path under the Pack: the kinds, and the composite and read record of each bundled Plant. */
export const plantLibraryFiles = (scenarios: ReadonlyArray<ScenarioDefinition>): ReadonlyMap<string, string> => {
  const files = new Map<string, string>()
  const add = (path: string, text: string): void => {
    if (files.has(path)) throw new Error(`two generated files would be ${path}; the plant library names each kind and Plant once`)
    files.set(path, text)
  }
  for (const definition of processPlantComponentDefinitions) add(`library/${libraryName(String(definition.kind))}/component.toml`, `${toml(kindComponent(definition))}\n`)
  for (const definition of builtinPlantDefinitions(scenarios)) for (const [path, text] of plantFiles(definition)) add(path, text)
  return new Map([...files].sort(([a], [b]) => a.localeCompare(b)))
}
