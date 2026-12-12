import { kindDefaultsFile, kindDefaultsOf, libraryName } from './runtime/kind-defaults.ts'
import { CLASSES } from '@shared/components'
import { statedOrderFindings, statedValueAt, statedValuesFor, type OrderFinding } from './stated-values.ts'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { z } from 'zod'
import type { ProcessPlantDefinition } from './config.ts'
import type { CompiledPlantGraph, ComponentDefinition, ComponentKind } from './graph/index.ts'
import { compilePlantGraph } from './graph/compiler.ts'
import { processPlantComponentRegistry } from './graph/component-registry.ts'
import { compileProcessPlant, type CompiledProcessPlant } from './plant-compiler.ts'
import { resolveProcessPlantAutomation, resolveProcessPlantModel, resolveProcessPlantOperatingPoint } from './plant-definitions.ts'
import { runsOnNativeEngine } from './engine/port.ts'
import { idSites, packSourceScan, type Site } from './read-record-scan.ts'
import { observeCodeDefaults } from './runtime/component-helpers.ts'
import { createProcessPlantRuntime } from './runtime/runtime.ts'

/**
 * The read record of one compiled Plant (component library programme, step 7): the numbers of its model, its I&C and
 * its code defaults, each with its value, where it comes from, how it is known, and whether the solver read it in a
 * dry run. It describes and infers nothing, and nothing reads it back: the code stays the authority
 * (apps/world/AGENTS.md). The wiki page world/packs/process-plant/components.md says what it covers and what not.
 *
 * Sources: "graph", stated by the Plant Model's graph (an LD-01 unit's: its artifact's); "operating point", set by the
 * selected operating point, "(equal to the graph)" where the graph states the same; "scenario override", a parameter
 * or a value the Scenario overrides; "schema default", filled in by the kind's parameter schema; "code default", what a
 * parameter helper returns where the key is absent, found in the Pack's source (read-record-scan.ts), so it is listed
 * whether or not a run takes its branch; "decided in code", a key the dry run saw code ask for and find absent, its
 * value not visible; "code", a variable limit written in its kind's definition; "from parameters", a variable limit
 * the kind makes from the component's parameters; "library default", a kind's default the solver reads from the
 * plant library (library/<kind>/defaults.toml, step 8) where a component lacks the key, named with that file and the
 * calls that read it, its class as the library states it; "entry defined in", an automation entry's numbers, by the reference
 * I&C file that defines the entry (not always where the number is written); "stated in", a value the model states
 * once with its class and evidence (stated-values.ts), in force as stated. Classes: "decided" for a stated value,
 * "computed" for the operating point's values, "unsourced" for every other number, since no file names a source for it.
 *
 * The dry run compiles the Plant's graph again through the code registry with every component's parsed parameters
 * and every connection's physical spec watched, derives its automation, creates its TS runtime, takes one step and
 * asks for its transient diagnostics once; the helpers tell it which defaults they return. It is checked against the
 * Plant's own compile and a plain step: the instrument changes no value. A Plant its native unit solves (engine/port.ts)
 * is compiled only: no TS solver reads its numbers, so each is listed with "-" for read, and no code default or
 * decision of the TS solver is listed for it.
 */

export type ReadMark = 'read' | 'not read' | '-'
export interface ReadRecordRow {
  /** component, kind, connection, plant, variable, or the automation section (rules, safetyFunctions, ...) */
  readonly owner: string
  /** A component's, connection's or entry's id; a kind's library name; an id pattern with * where a template varies. */
  readonly id: string
  /** A dotted path: a parameter key, physical.* for a connection's spec, variables.<path>.* for a variable. */
  readonly key: string
  readonly value: string
  readonly source: string
  /** Where in the code, under the Pack; either: the sites are alternatives, one of them states it. */
  readonly sites: ReadonlyArray<Site>
  readonly either?: boolean
  readonly note?: string
  readonly class: 'unsourced' | 'computed' | 'decided'
  readonly read: ReadMark
  /** The kind, connection kind or id pattern the row's owner is one of, for grouping. */
  readonly family?: { readonly owner: string; readonly id: string }
}

export interface ReadRecord {
  readonly plant: CompiledProcessPlant
  readonly rows: ReadonlyArray<ReadRecordRow>
  /** Each kind, connection kind and id pattern ("owner<tab>id") with the ids of its members in this Plant. */
  readonly families: ReadonlyMap<string, ReadonlyArray<string>>
}


const packDir = import.meta.dir
const helpers = 'runtime/component-helpers.ts'

type Seen = { readonly path: string; readonly present: boolean; readonly site?: Site }
type Box = { id: string; readonly seen: Seen[] }
let watching = false

/** The frame that touched a watched value: always on the stack, since it is running. */
const topFrame = (): Site | undefined => {
  for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
    const match = /\(?(\/[^()]+?):(\d+):\d+\)?\s*$/u.exec(line)
    if (match === null || match[1] === import.meta.path) continue
    return { file: match[1]!.includes('/node_modules/') ? match[1]! : relative(packDir, match[1]!), line: Number(match[2]) }
  }
  return undefined
}

/** A watched object: every own key read or asked for (`in`) and every absent key asked for is noted in its box, with
 *  a path; nested tables and lists are watched in turn. A key its prototype answers (a list's map) is not a value of
 *  the Plant. The schema check reads every key and is not noted; the helpers report their own defaults. */
const watch = <T extends object>(value: T, box: Box, path: string, cache = new WeakMap<object, object>()): T => {
  const known = cache.get(value)
  if (known !== undefined) return known as T
  const note = (target: object, key: string | symbol): void => {
    if (!watching || typeof key !== 'string') return
    const own = Object.hasOwn(target, key)
    if (!own && key in target) return
    const site = topFrame()
    if (site === undefined || site.file.includes('/node_modules/') || (!own && site.file === helpers)) return
    const at = path === '' ? key : `${path}.${key}`
    box.seen.push(own ? { path: at, present: true } : { path: at, present: false, site })
  }
  const proxy = new Proxy(value, {
    get(target, key, receiver) {
      const found: unknown = Reflect.get(target, key, receiver)
      note(target, key)
      return found !== null && typeof found === 'object' && typeof key === 'string' ? watch(found, box, path === '' ? key : `${path}.${key}`, cache) : found
    },
    has(target, key) {
      note(target, key)
      return Reflect.has(target, key)
    },
  })
  cache.set(value, proxy)
  return proxy
}

/** Every number in a value, by dotted path; with flags, every true or false too (a component's flags are settings). */
const numbers = (value: unknown, path: string, flags = false, out: Array<readonly [string, number | boolean]> = []): Array<readonly [string, number | boolean]> => {
  if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) numbers(inner, path === '' ? key : `${path}.${key}`, flags, out)
  else if (typeof value === 'number' || (flags && typeof value === 'boolean')) out.push([path, value])
  return out
}
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value)
const leafOf = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((node, key) => node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined, value)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** A registry whose kinds hand their parsed parameters out watched, each in a box of its own. */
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

/** One step of the TS solver and one transient diagnostics; the values after it, read unwatched. */
const step = (plant: CompiledProcessPlant): unknown => {
  const runtime = createProcessPlantRuntime({ system: plant })
  runtime.tick(plant.graph.timestep.fixedStepMs)
  runtime.pwrTransientDiagnostics()
  const was = watching
  watching = false
  const values = { values: runtime.checkpoint().values, diagnostics: runtime.pwrTransientDiagnostics() }
  watching = was
  return values
}

/** The dry run: what each component and connection was asked for, and which kind returned which code default. */
const dryRun = (definition: ProcessPlantDefinition, plant: CompiledProcessPlant) => {
  const native = runsOnNativeEngine(plant.modelRef)
  const parsed = new Map<unknown, Box>(), boxes: Box[] = []
  const defaults: Array<{ readonly kind: string; readonly key: string; readonly value: unknown }> = []
  let graph: CompiledPlantGraph
  let watched: unknown = null
  watching = true
  observeCodeDefaults((component, key, value) => { defaults.push({ kind: String(component.kind), key, value }) })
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
    if (!native) watched = step({ ...plant, graph })
  } finally {
    watching = false
    observeCodeDefaults(null)
  }
  // The instrument changes nothing: the watched compile is the real one, and the watched step gives the plain step's values.
  if (!same(graph.components, plant.graph.components) || !same(graph.variables, plant.graph.variables)) throw new Error(`the read record's compile of ${plant.id} differs from the Plant's own compile`)
  if (!same(watched, native ? null : step(plant))) throw new Error(`the read record's step of ${plant.id} differs from a plain step`)
  return { boxes, defaults }
}

/**
 * The read record of a Plant definition. It compiles the definition as a Run would (an LD-01 Plant from its artifact,
 * refused without one), so it takes the values a Run takes and no others.
 */
export const processPlantReadRecord = (definition: ProcessPlantDefinition): ReadRecord => {
  const plant = compileProcessPlant(definition)
  const model = resolveProcessPlantModel(definition.model)
  type Overlay = Readonly<Record<string, Readonly<Record<string, unknown>>>>
  const overlay = resolveProcessPlantOperatingPoint(definition.operatingPoint, definition.model.ref, model).parameterOverrides as Overlay
  const authored = (definition.operatingPoint.parameterOverrides ?? {}) as Overlay
  const { boxes, defaults } = dryRun(definition, plant)
  const scan = packSourceScan()
  const solved = !runsOnNativeEngine(plant.modelRef)
  const seen = new Map<string, Seen[]>()
  for (const box of boxes) seen.set(box.id, [...(seen.get(box.id) ?? []), ...box.seen])
  const wasRead = (id: string, path: string): ReadMark => !solved ? '-' : seen.get(id)?.some(entry => entry.present && entry.path === path) === true ? 'read' : 'not read'
  const families = new Map<string, string[]>()
  const member = (owner: string, family: string, id: string): { owner: string; id: string } => {
    const key = `${owner}\t${family}`
    families.set(key, [...new Set([...(families.get(key) ?? []), id])])
    return { owner, id: family }
  }
  const rows: ReadRecordRow[] = [{ owner: 'plant', id: String(plant.graph.specId), key: 'timestep.fixedStepMs', value: text(plant.graph.timestep.fixedStepMs), source: 'graph', sites: [], class: 'unsourced', read: '-' }]
  const modelParameters = new Map(model.components.map(component => [String(component.id), component.parameters]))
  const statedVariables = new Map(plant.sourceGraph.components.map(component => [String(component.id), new Map((component.variables ?? []).map(variable => [String(variable.path), variable]))]))
  const kindVariables = new Map([...processPlantComponentRegistry].map(([kind, entry]) => [String(kind), new Map(entry.variables.map(variable => [String(variable.path), variable]))]))
  const presentKinds = new Set<string>()

  for (const component of plant.graph.components) {
    const id = String(component.id), kind = String(component.kind)
    presentKinds.add(kind)
    const family = member('kind', kind, id)
    for (const [key, value] of numbers(component.parameters, '', true)) {
      const top = key.split('.')[0]!, graphValue = leafOf(modelParameters.get(id), key)
      const source = authored[id] !== undefined && top in authored[id]! ? 'scenario override'
        : overlay[id] !== undefined && top in overlay[id]! ? (same(graphValue, value) ? 'operating point (equal to the graph)' : 'operating point')
          : graphValue !== undefined ? 'graph' : 'schema default'
      const sites = source === 'schema default' ? scan.schemaDefaults.get(key.split('.').at(-1)!) ?? [] : []
      rows.push({
        owner: 'component', id, key, value: text(value), source, sites, ...(sites.length > 1 ? { either: true } : {}), family,
        class: source.startsWith('operating point') ? 'computed' : 'unsourced', read: wasRead(id, key),
      })
    }
    if (solved) for (const entry of seen.get(id) ?? []) if (!entry.present) {
      rows.push({ owner: 'component', id, key: entry.path, value: '?', source: 'decided in code', sites: [entry.site!], family, class: 'unsourced', read: 'read' })
    }
    for (const variable of plant.graph.variables) {
      if (variable.owner.type !== 'component' || plant.graph.components[variable.owner.componentIndex] !== component) continue
      const local = String(variable.path).slice(id.length + 1)
      for (const [key, value] of numbers((variable.descriptor as { readonly limits?: unknown }).limits, 'limits')) {
        const stated = leafOf(statedVariables.get(id)?.get(local), key) !== undefined
        // Written in the kind's definition where it declares this limit with this value; else made from the parameters.
        const declared = same(leafOf(kindVariables.get(kind)?.get(local), key), value)
        rows.push({
          owner: 'component', id, key: `variables.${local}.${key}`, value: text(value), family, class: 'unsourced', read: '-',
          ...(stated ? { source: 'graph', sites: [] } : declared ? { source: 'code', sites: [{ file: scan.kindFiles.get(kind)!, line: 0 }] }
            : { source: 'from parameters', sites: [], note: 'the kind makes this limit from its parameters; their rows give the source' }),
        })
      }
    }
  }

  // Code defaults: every helper call the scan finds for a kind of this Plant.
  if (solved) {
    type Group = { readonly kinds: ReadonlyArray<string>; readonly key: string; readonly written: string; readonly value?: unknown; readonly sites: Site[]; readonly library?: true }
    const groups = new Map<string, Group>()
    for (const site of scan.helpers) {
      if (site.library === true) {
        // A library default: one row for each present kind the call may serve whose library states the key, valued
        // as the library states it, with the library file first and then the calls that read it.
        for (const kind of (site.kinds.length > 0 ? site.kinds : site.candidates).filter(kind => presentKinds.has(kind) && kindDefaultsOf(kind).has(site.key))) {
          const name = `${kind}\t${site.key}\tlibrary`
          const found = groups.get(name)
          if (found !== undefined) found.sites.push(site)
          else groups.set(name, { kinds: [kind], key: site.key, written: 'library', value: kindDefaultsOf(kind).get(site.key)!.value, sites: [kindDefaultSite(kind, site.key), site], library: true })
        }
        continue
      }
      // A default chosen by kind is, for each present kind, the literal it chooses for that kind.
      const byKind = site.byKind
      const targets = byKind !== undefined ? Object.keys(byKind).filter(kind => presentKinds.has(kind)).map(kind => [kind])
        : site.kinds.length > 0 ? site.kinds.filter(kind => presentKinds.has(kind)).map(kind => [kind])
          : site.candidates.some(kind => presentKinds.has(kind)) ? [site.candidates] : []
      for (const kinds of targets) {
        const value = byKind !== undefined ? byKind[kinds[0]!] : site.value
        // One row for each value written as a literal (.95 and 0.95 are one), one for each expression computed in code.
        const name = `${kinds.join(' ')}\t${site.key}\t${value === undefined ? site.written : `= ${text(value)}`}`
        const found = groups.get(name)
        if (found !== undefined) found.sites.push(site)
        else groups.set(name, { kinds, key: site.key, written: site.written, ...(value === undefined ? {} : { value }), sites: [site] })
      }
    }
    // The scan is complete for this Plant: every default a helper returned in the dry run is one it found, for that kind
    // and key, written as that value or computed in code.
    for (const entry of defaults) if (![...groups.values()].some(group => group.kinds.includes(entry.kind) && group.key === entry.key && (group.value === undefined || same(group.value, entry.value)))) {
      throw new Error(`the read record's source scan found no helper call that returns ${text(entry.value)} for ${entry.key} of kind ${entry.kind}, yet the dry run returned it`)
    }
    for (const group of groups.values()) {
      const returned = defaults.filter(entry => group.kinds.includes(entry.kind) && entry.key === group.key)
      const literals = [...groups.values()].filter(other => other.key === group.key && other.value !== undefined && other.kinds.some(kind => group.kinds.includes(kind))).map(other => other.value)
      // A default written as a literal is read where the helper returned that value; one computed in code, where it returned a value no literal default has.
      const read = group.value !== undefined ? returned.some(entry => same(entry.value, group.value)) : returned.some(entry => !literals.some(value => same(value, entry.value)))
      if (group.library === true) {
        const stated = kindDefaultsOf(group.kinds[0]!).get(group.key)!
        rows.push({ owner: 'kind', id: libraryName(group.kinds[0]!), key: group.key, value: text(group.value), source: 'library default', sites: group.sites, class: stated.class as ReadRecordRow['class'], read: read ? 'read' : 'not read' })
        continue
      }
      rows.push({
        owner: 'kind', id: group.kinds.map(libraryName).join(' or '), key: group.key,
        value: group.value === undefined ? `\`${group.written}\`` : text(group.value), source: 'code default', sites: group.sites,
        ...(group.kinds.length > 1 ? { note: 'kind not attributed, no kind test encloses the call; the kinds that have the key or that its file names' } : {}), class: 'unsourced', read: read ? 'read' : 'not read',
      })
    }
  }

  const connections = new Map(plant.sourceGraph.connections.map(connection => [String(connection.id), connection]))
  for (const connection of plant.sourceGraph.connections) {
    const id = String(connection.id), family = member('connection kind', String(connection.connectionKind), id)
    for (const [key, value] of numbers(connection.physical ?? {}, 'physical')) rows.push({ owner: 'connection', id, key, value: text(value), source: 'graph', sites: [], family, class: 'unsourced', read: wasRead(id, key) })
    if (solved) for (const entry of seen.get(id) ?? []) if (!entry.present) rows.push({ owner: 'connection', id, key: entry.path, value: '?', source: 'decided in code', sites: [entry.site!], family, class: 'unsourced', read: 'read' })
  }
  for (const variable of plant.graph.variables) {
    if (variable.owner.type !== 'link') continue
    const id = String(plant.graph.links[variable.owner.linkIndex]!.id), local = String(variable.path).slice(id.length + 1)
    const connection = connections.get(id), stated = connection?.variables.find(entry => String(entry.path) === local)
    const family = member('connection kind', String(connection?.connectionKind), id)
    for (const [key, value] of numbers({ limits: (variable.descriptor as { readonly limits?: unknown }).limits, initialValue: variable.initialValue }, '')) {
      rows.push({
        owner: 'connection', id, key: `variables.${local}.${key}`, value: text(value), family, class: 'unsourced', read: '-',
        ...(leafOf(stated, key) !== undefined ? { source: 'graph', sites: [] } : { source: 'code', sites: [], note: 'file not attributed' }),
      })
    }
  }
  for (const [path, value] of Object.entries(definition.operatingPoint.valueOverrides ?? {})) {
    for (const [key, number] of numbers({ value }, '', true)) rows.push({ owner: 'variable', id: path, key, value: text(number), source: 'scenario override', sites: [], class: 'unsourced', read: '-' })
  }

  // The automation's numbers: each entry with an id, by the reference I&C file that defines that entry (specs/
  // reference-ic-*.ts). The number itself may be written elsewhere, in a helper or a constant that file uses; the record
  // names the entry's file, not the number's. A natively solved Plant's automation comes with its unit, so no id of it
  // is looked for in the Pack's code.
  for (const [section, entries] of Object.entries(plant.automation)) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries as ReadonlyArray<{ readonly id?: unknown }>) {
      if (typeof entry.id !== 'string') continue
      const at = solved ? idSites(entry.id, Object.keys(entry)) : [], templates = new Set(at.map(site => site.family))
      const family = at.length > 0 && at.every(site => site.template) && templates.size === 1 ? member(section, [...templates][0]!, entry.id) : undefined
      for (const [key, value] of numbers(entry, '')) {
        rows.push({
          owner: section, id: entry.id, key, value: text(value), class: 'unsourced', read: '-', ...(family === undefined ? {} : { family }),
          ...(at.length > 0 ? { source: 'entry defined in', sites: at, ...(new Set(at.map(site => site.file)).size > 1 ? { either: true } : {}) }
            : { source: `automation ${definition.automation.ref}`, sites: [], note: solved ? 'no file of this Pack gives its id' : 'given with its native unit' }),
        })
      }
    }
  }
  // Stated values (step 8): a row the model states, with the value in force as stated, takes the statement's class and
  // file. A value an operating point or the Scenario overrides keeps its own source and class. Each order the model
  // states between two of them is a row of its own, owner "order", its value the verdict on the values in force.
  const stated = statedValuesFor(definition.model.ref)
  const statedRows = rows.map(row => {
    const found = statedValueAt(stated?.stated, row.owner, row.id, row.key)
    if (stated === undefined || found === undefined || row.value !== text(found.entry.value) || !(row.source === 'graph' || row.source === 'entry defined in')) return row
    const { either: _either, note: _note, ...rest } = row
    return { ...rest, source: 'stated in', sites: [statedSite(stated.file, `'${found.name}': {`)], class: found.entry.class }
  })
  // A verdict's class is the weakest class of the values it rests on, as their rows give it (a value an override set
  // keeps its own); "decided" (a choice, not a claim) only where all of them are decided. One it cannot place, and every
  // "cannot say" (a value missing, or not a number): unsourced.
  const ranked = CLASSES.filter(name => name !== 'decided')
  const classOf = (rests: OrderFinding['rests']): ReadRecordRow['class'] => {
    const classes = rests.map(value => statedRows.find(row => row.owner === value.owner && row.id === value.id && row.key === value.key)?.class ?? 'unsourced')
    const claims = classes.filter(name => name !== 'decided')
    return classes.length === 0 ? 'unsourced' : claims.length === 0 ? 'decided' : claims.reduce((a, b) => ranked.indexOf(b) > ranked.indexOf(a) ? b : a)
  }
  const orderRows = stated === undefined ? [] : statedOrderFindings(plant, stated.stated).map((finding): ReadRecordRow => ({
    owner: 'order', id: `${finding.below} < ${finding.above}`, key: 'verdict', value: finding.verdict, source: 'stated in',
    sites: [statedSite(stated.file, `'${finding.below}', '${finding.above}'`)], note: finding.why, class: finding.verdict === 'cannot say' ? 'unsourced' : classOf(finding.rests), read: '-',
  }))
  return { plant, rows: [...statedRows, ...orderRows], families }
}

/** Where a kind's library default is stated: its line in the kind's defaults file, under the Pack. */
const kindDefaultSite = (kind: string, key: string): Site => {
  const file = `library/${libraryName(kind)}/${kindDefaultsFile}`
  const line = readFileSync(join(packDir, file), 'utf8').split('\n').findIndex(text => text.startsWith(`${key} = `)) + 1
  if (line === 0) throw new Error(`${file} does not state ${key} on a line of its own`)
  return { file, line }
}

/** Where a stated value or order is written: the first line of the stating file that holds its words. */
const statedSite = (file: string, words: string): Site => {
  const line = readFileSync(join(packDir, file), 'utf8').split('\n').findIndex(text => text.includes(words)) + 1
  if (line === 0) throw new Error(`${words} is not written in ${file}`)
  return { file, line }
}

const sourceText = (row: ReadRecordRow, lines: boolean): string => {
  const where = [...new Set(row.sites.map(site => lines && site.line > 0 ? `${site.file}:${site.line}` : site.file))]
  return `${row.source}${where.length === 0 ? '' : `${row.source.endsWith(' in') ? ' ' : ', '}${where.join(row.either === true ? ' or ' : ' and ')}`}${row.note === undefined ? '' : `; ${row.note}`}`
}
const columns = ['owner', 'id', 'key', 'value', 'source', 'class', 'read'] as const
type Cells = Record<(typeof columns)[number], string>
const table = (rows: ReadonlyArray<Cells>): string => `${[columns.join('\t'), ...rows.map(row => columns.map(column => row[column]).join('\t'))].join('\n')}\n`
const cellsOf = (row: ReadRecordRow, lines: boolean): Cells => ({ owner: row.owner, id: row.id, key: row.key, value: row.value, source: sourceText(row, lines), class: row.class, read: row.read })

/** Every row as found, each site with its line: the record printed on demand (scripts/process-plant/plant-library.ts). */
export const readRecordFullText = (record: ReadRecord): string =>
  table([...new Map(record.rows.map(row => cellsOf(row, true)).map(cells => [columns.map(column => cells[column]).join('\t'), cells])).values()])

/**
 * The committed record: sites by file, never by line, and one row for a kind, connection kind or id pattern wherever
 * every member of it in this Plant has that key with the same value, source and read; a row for each member only
 * where they differ.
 */
export const readRecordText = (record: ReadRecord): string => {
  const plain = record.rows.map(row => ({ row, cells: cellsOf(row, false) }))
  const bucketOf = (entry: (typeof plain)[number]): string => `${entry.row.family!.owner}\t${entry.row.family!.id}\t${entry.cells.key}\t${entry.cells.source}`
  const buckets = new Map<string, Array<(typeof plain)[number]>>()
  for (const entry of plain) if (entry.row.family !== undefined) buckets.set(bucketOf(entry), [...(buckets.get(bucketOf(entry)) ?? []), entry])
  const grouped = new Set<object>(), emitted = new Set<string>(), out: Cells[] = []
  for (const entry of plain) {
    if (grouped.has(entry)) continue
    const family = entry.row.family
    if (family !== undefined) {
      const bucket = buckets.get(bucketOf(entry))!, members = record.families.get(`${family.owner}\t${family.id}`) ?? []
      const ids = new Set(bucket.map(other => other.row.id))
      const alike = bucket.every(other => other.cells.value === entry.cells.value && other.cells.class === entry.cells.class && other.cells.read === entry.cells.read)
      if (members.length > 1 && alike && members.every(id => ids.has(id))) {
        for (const other of bucket) grouped.add(other)
        out.push({ ...entry.cells, owner: family.owner, id: family.owner === 'kind' ? libraryName(family.id) : family.id })
        continue
      }
    }
    const line = columns.map(column => entry.cells[column]).join('\t')
    if (!emitted.has(line)) out.push(entry.cells)
    emitted.add(line)
  }
  return table(out)
}
