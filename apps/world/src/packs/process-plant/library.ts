import { join, relative } from 'node:path'
import { z } from 'zod'
import type { ScenarioDefinition } from '../../core/scenarios/definition.ts'
import { processPlantDefinitionSchema, type ProcessPlantDefinition } from './config.ts'
import { processPlantComponentDefinitions, type ComponentDefinition } from './graph/index.ts'
import { processPlantReadRecord, readRecordText, type ReadRecord } from './read-record.ts'
import { componentBehaviorDefinitions, componentInitialReconciliationDefinitions, processPlantComponentBehaviorSourcePathByKind } from './runtime/behaviors/index.ts'

/**
 * The Pack's plant components (component library programme, step 7), generated from the code and committed:
 * one component per kind in the code registry, one composite per compiled Plant of the bundled Scenarios, and each
 * composite's read record (read-record.ts). They describe the code, which stays the authority: nothing in a Run reads
 * them, and a test fails when they differ from a fresh generation (scripts/process-plant/plant-library.ts writes them).
 *
 * A kind states its label, its ports and the names of its parameters, required or not; the shared package
 * (`@shared/components`) checks them. What the package does not read travels in `[carried.process-plant]`: the kind's
 * code name, its variables as declared, a port's circuit and demand, the behaviours that solve it and where. Its
 * parameters state no value: a Plant's numbers are in its read record. A composite names each component of the Plant
 * as a part of its kind, with the ports the kind gives that part alone, and each connection; its signals, model digest
 * and selections are carried. Inner parts (a pump's motor, flywheel, seals) are not in the registry: a person names
 * them in a second root, in a file of the kind's folder there, only where a study needs them.
 */

export const processPlantLibraryRoot = join(import.meta.dir, 'library')
export const processPlantReadRecordDirectory = join(import.meta.dir, 'read-records')
const packDir = import.meta.dir

/** A folder name for the shared package: small letters, digits and hyphens. */
export const libraryName = (name: string): string => name.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').replace(/([A-Z])([A-Z][a-z])/gu, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')

type Table = { [key: string]: unknown }
const isTable = (value: unknown): value is Table => value !== null && typeof value === 'object' && !Array.isArray(value)
const key = (name: string): string => /^[A-Za-z0-9_-]+$/u.test(name) ? name : JSON.stringify(name)
const scalar = (value: unknown): string => {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'number') return Number.isNaN(value) ? 'nan' : value === Infinity ? 'inf' : value === -Infinity ? '-inf' : String(value)
  if (Array.isArray(value)) return `[${value.map(scalar).join(', ')}]`
  if (isTable(value)) return Object.keys(value).length === 0 ? '{}' : `{ ${Object.entries(value).map(([name, inner]) => `${key(name)} = ${scalar(inner)}`).join(', ')} }`
  throw new Error(`the plant library cannot write ${String(value)} as TOML`)
}
const tableArray = (value: unknown): value is Table[] => Array.isArray(value) && value.length > 0 && value.every(isTable)
/** A table written on one line where it fits in 100 characters; any other table gets a section of its own. */
const holdsTableList = (value: unknown): boolean => tableArray(value) || (isTable(value) && Object.values(value).some(holdsTableList))
const inline = (value: unknown): boolean => !isTable(value) || (!holdsTableList(value) && scalar(value).length <= 100)

/** TOML for a document: a table's plain values first, then its tables as sections, then its lists of tables. */
export const toml = (document: Table, path: ReadonlyArray<string> = []): string => {
  const entries = Object.entries(document).filter(([, value]) => value !== undefined)
  const head = path.length === 0 ? [] : [`[${path.map(key).join('.')}]`]
  const lines = entries.filter(([, value]) => inline(value) && !tableArray(value)).map(([name, value]) => `${key(name)} = ${scalar(value)}`)
  const own = path.length === 0 || lines.length > 0 || entries.length === 0 ? [[...head, ...lines].join('\n')].filter(text => text !== '') : []
  const sections = entries.filter(([, value]) => !inline(value) && !tableArray(value)).map(([name, value]) => toml(value as Table, [...path, name]))
  const lists = entries.filter(([, value]) => tableArray(value)).flatMap(([name, value]) => (value as Table[]).map(item =>
    [`[[${[...path, name].map(key).join('.')}]]`, ...Object.entries(item).filter(([, inner]) => inner !== undefined).map(([inner, x]) => `${key(inner)} = ${scalar(x)}`)].join('\n')))
  return [...own, ...sections, ...lists].join('\n\n')
}

const direction = (value: string): string => value === 'bidirectional' ? 'both' : value
const parameterShape = (definition: ComponentDefinition): Record<string, z.ZodType> => {
  const shape = (definition.parametersSchema as { readonly shape?: Record<string, z.ZodType> }).shape
  if (shape === undefined) throw new Error(`kind ${definition.kind}: its parameters are not one table of named keys, so the plant library cannot declare them`)
  return shape
}

/** The definitions file of each kind, from the registry's own modules. */
const definitionFiles = async (): Promise<ReadonlyMap<ComponentDefinition, string>> => {
  const files = new Map<ComponentDefinition, string>()
  for (const path of [...new Bun.Glob('graph/*-component-definitions.ts').scanSync({ cwd: packDir })].sort()) {
    for (const exported of Object.values(await import(join(packDir, path)) as Record<string, unknown>)) {
      if (Array.isArray(exported)) for (const definition of exported) if (processPlantComponentDefinitions.includes(definition)) files.set(definition, path)
    }
  }
  return files
}

const kindComponent = (definition: ComponentDefinition, file: string | undefined): Table => {
  const kind = String(definition.kind)
  const solvedIn = processPlantComponentBehaviorSourcePathByKind.get(definition.kind)
  return {
    label: definition.label,
    origin: { made: 'generated', evidence: `The process-plant code registry: kind ${kind} in ${file ?? 'graph/component-registry.ts'}. Generated; edit the code, not this file.` },
    properties: Object.fromEntries(Object.entries(parameterShape(definition)).map(([name, schema]) => [name, {
      ...(schema.safeParse(undefined).success ? {} : { required: true }),
      ...(schema.description === undefined ? {} : { label: schema.description }),
    }])),
    ports: Object.fromEntries(Object.entries(definition.ports).map(([name, port]) => [name, {
      kind: port.kind, dir: direction(port.direction),
      ...(port.circuit === undefined && port.demand === undefined ? {} : { carried: { 'process-plant': { ...(port.circuit === undefined ? {} : { circuit: port.circuit }), ...(port.demand === undefined ? {} : { demand: port.demand }) } } }),
    }])),
    carried: {
      'process-plant': {
        kind,
        ...(definition.resolveAdditionalPorts === undefined ? {} : { 'adds-ports': 'Each part may have more ports, from its parameters.' }),
        ...(definition.resolveAdditionalVariables === undefined ? {} : { 'adds-variables': 'Each part may have more variables, from its parameters.' }),
        ...(solvedIn === undefined ? {} : { 'solved-in': relative(packDir, join(packDir, '../../..', solvedIn)) }),
        behaviours: componentBehaviorDefinitions.filter(behavior => behavior.componentKind === kind).map(behavior => `${behavior.phase}: ${behavior.id}`),
        'initial-reconciliations': componentInitialReconciliationDefinitions.filter(entry => entry.componentKind === kind).map(entry => entry.id),
        variables: definition.variables.map(variable => ({ ...variable })),
      },
    },
  }
}

/** A Plant's composite: each component a part of its kind, each connection, and what the package does not read. */
const plantComposite = (record: ReadRecord, definition: ProcessPlantDefinition, folder: string): Table => {
  const { plant } = record
  const kinds = new Map(processPlantComponentDefinitions.map(entry => [entry.kind, entry]))
  const endOf = (ref: string) => ({ part: ref.slice(0, ref.lastIndexOf('.')), port: ref.slice(ref.lastIndexOf('.') + 1) })
  const withoutPresentation = (metadata: Table | undefined): Table | undefined => {
    if (metadata === undefined) return undefined
    const { presentation: _presentation, ...rest } = metadata
    return Object.keys(rest).length === 0 ? undefined : rest
  }
  return {
    label: plant.graph.title,
    origin: { made: 'generated', evidence: `Compiled by the process-plant Pack from model ${definition.model.ref} ${JSON.stringify(definition.model.parameters)}, operating point ${definition.operatingPoint.ref}. Its numbers, with their sources and classes, are in read-records/${folder}.tsv. Generated; edit the code, not this file.` },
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
        automation: definition.automation.ref,
        'graph-id': String(plant.graph.specId),
        'model-digest': plant.modelDigest,
        'read-record': `read-records/${folder}.tsv`,
        parts: Object.fromEntries(plant.graph.components.flatMap(component => {
          const metadata = withoutPresentation(component.metadata as Table | undefined)
          return metadata === undefined ? [] : [[String(component.id), metadata]]
        })),
        connections: Object.fromEntries(plant.sourceGraph.connections.map(connection => [String(connection.id), {
          kind: connection.connectionKind,
          ...(connection.service === undefined ? {} : { service: connection.service }),
          ...(connection.nominalFluid === undefined ? {} : { fluid: connection.nominalFluid }),
          ...(connection.designPhase === undefined ? {} : { phase: connection.designPhase }),
          ...(connection.solverModel === undefined ? {} : { solver: connection.solverModel }),
        }])),
        signals: Object.fromEntries([...plant.graph.signalBindingByTagId].map(([tag, binding]) => [String(tag), String(binding.path)]).sort(([a], [b]) => a!.localeCompare(b!))),
      },
    },
  }
}

/** The distinct Plant definitions of the bundled Scenarios, each once. */
export const builtinPlantDefinitions = (scenarios: ReadonlyArray<ScenarioDefinition>): ReadonlyArray<ProcessPlantDefinition> => {
  const found = new Map<string, ProcessPlantDefinition>()
  for (const scenario of scenarios) for (const pack of scenario.packs) if (pack.id === 'process-plant') for (const item of pack.items) {
    if (item.type !== 'plant') continue
    const definition = processPlantDefinitionSchema.parse({ id: 'plant', model: item.model, operatingPoint: item.operatingPoint, automation: item.automation })
    found.set(JSON.stringify([definition.model, definition.operatingPoint, definition.automation]), definition)
  }
  return [...found.values()]
}

/** The files of one Plant: its composite and its read record, by path under the Pack. */
export const plantFiles = (definition: ProcessPlantDefinition): ReadonlyMap<string, string> => {
  const record = processPlantReadRecord(definition)
  const folder = libraryName(String(record.plant.graph.specId))
  return new Map([
    [`library/${folder}/component.toml`, `${toml(plantComposite(record, definition, folder))}\n`],
    [`read-records/${folder}.tsv`, readRecordText(record)],
  ])
}

/** Every generated file, by path under the Pack: the kinds, and the composite and read record of each bundled Plant. */
export const plantLibraryFiles = async (scenarios: ReadonlyArray<ScenarioDefinition>): Promise<ReadonlyMap<string, string>> => {
  const files = new Map<string, string>(), definitionsFile = await definitionFiles()
  const add = (path: string, text: string): void => {
    if (files.has(path)) throw new Error(`two generated files would be ${path}; the plant library names each kind and Plant once`)
    files.set(path, text)
  }
  for (const definition of processPlantComponentDefinitions) add(`library/${libraryName(String(definition.kind))}/component.toml`, `${toml(kindComponent(definition, definitionsFile.get(definition)))}\n`)
  for (const definition of builtinPlantDefinitions(scenarios)) for (const [path, text] of plantFiles(definition)) add(path, text)
  return new Map([...files].sort(([a], [b]) => a.localeCompare(b)))
}
