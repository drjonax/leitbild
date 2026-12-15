import { afterAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assembly, check, digest, read, show } from '@shared/components'
import { processPlantComponentDefinitions } from '../src/packs/process-plant/graph/component-registry.ts'
import { ld01UnitArtifactEnv } from '../src/packs/process-plant/engine/artifact.ts'
import { builtinPlantDefinitions, handWrittenLibraryFile, plantFiles, plantFolder, plantLibraryFiles } from '../src/packs/process-plant/library.ts'
import { kindDefaultsFile, libraryName, processPlantLibraryRoot } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { processPlantReadRecord, readRecordFullText, readRecordText } from '../src/packs/process-plant/read-record.ts'
import { helperCalls, packSourceScan, renamedHelperUses, unseenDefaults } from '../src/packs/process-plant/read-record-scan.ts'
import { kindDefault, kindDefaultsOf } from '../src/packs/process-plant/runtime/kind-defaults.ts'
import { compileResolvedProcessPlant } from '../src/packs/process-plant/plant-compiler.ts'
import { createPwrReferencePlantDefinition } from '../src/packs/process-plant/plant-definitions.ts'
import { componentBehaviorDefinitions, componentInitialReconciliationDefinitions } from '../src/packs/process-plant/runtime/behaviors/index.ts'
import { componentInitialValueDefinitions } from '../src/packs/process-plant/runtime/component-initial-values.ts'
import { builtinScenarioDefinitions } from '../src/scenarios/definitions.ts'
import { compileOperatingGraph } from '../scripts/reference-design-operating-graph'
import { elec, ic, packet } from '../scripts/reference-design-operating-graph.fixture'

// The process-plant Pack's generated plant components and read records (src/packs/process-plant/library.ts): the
// committed files are a fresh generation, the shared package checks them clean, every number has a source and a
// class, an LD-01 Plant is described from its artifact and takes nothing from outside it, and a second root of hand
// parts adds to a generated kind.

const pack = join(import.meta.dir, '../src/packs/process-plant')
const cleanups: Array<() => Promise<void>> = []
const savedArtifact = process.env[ld01UnitArtifactEnv]
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  if (savedArtifact === undefined) delete process.env[ld01UnitArtifactEnv]
  else process.env[ld01UnitArtifactEnv] = savedArtifact
})
const temporary = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => { await rm(directory, { recursive: true, force: true }) })
  return directory
}
const rowsOf = (text: string): ReadonlyArray<Record<string, string>> => {
  const [head, ...lines] = text.trimEnd().split('\n')
  const columns = head!.split('\t')
  return lines.map(line => Object.fromEntries(line.split('\t').map((cell, index) => [columns[index]!, cell])))
}
const reference = (loopCount: number, operatingPoint: Record<string, unknown> = {}) => {
  const definition = createPwrReferencePlantDefinition({ id: 'plant:library-test', loopCount })
  return { ...definition, operatingPoint: { ...definition.operatingPoint, ...operatingPoint } }
}

describe('the plant library', () => {
  test('the committed files are a fresh generation', () => {
    const files = plantLibraryFiles(builtinScenarioDefinitions)
    const committed = [...new Bun.Glob('{library,read-records}/**/*').scanSync({ cwd: pack, onlyFiles: true })].filter(path => !handWrittenLibraryFile(path)).sort()
    expect(committed).toEqual([...files.keys()])
    for (const [path, text] of files) expect(readFileSync(join(pack, path), 'utf8') === text ? path : `${path} differs; run bun scripts/process-plant/plant-library.ts`).toBe(path)
  }, 120_000)

  test('it holds one component per registry kind and checks clean in the shared package', () => {
    const library = read([processPlantLibraryRoot])
    for (const definition of processPlantComponentDefinitions) expect(library.comps.has(libraryName(String(definition.kind)))).toBe(true)
    expect([...library.findings, ...[...library.comps.keys()].flatMap(id => check(library, id))]).toEqual([])
  })

  test('each composite holds every compiled component as a part of its kind, and every connection', () => {
    const library = read([processPlantLibraryRoot])
    for (const definition of builtinPlantDefinitions(builtinScenarioDefinitions)) {
      const record = processPlantReadRecord(definition)
      const composite = assembly(library, plantFolder(record, definition))
      // TOML writes a part with ports of its own as a section after the others: the same parts, in another order.
      const byId = (list: Array<Array<string | undefined>>) => list.sort(([x], [y]) => x!.localeCompare(y!))
      expect(byId(Object.entries(composite.parts).map(([id, part]) => [id, part.is]))).toEqual(byId(record.plant.graph.components.map(component => [String(component.id), libraryName(String(component.kind))])))
      const joins = (list: string[][]) => list.sort(([x], [y]) => x!.localeCompare(y!))
      expect(joins(Object.entries(composite.connections).map(([id, joined]) => [id, `${joined.a.part}.${joined.a.port}`, `${joined.b.part}.${joined.b.port}`])))
        .toEqual(joins(record.plant.sourceGraph.connections.map(connection => [String(connection.id), String(connection.from), String(connection.to)])))
    }
  }, 120_000)

  test('every row of a fresh record has a known source and a class, and the committed record names no line', () => {
    const record = processPlantReadRecord(reference(4))
    const sources = /^(graph|operating point|operating point \(equal to the graph\)|scenario override|schema default|code default|decided in code|code|from parameters|entry defined in|stated in|library default)$/u
    for (const row of record.rows) {
      expect(row.source).toMatch(sources)
      expect(['unsourced', 'computed', 'decided']).toContain(row.class)
      expect(['read', 'not read', '-']).toContain(row.read)
      expect(row.value).not.toBe('')
      expect(row.class === 'computed').toBe(row.source.startsWith('operating point'))
      expect(row.class === 'decided').toBe(row.source === 'stated in')
      if (['code default', 'decided in code', 'schema default', 'library default'].includes(row.source)) expect(row.sites.length).toBeGreaterThan(0)
      if (row.source === 'library default') expect(row.sites[0]!.file).toBe(`library/${row.id}/${kindDefaultsFile}`)
    }
    for (const source of ['graph', 'operating point', 'code default', 'library default', 'decided in code', 'code', 'from parameters', 'entry defined in', 'stated in']) expect(record.rows.some(row => row.source === source)).toBe(true)
    expect(readRecordFullText(record)).toMatch(/\.ts:\d+/u)
    expect(readRecordText(record)).not.toMatch(/\.ts:\d+/u)
    expect(rowsOf(readRecordText(record)).length).toBeLessThan(record.rows.length)
  }, 120_000)

  test('code defaults come from the source scan, read or not at full power', () => {
    const record = processPlantReadRecord(reference(4))
    const defaults = record.rows.filter(row => row.source === 'code default' || row.source === 'library default')
    for (const row of defaults) expect(row.sites.filter(site => !site.file.startsWith('library/')).every(site => packSourceScan().helpers.some(found => found.file === site.file && found.line === site.line && found.key === row.key && (found.library === true) === (row.source === 'library default')))).toBe(true)
    expect(defaults.some(row => row.read === 'read')).toBe(true)
    // A default in a branch one step at full power does not take is listed, and marked so.
    expect(defaults.find(row => row.key === 'primaryReleaseRadiationLeakingMSvPerH' && row.value === '4')?.read).toBe('not read')
    // A file that serves several kinds gives each call the kind its nearest kind test names.
    const of = (id: string, key: string) => defaults.filter(row => row.id === id && row.key === key).map(row => row.value).sort()
    expect(of('inverter', 'efficiencyFraction')).toEqual(['0.95'])
    expect(of('electrical-transformer', 'efficiencyFraction')).toEqual(['0.99'])
    expect(of('containment-volume', 'initialTemperatureC')).toEqual(['30'])
    expect(of('accumulator', 'initialTemperatureC')).toEqual(['35'])
  }, 120_000)

  test('each code default the scan attributes is the one a run returns for that kind at that call', () => {
    // The helper calls of runs of two to six loops, each with its line (tests/process-plant-helper-defaults.ts): kept
    // here, in a run of its own with every frame kept, and not in the record, which needs no line from a run.
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, 'process-plant-helper-defaults.ts')], { env: { ...process.env, BUN_JSC_useTailCalls: '0' } })
    expect(run.exitCode).toBe(0)
    const returned = (JSON.parse(run.stdout.toString()) as Array<{ file: string; line: number; kind: string; key: string; value: unknown }>)
      .map(entry => ({ ...entry, value: entry.value !== null && typeof entry.value === 'object' ? Number((entry.value as { number: string }).number) : entry.value }))
    expect(new Set(returned.map(entry => `${entry.file}:${entry.line}`)).size).toBeGreaterThan(40)
    const scan = packSourceScan()
    for (const entry of returned) {
      const at = `${entry.file}:${entry.line} ${entry.key} for ${entry.kind}`
      const sites = scan.helpers.filter(site => site.file === entry.file && site.line === entry.line && site.key === entry.key)
      expect(sites.length > 0 ? at : `${at}: no site`).toBe(at)
      const site = sites.find(found => found.library === true ? Object.is(kindDefault(entry.kind, entry.key).value, entry.value) : found.value === undefined || Object.is(found.value, entry.value))
      expect(site !== undefined ? at : `${at}: returned ${String(entry.value)}, written ${sites.map(found => found.written).join(', ')}`).toBe(at)
      if (site!.kinds.length > 0) expect(site!.kinds.includes(entry.kind) ? at : `${at}: the scan names ${site!.kinds.join(', ')}`).toBe(at)
      else expect(site!.candidates).toContain(entry.kind)
    }
  }, 120_000)

  test('the scan refuses a helper used under another name, passed on, or looked up', () => {
    expect(renamedHelperUses("import { optionalParameterNumber, parameterNumber } from '../component-helpers.ts'\nconst x = optionalParameterNumber(component, 'a', 1)\n// optionalParameterNumber\n")).toEqual([])
    expect(renamedHelperUses("import { optionalParameterNumber as opn } from '../component-helpers.ts'\nopn(component, 'hydraulicEfficiencyFraction', 0.5)\n")).toEqual([1])
    expect(renamedHelperUses("import {\n  optionalParameterBoolean,\n  optionalParameterNumber as opn,\n} from './component-helpers.ts'\n")).toEqual([3])
    expect(renamedHelperUses("const f = optionalParameterNumber\nlist.map(optionalParameterString)\n")).toEqual([1, 2])
    expect(renamedHelperUses("const v = helpers['optionalParameterNumber'](component, 'a', 1)\n")).toEqual([1])
    expect(renamedHelperUses("import * as helpers from './component-helpers.ts'\n")).toEqual([1])
    expect(renamedHelperUses("export { optionalParameterNumber } from './component-helpers.ts'\nexport * from './component-helpers.ts'\n")).toEqual([1, 2])
    expect(renamedHelperUses("export { clamp, parameterNumber } from './component-helpers.ts'\n")).toEqual([])
    expect(renamedHelperUses("import * as h from './component-helpers.js'\nconst m = await import('../component-helpers.ts')\n")).toEqual([1, 2])
    expect(renamedHelperUses("const h = require('./component-helpers')\nconst m = await import(name)\nconst ui = () => import('./ui/x.ts')\n")).toEqual([1, 2])
    // typeof in a type is no use of the helper.
    expect(renamedHelperUses("type Reader = typeof optionalParameterNumber\n")).toEqual([])
  })

  test('a default that is a parameter of the function around the call trips the wrapper tripwire', () => {
    const passes = (text: string) => helperCalls(text, new Set()).calls.map(call => call.passesOn)
    expect(passes("const efficiency = (c, fallback) => optionalParameterNumber(c, 'efficiencyFraction', fallback)")).toEqual([true])
    expect(passes("const efficiency = (c, fallback = 0.9) => optionalParameterNumber(c, 'efficiencyFraction', fallback)")).toEqual([true])
    expect(passes("const efficiency = (c, { fallback }) => optionalParameterNumber(c, 'efficiencyFraction', fallback)")).toEqual([true])
    expect(passes("function efficiency(c, fallback) { const { fallback: other } = c\n return optionalParameterNumber(c, 'k', fallback) }")).toEqual([true])
    expect(passes("// const fallback = 1\nconst f = (c, fallback) => optionalParameterNumber(c, 'k', fallback)")).toEqual([true])
    expect(passes("class W { constructor(c, fallback) { optionalParameterNumber(c, 'k', fallback) } }")).toEqual([true])
    expect(passes("class W { set value(fallback) { optionalParameterNumber(this.c, 'k', fallback) } }")).toEqual([true])
    expect(passes("const f = (c, fallback) => optionalParameterNumber(c, 'k', (fallback as number))")).toEqual([true])
    expect(passes("const f = (c, fallback) => optionalParameterNumber(c, 'k', fallback!)")).toEqual([true])
    // A local binding, a destructured one, a later declarator, an import, undefined and NaN do not trip it.
    expect(passes("const initialPosition = 1\noptionalParameterNumber(c, 'failPositionFraction', initialPosition)")).toEqual([false])
    expect(passes("const f = (c, x) => { const { fallback: other } = x\n return optionalParameterNumber(c, 'k', other) }")).toEqual([false])
    expect(passes("const f = (c, fallback) => { const a = 1, fallback2 = fallback * 2\n return optionalParameterNumber(c, 'k', fallback2) }")).toEqual([false])
    expect(passes("import { fallback } from './x.ts'\nconst f = (c) => optionalParameterNumber(c, 'k', fallback)")).toEqual([false])
    for (const word of ['undefined', 'NaN', 'Infinity']) expect(passes(`const f = (c) => optionalParameterNumber(c, 'k', ${word})`)).toEqual([false])
  })

  test('a default chosen by a kind test or by a flag every caller sets is one literal per kind', () => {
    const chosen = (text: string) => helperCalls(text, new Set(['inverter', 'battery'])).calls.map(call => call.chosen === undefined ? '' : JSON.stringify('tested' in call.chosen ? [call.chosen.tested, call.chosen.whenTrue, call.chosen.whenFalse] : [[...call.chosen.flagged], call.chosen.whenTrue, call.chosen.whenFalse]))
    expect(chosen("const f = (component) => optionalParameterNumber(component, 'k', component.kind === 'battery' ? 2 : 1)")).toEqual(['["battery",2,1]'])
    const definitions = (body: string, first: string, second: string) => `const read = (component, steam) => ${body}\nconst a = { componentKind: 'inverter', update: ({ component }) => read(component, ${first}) }\nconst b = { componentKind: 'battery', update: ({ component }) => read(component, ${second}) }`
    const body = "optionalParameterNumber(component, 'k', steam ? 35 : 950)"
    expect(chosen(definitions(body, 'false', 'true'))).toEqual(['[[["inverter",false],["battery",true]],35,950]'])
    // A flag not written out, a kind given both, a branch not a literal, a test on another subject or an unknown kind: computed.
    expect(chosen(definitions(body, 'false', 'isSteam'))).toEqual([''])
    expect(chosen(definitions(body, 'false', 'true') + "\nconst c = { componentKind: 'battery', update: ({ component }) => read(component, false) }")).toEqual([''])
    expect(chosen(definitions("optionalParameterNumber(component, 'k', steam ? 35 : rated())", 'false', 'true'))).toEqual([''])
    expect(chosen("const f = (component, other) => optionalParameterNumber(component, 'k', other.kind === 'battery' ? 2 : 1)")).toEqual([''])
    expect(chosen("const f = (component) => optionalParameterNumber(component, 'k', component.kind === 'pump' ? 2 : 1)")).toEqual([''])
  })

  test('a definition object gives its kind only to calls in its own handler', () => {
    const kinds = (text: string) => helperCalls(text, new Set(['inverter'])).calls.map(call => call.nearest.join(','))
    const inside = (body: string) => `const behavior = { componentKind: 'inverter', ${body} }`
    const call = "optionalParameterNumber(component, 'efficiencyFraction', .95)"
    expect(kinds(inside(`update: ({ component }) => ${call}`))).toEqual(['inverter'])
    expect(kinds(inside(`initialValueFor: (component, localPath) => ${call}`))).toEqual(['inverter'])
    expect(kinds(inside(`update: (input): void => { const { system, component } = input\n ${call} }`))).toEqual(['inverter'])
    expect(kinds(inside(`update({ component }) { return ${call} }`))).toEqual(['inverter'])
    // A one-line arrow without a semicolon before the call does not hide the handler.
    expect(kinds(inside(`update: ({ component }) => {\n const twice = (x) => x * 2\n const y = ${call}\n return twice(y)\n }`))).toEqual(['inverter'])
    // An emoji in a comment changes neither the kind nor the line.
    const emoji = helperCalls(`// 🔥 hot\n${inside(`update: ({ component }) => ${call}`)}`, new Set(['inverter'])).calls
    expect(emoji.map(found => [found.line, found.nearest.join(',')])).toEqual([[2, 'inverter']])
    // A nested function, typed, with a braced return type, or not, or a binding of component anew: another component, perhaps.
    expect(kinds(inside(`update: ({ system }) => { system.components.map((component: CompiledComponent) => ${call}) }`))).toEqual([''])
    expect(kinds(inside(`update: ({ system }) => { system.each((component): { a: number } => ({ a: ${call} })) }`))).toEqual([''])
    expect(kinds(inside(`update: ({ component, system }) => { for (const [, component] of system.pairs) ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: ({ system }) => { const { component } = system.other\n ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: (input) => { const { component } = input.neighbour\n return ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: ({ component }) => { component = next(component)\n return ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: ({ system }) => { list.forEach((component, i) => ${call}) }`))).toEqual([''])
    expect(kinds(inside(`update: ({ system }) => { list.forEach(function (component) { ${call} }) }`))).toEqual([''])
    expect(kinds(inside(`update: ({ component }) => { try { run() } catch (component) { ${call} } }`))).toEqual([''])
    expect(kinds(inside(`update: wrap(({ component }) => ${call})`))).toEqual([''])
    // When in doubt, not attributed: a function nested in the handler (a class's constructor or setter too), a binding
    // of component other than the handler's own (destructuring and compound assignments, for heads, renamed or rest
    // destructuring, a renamed parameter), a component closed over, or a handler of another object nested in this one.
    expect(kinds(inside(`update: ({ component }) => { class A { constructor() { ${call} } } }`))).toEqual([''])
    expect(kinds(inside(`update: ({ component }) => { class A { set x(v) { ${call} } } }`))).toEqual([''])
    for (const rebinding of ['({ component } = next)', '[component] = list', 'component ??= next', 'for (component of list) run()']) {
      expect(kinds(inside(`update: ({ component }) => { ${rebinding}\n return ${call} }`))).toEqual([''])
    }
    expect(kinds(inside(`update: (input) => { const { neighbour: component } = input\n return ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: (input) => { const { ...component } = input\n return ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: ({ neighbour: component }) => ${call}`))).toEqual([''])
    expect(kinds(inside(`update: () => ${call}`))).toEqual([''])
    expect(helperCalls(inside(`update: ({ component }) => { const other = { kind: 'battery', read: () => ${call} } }`), new Set(['inverter', 'battery'])).calls.map(found => found.nearest.join(','))).toEqual([''])
    // An object with a spread or a computed key, or one that names its kind as kind: rather than componentKind:.
    expect(kinds(`const behavior = { ...base, componentKind: 'inverter', update: ({ component }) => ${call} }`)).toEqual([''])
    expect(kinds(`const behavior = { [phase]: 1, componentKind: 'inverter', update: ({ component }) => ${call} }`)).toEqual([''])
    expect(kinds(`const behavior = { kind: 'inverter', update: ({ component }) => ${call} }`)).toEqual([''])
    // A kind written out in a definition object made inside a function (a factory) gives none.
    expect(kinds(`const pumpBehavior = (phase) => ({ componentKind: 'inverter', phase, update: ({ component }) => ${call} })`)).toEqual([''])
    // A factory's componentKind that is its own parameter, typed as kinds written out, or mapped from a list of them.
    const two = (text: string) => helperCalls(text, new Set(['inverter', 'battery'])).calls.map(call => call.nearest.join(','))
    expect(two(`const f = (componentKind: 'inverter' | 'battery') => ({ componentKind, update: ({ component }) => ${call} })`)).toEqual(['inverter,battery'])
    expect(two(`const f = (k: 'inverter') => { return { componentKind: k, update: ({ component }) => ${call} } }`)).toEqual(['inverter'])
    expect(two(`const list = (['inverter', 'battery'] as const).map(componentKind => ({ componentKind, update: ({ component }) => ${call} }))`)).toEqual(['inverter,battery'])
    // Untyped, typed as a string, typed with an unknown kind, assigned, or not the object the factory returns: none.
    expect(two(`const f = (componentKind) => ({ componentKind, update: ({ component }) => ${call} })`)).toEqual([''])
    expect(two(`const f = (componentKind: string) => ({ componentKind, update: ({ component }) => ${call} })`)).toEqual([''])
    expect(two(`const f = (componentKind: 'inverter' | 'pump') => ({ componentKind, update: ({ component }) => ${call} })`)).toEqual([''])
    expect(two(`const f = (componentKind: 'inverter') => { componentKind = other\n return { componentKind, update: ({ component }) => ${call} } }`)).toEqual([''])
    expect(two(`const f = (componentKind: 'inverter') => [{ componentKind, update: ({ component }) => ${call} }]`)).toEqual([''])
    expect(two(`const list = names.map(componentKind => ({ componentKind, update: ({ component }) => ${call} }))`)).toEqual([''])
    // A class field or a static block in a handler.
    expect(kinds(inside(`update: ({ component }) => { class A { x = ${call} } }`))).toEqual([''])
    expect(kinds(inside(`update: ({ component }) => { class A { static { ${call} } } }`))).toEqual([''])
    // The destructuring counts only as the handler's first statement, its parameter never assigned.
    expect(kinds(inside(`update: (input) => { run()\n const { component } = input\n return ${call} }`))).toEqual([''])
    expect(kinds(inside(`update: (input) => { const { component } = input\n input = other\n return ${call} }`))).toEqual([''])
    // A ternary's subject is stable: an identifier, this, or property reads on one, not assigned in its branch.
    expect(kinds("const e = this.target.kind === 'inverter' ? optionalParameterNumber(this.target, 'efficiencyFraction', .95) : 1")).toEqual(['inverter'])
    expect(kinds("const e = next().kind === 'inverter' ? optionalParameterNumber(next(), 'efficiencyFraction', .95) : 1")).toEqual([''])
    expect(kinds("const e = list[0].kind === 'inverter' ? optionalParameterNumber(list[0], 'efficiencyFraction', .95) : 1")).toEqual([''])
    expect(kinds("const e = target.kind === 'inverter' ? (target = other, optionalParameterNumber(target, 'efficiencyFraction', .95)) : 1")).toEqual([''])
    // A ternary counts only in the call's nearest function, where its whole condition is the kind test.
    expect(kinds("const e = target.kind === 'inverter' ? list.map(x => optionalParameterNumber(target, 'efficiencyFraction', .95)) : 1")).toEqual([''])
    expect(kinds(inside(`update: ({ component }) => component.kind === 'inverter' ? list.map(component => ${call}) : 0`))).toEqual([''])
    expect(kinds("const e = target.kind === 'inverter' ? optionalParameterNumber(target, 'efficiencyFraction', .95) : 1")).toEqual(['inverter'])
    expect(kinds("const e = a || target.kind === 'inverter' ? optionalParameterNumber(target, 'efficiencyFraction', .95) : 1")).toEqual([''])
    // A guard at the top of the function that refuses any other kind, on a name declared once and never assigned.
    const guarded = (body: string) => kinds(`const f = (system, i) => { const target = system.at(i)\n ${body} }`)
    expect(guarded("if (target.kind !== 'inverter') throw new Error('no')\n return optionalParameterNumber(target, 'efficiencyFraction', .95)")).toEqual(['inverter'])
    expect(guarded("if (target.kind !== 'inverter') { throw new Error('no') }\n return optionalParameterNumber(target, 'efficiencyFraction', .95)")).toEqual(['inverter'])
    expect(guarded("return optionalParameterNumber(target, 'efficiencyFraction', .95)\n if (target.kind !== 'inverter') throw new Error('no')")).toEqual([''])
    expect(guarded("if (target.kind !== 'inverter') return 0\n return optionalParameterNumber(target, 'efficiencyFraction', .95)")).toEqual([''])
    expect(guarded("if (target.kind !== 'inverter') console.log('odd')\n return optionalParameterNumber(target, 'efficiencyFraction', .95)")).toEqual([''])
    expect(guarded("if (ok) { if (target.kind !== 'inverter') throw new Error('no') }\n return optionalParameterNumber(target, 'efficiencyFraction', .95)")).toEqual([''])
    expect(kinds("const f = (system, i) => { let target = system.at(i)\n if (target.kind !== 'inverter') throw new Error('no')\n target = system.at(0)\n return optionalParameterNumber(target, 'efficiencyFraction', .95) }")).toEqual([''])
  })

  test('a function gets the kinds of the components its callers give it, where every use of it is known', () => {
    const registered = (text: string) => helperCalls(text, new Set(['inverter', 'battery'])).calls.map(call => call.registered.join(','))
    const read = (subject: string) => `optionalParameterNumber(${subject}, 'efficiencyFraction', .95)`
    // A helper called with a definition handler's component, or a named handler of definitions.
    expect(registered(`const eff = (c, x) => ${read('c')}\nconst d = { componentKind: 'inverter', update: ({ component }) => eff(component, 1) }`)).toEqual(['inverter'])
    expect(registered(`function eff(c) { return ${read('c')} }\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }\nconst b = { componentKind: 'battery', update: ({ component }) => eff(component) }`)).toEqual(['battery,inverter'])
    expect(registered(`const update = (input) => { const { component } = input\n return ${read('component')} }\nconst a = { componentKind: 'inverter', update }`)).toEqual([''])
    expect(registered(`const run = (input) => { const { component } = input\n return ${read('component')} }\nconst a = { componentKind: 'inverter', update: run }`)).toEqual(['inverter'])
    // Through a kind test, and through another such function.
    expect(registered(`const eff = (c) => ${read('c')}\nconst x = t.kind === 'battery' ? eff(t) : 0`)).toEqual(['battery'])
    expect(registered(`const eff = (c) => ${read('c')}\nconst mid = (d) => eff(d)\nconst a = { componentKind: 'inverter', update: ({ component }) => mid(component) }`)).toEqual(['inverter'])
    // Any use not known, an export, a component that is not the parameter, or one assigned: none.
    expect(registered(`const eff = (c) => ${read('c')}\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }\nlist.map(eff)`)).toEqual([''])
    expect(registered(`const eff = (c) => ${read('c')}\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }\nconst y = eff(other)`)).toEqual([''])
    expect(registered(`export const eff = (c) => ${read('c')}\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }`)).toEqual([''])
    expect(registered(`const eff = (c) => ${read('c')}\nexport { eff }\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }`)).toEqual([''])
    expect(registered(`const eff = (c) => { const d = c.next\n return ${read('d')} }\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }`)).toEqual([''])
    expect(registered(`const eff = (c) => { c = c.next\n return ${read('c')} }\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component) }`)).toEqual([''])
    expect(registered(`const eff = (c) => ${read('c')}\nconst a = { componentKind: 'inverter', update: ({ component }) => eff(component.next) }`)).toEqual([''])
    expect(registered(`const eff = (c) => ${read('c')}`)).toEqual([''])
    // kindDefault names its kind: written out, or a parameter typed as kinds.
    const named = (text: string) => helperCalls(text, new Set(['inverter', 'battery'])).calls.map(call => call.nearest.join(','))
    expect(named("const v = kindDefault('inverter', 'efficiencyFraction').value")).toEqual(['inverter'])
    expect(named("const f = (kind: 'inverter' | 'battery') => (p) => p.x ?? kindDefault(kind, 'efficiencyFraction').value")).toEqual(['inverter,battery'])
    expect(named("const f = (kind: string) => kindDefault(kind, 'efficiencyFraction').value")).toEqual([''])
  })

  test('a parameter read with ?? or || and a literal, and a definition with a spread, are refused', () => {
    const lines = (text: string) => unseenDefaults(text, new Set(['efficiencyFraction'])).map(found => found.line)
    expect(lines("const e = Number(p.efficiencyFraction ?? 0.95)\nconst f = p['efficiencyFraction'] || 1\nconst g = (p.efficiencyFraction as number) ?? -1")).toEqual([1, 2, 3])
    expect(lines("const e = p.efficiencyFraction ?? other\nconst f = p.ports ?? 0\nconst g = p.efficiencyFraction ?? []")).toEqual([])
    expect(lines("const d = { ...base, componentKind: 'inverter' }\nconst e = { ...base, kind: 'inverter' }")).toEqual([1])
  })

  test('a handler that definitions of several kinds share is not written inline in a definition', () => {
    // The scan's definition rule reads a handler written inline in its definition; a handler shared by reference
    // (reconcile: behavior.update) is not followed. Held by definitions of one kind, as today, it cannot carry a wrong
    // kind; one shared across kinds must be a named function (the valve and header handlers), which the rule never reads.
    const holders = new Map<unknown, { kinds: Set<string>; keys: Set<string> }>()
    for (const definition of [...componentBehaviorDefinitions, ...componentInitialReconciliationDefinitions, ...componentInitialValueDefinitions]) {
      for (const [key, value] of Object.entries(definition)) if (typeof value === 'function') {
        const held = holders.get(value) ?? { kinds: new Set<string>(), keys: new Set<string>() }
        held.kinds.add(String(definition.componentKind))
        held.keys.add(key)
        holders.set(value, held)
      }
    }
    const shared = [...holders].filter(([, held]) => held.kinds.size > 1)
    expect(shared.length).toBeGreaterThan(0)
    for (const [handler, held] of shared) expect(held.keys.has((handler as { name: string }).name) ? `${[...held.kinds]} share an inline handler` : 'named').toBe('named')
  })

  test('the Pack\'s helper calls: 153 get their kind from a kind test, guard or handler, 18 by registration, 2 by name, 29 as the only kind with the key, 1 none', () => {
    // A guard on how kinds are found: a change in the tests cannot hide behind the sole-key fallback.
    const helpers = packSourceScan().helpers
    expect((['test', 'registration', 'name', 'sole key', undefined] as const).map(by => helpers.filter(site => site.by === by).length)).toEqual([153, 18, 2, 29, 1])
    for (const site of helpers.filter(found => found.file === 'runtime/behaviors/heat-exchanger-behaviors.ts')) expect(site.by).toBe('test')
  })

  test('the I&C numbers and the variable limits declared in code are rows', () => {
    const rows = processPlantReadRecord(reference(4)).rows
    expect(rows.some(row => row.owner === 'rules' && row.value === '16.55' && row.source === 'stated in' && row.sites.some(site => site.file === 'specs/reference-setpoints.ts'))).toBe(true)
    expect(rows.some(row => row.owner === 'rules' && row.value === '14.8' && row.source === 'entry defined in' && row.sites.some(site => site.file === 'specs/reference-ic-pressurizer.ts'))).toBe(true)
    for (const row of rows) if (row.source === 'entry defined in') {
      expect(row.sites.every(site => /^specs\/reference-ic-[^/]+\.ts$/u.test(site.file))).toBe(true)
      expect(new Set(row.sites.map(site => site.file)).size).toBe(1)
    }
    // An entry a template makes is named where its caller gives the id: the pressurizer's band, not the template's file.
    const band = rows.filter(row => row.owner === 'rules' && row.id.startsWith('pzr-pressure-') && /-(?:low|high)-demand$|-normal-band$/u.test(row.id))
    expect(band.length).toBe(16)
    for (const row of band) expect(row.sites.map(site => site.file)).toEqual(['specs/reference-ic-pressurizer.ts'])
    // A limit the kind makes from the component's parameters is labelled so, not as written in code.
    const setpoint = rows.filter(row => row.id.startsWith('feedwaterControlValve') && row.key.startsWith('variables.controllerSetpoint.limits.'))
    expect(setpoint.length).toBeGreaterThan(0)
    for (const row of setpoint) expect(row.source).toBe('from parameters')
    expect(rows.some(row => row.owner === 'component' && row.key === 'variables.pressureMPa.limits.normalRange.min' && row.value === '0.097' && row.source === 'code')).toBe(true)
  }, 120_000)

  test('a scenario override is labelled as stated, and gives the Plant a folder of its own', () => {
    const plain = reference(2), overridden = reference(2, { parameterOverrides: { rcpA: { nominalHeadPa: 700_000 } } })
    const record = processPlantReadRecord(overridden)
    expect(record.rows.find(row => row.id === 'rcpA' && row.key === 'nominalHeadPa')).toMatchObject({ value: '700000', source: 'scenario override', class: 'unsourced' })
    expect(plantFolder(record, overridden)).not.toBe(plantFolder(processPlantReadRecord(plain), plain))
    expect(plantFolder(record, overridden)).toMatch(/^process-plant-pwr-reference-2-loop-[0-9a-f]{12}$/u)
    // An empty table of overrides is none.
    const empty = reference(2, { parameterOverrides: {}, valueOverrides: {} })
    expect(plantFolder(processPlantReadRecord(empty), empty)).toBe('process-plant-pwr-reference-2-loop')
  }, 120_000)

  test('a bundled Scenario whose operating point has empty override tables gives the same, single Plant', () => {
    const withEmpty = builtinScenarioDefinitions.map(scenario => ({
      ...scenario,
      packs: scenario.packs.map(pack => pack.id !== 'process-plant' ? pack : {
        ...pack,
        items: pack.items.map(item => item.type !== 'plant' ? item : { ...item, operatingPoint: { ...(item.operatingPoint ?? {}), parameterOverrides: {}, valueOverrides: {} } }),
      }),
    })) as typeof builtinScenarioDefinitions
    expect(builtinPlantDefinitions([...builtinScenarioDefinitions, ...withEmpty])).toEqual(builtinPlantDefinitions(builtinScenarioDefinitions))
    expect(builtinPlantDefinitions(builtinScenarioDefinitions).length).toBe(1)
    expect([...plantLibraryFiles([...builtinScenarioDefinitions, ...withEmpty]).keys()]).toEqual([...plantLibraryFiles(builtinScenarioDefinitions).keys()])
  }, 120_000)

  test('overrides written in another key order, or with a component\'s empty table, are the same Plant', () => {
    const withOverrides = (parameterOverrides: Record<string, unknown>) => builtinScenarioDefinitions.map(scenario => ({
      ...scenario,
      packs: scenario.packs.map(pack => pack.id !== 'process-plant' ? pack : {
        ...pack,
        items: pack.items.map(item => item.type !== 'plant' ? item : { ...item, operatingPoint: { ...(item.operatingPoint ?? {}), parameterOverrides } }),
      }),
    })) as typeof builtinScenarioDefinitions
    const one = withOverrides({ rcpA: { nominalHeadPa: 700_000 }, rcpB: { nominalHeadPa: 700_000 } })
    const other = withOverrides({ rcpC: {}, rcpB: { nominalHeadPa: 700_000 }, rcpA: { nominalHeadPa: 700_000 } })
    expect(builtinPlantDefinitions([...one, ...other]).length).toBe(1)
    expect(builtinPlantDefinitions(withOverrides({ rcpA: {} }))).toEqual(builtinPlantDefinitions(builtinScenarioDefinitions))
    const [definition] = builtinPlantDefinitions(one), [same] = builtinPlantDefinitions(other)
    expect(plantFolder(processPlantReadRecord(definition!), definition!)).toBe(plantFolder(processPlantReadRecord(same!), same!))
  }, 120_000)

  test('the same generator describes another loop count, with no other code', () => {
    const files = plantFiles(reference(2))
    expect([...files.keys()].sort()).toEqual(['library/process-plant-pwr-reference-2-loop/component.toml', 'read-records/process-plant-pwr-reference-2-loop.tsv'])
    expect(files.get('library/process-plant-pwr-reference-2-loop/component.toml')).toContain('rcpB = { is = "centrifugal-pump"')
    expect(files.get('library/process-plant-pwr-reference-2-loop/component.toml')).not.toContain('rcpC')
  }, 120_000)
})

describe('an LD-01 Plant in the plant library', () => {
  const ld01 = { id: 'plant:ld01', model: { ref: 'process-plant.ld01', parameters: {} }, operatingPoint: { ref: 'process-plant.ld01.s3-settled' }, automation: { ref: 'process-plant.ld01.kernel' } }
  const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex')
  const artifact = async (): Promise<string> => {
    const compiled = compileOperatingGraph({ packet, ic, elec, sha8: 'abcdef12' })
    const directory = await temporary('leitbild-ld01-library-')
    const files: Record<string, string> = {
      'lib/libtest.dylib': 'a library the binary would load\n',
      'bin/ld01-unit': '#!/bin/sh\nexit 1\n',
      'packets/joined.json': '{}', 'packets/ic.json': '{}', 'packets/pzr-control.json': '{}', 'packets/elec.json': '{}', 'packets/s3-state.json': '{}',
      'wiki/page.md': '# page\n',
      'ld01-graph.json': JSON.stringify({ format: 'ld01-plant-graph', sources: { packet: 'c'.repeat(64) }, scope: ['test graph'], graph: compiled.graph, tagMap: compiled.tagMap, automation: compiled.automation }),
      'artifact.json': JSON.stringify({
        format: 'ld01-unit-artifact', binary: 'bin/ld01-unit', libraries: ['lib/libtest.dylib'], graph: 'ld01-graph.json',
        load: {
          inputs: { packet: 'packets/joined.json', wiki_root: 'wiki', wiki_commit: null, wiki_repository: null, ic: 'packets/ic.json', pzr_control: 'packets/pzr-control.json', pzr_control_wiki: 'wiki', elec: 'packets/elec.json' },
          state: 'packets/s3-state.json', solver: { weights: 'declared', first_step: 'declared', stepping: 'free', water: 'if97', source_atol: 'derived' },
        },
      }),
    }
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(directory, path, '..'), { recursive: true })
      await writeFile(join(directory, path), text)
    }
    await chmod(join(directory, 'bin/ld01-unit'), 0o755)
    await writeFile(join(directory, 'MANIFEST.sha256'), Object.entries(files).map(([path, text]) => `${sha256(text)}  ${path}\n`).join(''))
    return directory
  }

  test('is described from its artifact, none of its numbers read by a TS solver, and takes no values from outside it', async () => {
    process.env[ld01UnitArtifactEnv] = await artifact()
    const record = processPlantReadRecord(ld01)
    expect(record.rows.length).toBeGreaterThan(1)
    for (const row of record.rows) {
      expect(['graph', 'code', `automation ${ld01.automation.ref}`]).toContain(row.source)
      expect(row.class).toBe('unsourced')
      expect(row.read).toBe('-')
    }
    expect(record.rows.some(row => row.source === 'code default' || row.source === 'decided in code' || row.source.startsWith('operating point'))).toBe(false)
    // Its automation is its artifact's: no entry of it is taken for one of the Pack's code.
    const automation = record.rows.filter(row => ['rules', 'operatingModes', 'safetyFunctions'].includes(row.owner))
    expect(automation.length).toBeGreaterThan(0)
    for (const row of automation) expect(row.source).toBe(`automation ${ld01.automation.ref}`)
    expect(plantFiles(ld01, record).get(`library/${plantFolder(record, ld01)}/component.toml`)).toContain('model = "process-plant.ld01"')
    // Its identity (step 8): its graph's model digest, keys sorted and with no kind default, and its artifact's manifest.
    const composite = plantFiles(ld01, record).get(`library/${plantFolder(record, ld01)}/component.toml`)!
    const manifest = sha256(await Bun.file(join(process.env[ld01UnitArtifactEnv]!, 'MANIFEST.sha256')).text())
    expect(composite).toContain(`model-digest = "${record.plant.modelDigest}"`)
    expect(composite).toContain(`artifact-sha256 = "${manifest}"`)
    expect(record.plant.graph.components.every(component => kindDefaultsOf(String(component.kind)).size === 0)).toBe(true)
    const reversed = (value: unknown): unknown => Array.isArray(value) ? value.map(reversed) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reversed(inner)])) : value
    const again = compileResolvedProcessPlant({ id: record.plant.id, modelRef: record.plant.modelRef, operatingPointRef: record.plant.operatingPointRef, automationRef: record.plant.automationRef, graph: reversed(record.plant.sourceGraph) as never, automationForGraph: () => record.plant.automation })
    expect(again.modelDigest).toBe(record.plant.modelDigest)
    expect(() => processPlantReadRecord({ ...ld01, operatingPoint: { ...ld01.operatingPoint, parameterOverrides: { PROTECTION: { x: 1 } } } })).toThrow('takes no overrides')
    expect(() => processPlantReadRecord({ ...ld01, model: { ...ld01.model, parameters: { loopCount: 4 } } })).toThrow('takes no parameters')
  }, 120_000)
})

describe('hand parts from a second root', () => {
  test('add inner parts to a generated kind, and only there', async () => {
    const hand = await temporary('leitbild-hand-parts-')
    await mkdir(join(hand, 'centrifugal-pump'))
    await writeFile(join(hand, 'centrifugal-pump', 'parts.toml'), [
      '[origin]', 'made = "person"', 'class = "decided"', 'evidence = "A wear study names the pump\'s inner parts."', '',
      '[parts]', 'motor = { label = "Drive motor" }', 'flywheel = { label = "Flywheel" }', 'seals = { label = "Shaft seals" }', '',
    ].join('\n'))
    const generated = read([processPlantLibraryRoot])
    const both = read([processPlantLibraryRoot, hand])
    expect([...both.findings, ...check(both, 'centrifugal-pump')]).toEqual([])
    expect(show(both, 'centrifugal-pump')).toContain('Parts: motor, flywheel, seals.')
    expect(digest(both, 'centrifugal-pump')).not.toBe(digest(generated, 'centrifugal-pump'))
    expect(digest(both, 'reactor-core')).toBe(digest(generated, 'reactor-core'))
    expect(existsSync(join(processPlantLibraryRoot, 'centrifugal-pump', 'parts.toml'))).toBe(false)
  })
})
