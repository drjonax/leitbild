import { afterAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assembly, check, digest, read, show } from '@shared/components'
import { processPlantComponentDefinitions } from '../src/packs/process-plant/graph/index.ts'
import { ld01UnitArtifactEnv } from '../src/packs/process-plant/engine/artifact.ts'
import { builtinPlantDefinitions, libraryName, plantFiles, plantFolder, plantLibraryFiles, processPlantLibraryRoot } from '../src/packs/process-plant/library.ts'
import { processPlantReadRecord, readRecordFullText, readRecordText } from '../src/packs/process-plant/read-record.ts'
import { packSourceScan } from '../src/packs/process-plant/read-record-scan.ts'
import { createPwrReferencePlantDefinition } from '../src/packs/process-plant/plant-definitions.ts'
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
    const committed = [...new Bun.Glob('{library,read-records}/**/*').scanSync({ cwd: pack, onlyFiles: true })].sort()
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
    const sources = /^(graph|operating point|operating point \(equal to the graph\)|scenario override|schema default|code default|decided in code|code)$/u
    for (const row of record.rows) {
      expect(row.source).toMatch(sources)
      expect(['unsourced', 'computed']).toContain(row.class)
      expect(['read', 'not read', '-']).toContain(row.read)
      expect(row.value).not.toBe('')
      expect(row.class === 'computed').toBe(row.source.startsWith('operating point'))
      if (['code default', 'decided in code', 'schema default'].includes(row.source)) expect(row.sites.length).toBeGreaterThan(0)
    }
    for (const source of ['graph', 'operating point', 'code default', 'decided in code', 'code']) expect(record.rows.some(row => row.source === source)).toBe(true)
    expect(readRecordFullText(record)).toMatch(/\.ts:\d+/u)
    expect(readRecordText(record)).not.toMatch(/\.ts:\d+/u)
    expect(rowsOf(readRecordText(record)).length).toBeLessThan(record.rows.length)
  }, 120_000)

  test('code defaults come from the source scan, read or not at full power', () => {
    const record = processPlantReadRecord(reference(4))
    const defaults = record.rows.filter(row => row.source === 'code default')
    for (const row of defaults) expect(row.sites.every(site => packSourceScan().helpers.some(found => found.file === site.file && found.line === site.line && found.key === row.key))).toBe(true)
    expect(defaults.some(row => row.read === 'read')).toBe(true)
    // A default in a branch one step at full power does not take is listed, and marked so.
    expect(defaults.find(row => row.key === 'primaryReleaseRadiationMSvPerH' && row.value === '4')?.read).toBe('not read')
  }, 120_000)

  test('the I&C numbers and the variable limits declared in code are rows', () => {
    const rows = processPlantReadRecord(reference(4)).rows
    expect(rows.some(row => row.owner === 'rules' && row.value === '16.18' && row.source === 'code' && row.sites.some(site => site.file === 'specs/reference-ic-pressurizer.ts'))).toBe(true)
    expect(rows.some(row => row.owner === 'component' && row.key === 'variables.pressureMPa.limits.normalRange.min' && row.value === '0.097' && row.source === 'code')).toBe(true)
  }, 120_000)

  test('a scenario override is labelled as stated, and gives the Plant a folder of its own', () => {
    const plain = reference(2), overridden = reference(2, { parameterOverrides: { rcpA: { nominalHeadPa: 700_000 } } })
    const record = processPlantReadRecord(overridden)
    expect(record.rows.find(row => row.id === 'rcpA' && row.key === 'nominalHeadPa')).toMatchObject({ value: '700000', source: 'scenario override', class: 'unsourced' })
    expect(plantFolder(record, overridden)).not.toBe(plantFolder(processPlantReadRecord(plain), plain))
    expect(plantFolder(record, overridden)).toMatch(/^process-plant-pwr-reference-2-loop-[0-9a-f]{12}$/u)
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
