import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { z } from 'zod'
import type { ProcessPlantDefinition } from './config.ts'
import { compilePlantGraph, processPlantComponentRegistry, type CompiledPlantGraph, type ComponentDefinition, type ComponentKind, type PlantGraphSpec } from './graph/index.ts'
import { compileProcessPlant, type CompiledProcessPlant } from './plant-compiler.ts'
import { resolveProcessPlantAutomation, resolveProcessPlantModel } from './plant-definitions.ts'
import { runsOnNativeEngine } from './engine/port.ts'
import { observeCodeDefaults } from './runtime/component-helpers.ts'
import { createProcessPlantRuntime } from './runtime/runtime.ts'

/**
 * The read record of one compiled Plant (component library programme, step 7): every number of its model, with its
 * value, where it came from and how it is known, and whether the solver read it in a dry run. It describes; it infers
 * nothing, and nothing reads it back: the code stays the authority (apps/world/AGENTS.md).
 *
 * The dry run compiles the Plant's graph again through the code registry with every component's parsed parameters
 * and every connection's physical spec watched, derives its automation, creates its TS runtime and takes one step,
 * and asks the runtime for its transient diagnostics once. The parameter helpers tell it of each code default they
 * return (runtime/component-helpers.ts). A Plant its native unit solves (the engine table, engine/port.ts) is compiled
 * only: no TS solver reads its numbers, so each is listed with "-" for read, and its graph (an LD-01 unit's, its
 * artifact's) is described as it stands, with no operating point. The run is checked against the real compile and a plain step: the
 * instrument changes no value.
 *
 * Sources: "graph", the value the Plant Model's graph states; "operating point", a value the operating point set
 * (assembly/pwr-operating-point.ts) where the graph states none or another; "schema default", a value the kind's
 * parameter schema filled in; "code default", a value a parameter helper returned because nothing stated one;
 * "decided in code", a key the code read and found absent, whose meaning the code then decided at that line, the
 * value not seen here. Classes: "computed" for the operating point's values, "unsourced" for every other number: no
 * file names a source. A site is file:line under this Pack, the line that asked; the run keeps every frame
 * (readRecordEnvironment).
 *
 * Not seen: a branch the one step does not take (a coasting pump's coastdown, a trip), defaults the operating point
 * writes inline before compiling, a key read from a copy the code made before the watch, and the reads of the
 * validations the compiler runs. Numbers outside the parameters and physical specs (variable limits, link initial
 * values, the time step) are listed with "-" for read: nothing watches them.
 */

export interface ReadRecordRow {
  /** component, connection or plant */
  readonly owner: 'component' | 'connection' | 'plant'
  readonly id: string
  /** A dotted path; a parameter's own key for a component's parameters, physical.* for a connection's spec. */
  readonly key: string
  readonly value: string
  readonly source: string
  readonly class: 'unsourced' | 'computed'
  /** read, not read, or "-" where nothing watches the number */
  readonly read: 'read' | 'not read' | '-'
}

export interface ReadRecord {
  readonly plant: CompiledProcessPlant
  readonly rows: ReadonlyArray<ReadRecordRow>
}

const packDir = import.meta.dir
const self = import.meta.path
const helpers = join(packDir, 'runtime', 'component-helpers.ts')
const site = (file: string, line: number): string => `${relative(packDir, file)}:${line}`
const siteOf = (frame: { readonly file: string; readonly line: number } | undefined): string => frame === undefined ? '' : `, ${site(frame.file, frame.line)}`

type Frame = { readonly file: string; readonly line: number }
const frames = (): ReadonlyArray<Frame> => (new Error().stack ?? '').split('\n').flatMap(text => {
  const match = /\(?(\/[^()]+?):(\d+):\d+\)?\s*$/u.exec(text)
  return match === null || match[1] === self ? [] : [{ file: match[1]!, line: Number(match[2]) }]
})

/** Each parameter schema default, file:line under the Pack, found in the Pack's source: a schema keeps no line. */
let schemaSites: ReadonlyMap<string, ReadonlyArray<Frame>> | undefined
const schemaSite = (key: string): string => {
  if (schemaSites === undefined) {
    const found = new Map<string, Frame[]>()
    for (const path of [...new Bun.Glob('**/*.ts').scanSync({ cwd: packDir })].filter(path => !path.endsWith('.test.ts')).sort()) {
      const file = join(packDir, path), source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/\b([A-Za-z0-9_]+): z\.[^\n]*?\.default\(/gu)) {
        found.set(match[1]!, [...(found.get(match[1]!) ?? []), { file, line: source.slice(0, match.index).split('\n').length }])
      }
    }
    schemaSites = found
  }
  const list = schemaSites.get(key) ?? []
  return list.length === 0 ? '' : `, ${list.map(entry => site(entry.file, entry.line)).join(' or ')}`
}

/** The read record needs every call to keep its frame, so a default is found at the line that asked for it: Bun's
 *  engine drops the frame of a call in tail position unless it runs with tail calls off. */
export const readRecordEnvironment = { BUN_JSC_useTailCalls: '0' } as const
const assertFramesKept = (): void => {
  if (process.env.BUN_JSC_useTailCalls !== readRecordEnvironment.BUN_JSC_useTailCalls) {
    throw new Error('the read record runs only with BUN_JSC_useTailCalls=0, so no call loses its frame; run scripts/process-plant/plant-library.ts')
  }
}

type Seen = { readonly path: string; readonly present: boolean; readonly site?: string }
type Box = { id: string; readonly seen: Seen[] }
let watching = false

/** A watched object: every own key read and every absent key asked for is noted in its box, with a path; nested tables
 *  and lists are watched in turn. A key its prototype answers (a list's map) is not a value of the Plant. */
const watch = <T extends object>(value: T, box: Box, path: string, cache = new WeakMap<object, object>()): T => {
  const known = cache.get(value)
  if (known !== undefined) return known as T
  const proxy = new Proxy(value, {
    get(target, key, receiver) {
      const found: unknown = Reflect.get(target, key, receiver)
      if (typeof key !== 'string') return found
      const at = path === '' ? key : `${path}.${key}`
      const own = Object.hasOwn(target, key)
      if (watching && (own || !(key in target))) {
        const stack = frames(), first = stack[0]
        // The schema check of a parsed value reads every key; the helpers report their own defaults.
        if (first !== undefined && !first.file.includes('/node_modules/') && (own || first.file !== helpers)) box.seen.push(own ? { path: at, present: true } : { path: at, present: false, site: site(first.file, first.line) })
      }
      return found !== null && typeof found === 'object' ? watch(found, box, at, cache) : found
    },
  })
  cache.set(value, proxy)
  return proxy
}

/** Every number and every true or false in a value, by dotted path; words are names, not numbers of the Plant. */
const leaves = (value: unknown, path: string, out: Array<readonly [string, number | boolean]> = []): Array<readonly [string, number | boolean]> => {
  if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) leaves(inner, path === '' ? key : `${path}.${key}`, out)
  else if (typeof value === 'number' || typeof value === 'boolean') out.push([path, value])
  return out
}
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value)
const leafOf = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((node, key) => node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined, value)

/** A registry whose kinds hand their parsed parameters out watched, each in a box of its own; every other part of a
 *  kind is the code's own. */
const watchedRegistry = (boxes: Map<unknown, Box>): ReadonlyMap<ComponentKind, ComponentDefinition> => new Map([...processPlantComponentRegistry].map(([kind, definition]) => [kind, {
  ...definition,
  parametersSchema: {
    safeParse: (input: unknown) => {
      const parsed = definition.parametersSchema.safeParse(input)
      if (!parsed.success || parsed.data === null || typeof parsed.data !== 'object') return parsed
      const box: Box = { id: '', seen: [] }, data = watch(parsed.data, box, '')
      boxes.set(data, box)
      return { ...parsed, data }
    },
  } as unknown as z.ZodType<unknown>,
}]))

const plainValues = (plant: CompiledProcessPlant, native: boolean): unknown => {
  if (native) return null
  const runtime = createProcessPlantRuntime({ system: plant })
  runtime.tick(plant.graph.timestep.fixedStepMs)
  return { values: runtime.checkpoint().values, diagnostics: runtime.pwrTransientDiagnostics() }
}

/** The dry run: the boxes of every component and connection, and the code defaults the helpers returned. */
const dryRun = (definition: ProcessPlantDefinition, plant: CompiledProcessPlant) => {
  const native = runsOnNativeEngine(plant.modelRef)
  const parsed = new Map<unknown, Box>(), boxes: Box[] = []
  const defaults: Array<{ readonly id: string; readonly key: string; readonly value: unknown; readonly site: string }> = []
  watching = true
  observeCodeDefaults((component, key, value) => {
    defaults.push({ id: String(component.id), key, value, site: siteOf(frames().find(frame => frame.file !== helpers)) })
  })
  let graph: CompiledPlantGraph
  let watched: unknown
  try {
    const compiled = compilePlantGraph(plant.sourceGraph, watchedRegistry(parsed))
    for (const component of compiled.components) {
      const box = parsed.get(component.parameters)
      if (box === undefined) throw new Error(`the read record lost the parameters of ${component.id}`)
      box.id = String(component.id)
      boxes.push(box)
    }
    graph = {
      ...compiled,
      links: compiled.links.map(link => {
        if (link.physical === undefined) return link
        const box: Box = { id: String(link.id), seen: [] }
        boxes.push(box)
        return { ...link, physical: watch({ ...link.physical }, box, 'physical') }
      }),
    }
    resolveProcessPlantAutomation(definition.automation, plant.modelRef, graph)
    if (!native) {
      const runtime = createProcessPlantRuntime({ system: { ...plant, graph } })
      runtime.tick(plant.graph.timestep.fixedStepMs)
      runtime.pwrTransientDiagnostics()
      watching = false
      watched = { values: runtime.checkpoint().values, diagnostics: runtime.pwrTransientDiagnostics() }
    } else watched = null
  } finally {
    watching = false
    observeCodeDefaults(null)
  }
  const plain = plainValues(plant, native)
  // The instrument changes nothing: the watched compile is the real one, and the watched step gives the plain step's values.
  if (JSON.stringify(graph.components) !== JSON.stringify(plant.graph.components) || JSON.stringify(graph.variables) !== JSON.stringify(plant.graph.variables)) {
    throw new Error(`the read record's compile of ${plant.id} differs from the Plant's own compile`)
  }
  if (JSON.stringify(watched) !== JSON.stringify(plain)) throw new Error(`the read record's step of ${plant.id} differs from a plain step`)
  return { boxes, defaults }
}

/**
 * The read record of a Plant definition. It compiles the definition as a Run would (an LD-01 Plant from its artifact,
 * refused without one), so it takes the values a Run takes and no others.
 */
export const processPlantReadRecord = (definition: ProcessPlantDefinition): ReadRecord => {
  assertFramesKept()
  const plant = compileProcessPlant(definition)
  const before: PlantGraphSpec = resolveProcessPlantModel(definition.model)
  const { boxes, defaults } = dryRun(definition, plant)
  const seen = new Map<string, Seen[]>()
  for (const box of boxes) seen.set(box.id, [...(seen.get(box.id) ?? []), ...box.seen])
  const rows: ReadRecordRow[] = []
  // A natively solved Plant's numbers go to its unit whole: no TS solver reads them, so none is marked read or not.
  const solved = !runsOnNativeEngine(plant.modelRef)
  const wasRead = (id: string, path: string): ReadRecordRow['read'] => !solved ? '-' : seen.get(id)?.some(entry => entry.present && entry.path === path) === true ? 'read' : 'not read'
  const decided = (id: string): Seen[] => solved ? seen.get(id)?.filter(entry => !entry.present) ?? [] : []
  const authored = new Map(before.components.map(component => [String(component.id), component.parameters]))
  const stated = new Map(plant.sourceGraph.components.map(component => [String(component.id), component.parameters]))
  for (const component of plant.graph.components) {
    const id = String(component.id)
    const own: ReadRecordRow[] = leaves(component.parameters, '').map(([key, value]) => {
      const inSource = leafOf(stated.get(id), key), inGraph = leafOf(authored.get(id), key)
      const source = inSource === undefined ? `schema default${schemaSite(key.split('.').at(-1)!)}`
        : JSON.stringify(inSource) === JSON.stringify(inGraph) ? 'graph' : 'operating point'
      return { owner: 'component', id, key, value: text(value), source, class: source === 'operating point' ? 'computed' : 'unsourced', read: wasRead(id, key) }
    })
    const helperDefaults = defaults.filter(entry => entry.id === id)
    const byKey = new Map<string, ReadRecordRow>()
    for (const entry of helperDefaults) byKey.set(`${entry.key} ${entry.site}`, { owner: 'component', id, key: entry.key, value: text(entry.value), source: `code default${entry.site}`, class: 'unsourced', read: 'read' })
    for (const entry of decided(id)) {
      if (helperDefaults.some(found => found.key === entry.path)) continue
      byKey.set(`${entry.path} ${entry.site}`, { owner: 'component', id, key: entry.path, value: '?', source: `decided in code, ${entry.site}`, class: 'unsourced', read: 'read' })
    }
    rows.push(...[...own, ...byKey.values()].sort((a, b) => a.key.localeCompare(b.key) || a.source.localeCompare(b.source)))
    for (const override of plant.sourceGraph.components.find(candidate => String(candidate.id) === id)?.variables ?? []) {
      for (const [key, value] of leaves(override, `variables.${override.path}`)) {
        if (typeof value === 'number') rows.push({ owner: 'component', id, key, value: text(value), source: 'graph', class: 'unsourced', read: '-' })
      }
    }
  }
  for (const connection of plant.sourceGraph.connections) {
    const id = String(connection.id), out: ReadRecordRow[] = []
    for (const [key, value] of leaves(connection.physical ?? {}, 'physical')) out.push({ owner: 'connection', id, key, value: text(value), source: 'graph', class: 'unsourced', read: wasRead(id, key) })
    for (const entry of decided(id)) out.push({ owner: 'connection', id, key: entry.path, value: '?', source: `decided in code, ${entry.site}`, class: 'unsourced', read: 'read' })
    for (const variable of connection.variables) {
      for (const [key, value] of leaves(variable, `variables.${variable.path}`)) {
        if (typeof value === 'number') out.push({ owner: 'connection', id, key, value: text(value), source: 'graph', class: 'unsourced', read: '-' })
      }
    }
    rows.push(...[...new Map(out.map(row => [`${row.key} ${row.source}`, row])).values()])
  }
  rows.unshift({ owner: 'plant', id: String(plant.graph.specId), key: 'timestep.fixedStepMs', value: text(plant.graph.timestep.fixedStepMs), source: 'graph', class: 'unsourced', read: '-' })
  return { plant, rows }
}

const columns = ['owner', 'id', 'key', 'value', 'source', 'class', 'read'] as const
/** The record as tab-separated text, one header line and one line per number. */
export const readRecordText = (record: ReadRecord): string =>
  `${[columns.join('\t'), ...record.rows.map(row => columns.map(column => row[column]).join('\t'))].join('\n')}\n`
