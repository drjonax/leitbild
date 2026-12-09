import { afterAll, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, digest, read, show } from '@shared/components'
import { processPlantComponentDefinitions } from '../src/packs/process-plant/graph/index.ts'
import { ld01UnitArtifactEnv } from '../src/packs/process-plant/engine/artifact.ts'
import { libraryName, processPlantLibraryRoot, processPlantReadRecordDirectory } from '../src/packs/process-plant/library.ts'
import { processPlantReadRecord, readRecordEnvironment } from '../src/packs/process-plant/read-record.ts'
import { createPwrReferencePlantDefinition } from '../src/packs/process-plant/plant-definitions.ts'
import { compileOperatingGraph } from '../scripts/reference-design-operating-graph'
import { elec, ic, packet } from '../scripts/reference-design-operating-graph.fixture'

// The process-plant Pack's generated plant components and read records (src/packs/process-plant/library.ts): the
// committed files are a fresh generation, the shared package checks them clean, every number has a source and a
// class, an LD-01 Plant is described from its artifact and takes nothing from outside it, and a second root of hand
// parts adds to a generated kind.

const script = join(import.meta.dir, '../scripts/process-plant/plant-library.ts')
const cleanups: Array<() => Promise<void>> = []
afterAll(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const temporary = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => { await rm(directory, { recursive: true, force: true }) })
  return directory
}
const run = async (args: ReadonlyArray<string>, env: Record<string, string> = {}): Promise<{ readonly code: number; readonly out: string; readonly err: string }> => {
  const child = Bun.spawn([process.execPath, script, ...args], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, out, err }
}
const rowsOf = (text: string): ReadonlyArray<Record<string, string>> => {
  const [head, ...lines] = text.trimEnd().split('\n')
  const columns = head!.split('\t')
  return lines.map(line => Object.fromEntries(line.split('\t').map((cell, index) => [columns[index]!, cell])))
}

describe('the plant library', () => {
  test('the committed files are a fresh generation', async () => {
    const checked = await run(['--check'])
    expect(checked.out).toBe('')
    expect(checked.code).toBe(0)
  }, 120_000)

  test('it holds one component per registry kind and checks clean in the shared package', () => {
    const library = read([processPlantLibraryRoot])
    for (const definition of processPlantComponentDefinitions) expect(library.comps.has(libraryName(String(definition.kind)))).toBe(true)
    const findings = [...library.findings, ...[...library.comps.keys()].flatMap(id => check(library, id))]
    expect(findings).toEqual([])
  })

  test('each composite names every component of its Plant as a part of its kind', () => {
    const library = read([processPlantLibraryRoot])
    const composites = [...library.comps.keys()].filter(id => !processPlantComponentDefinitions.some(definition => libraryName(String(definition.kind)) === id))
    expect(composites).toEqual(['process-plant-pwr-reference-4-loop'])
    const plant = createPwrReferencePlantDefinition({ id: 'plant:library-test', loopCount: 4 })
    const text = readFileSync(join(processPlantLibraryRoot, composites[0]!, 'component.toml'), 'utf8')
    expect(text).toContain(`model = "${plant.model.ref}"`)
    expect(show(library, composites[0]!)).toContain('Parts: 151, of 30 types.')
    expect(show(library, composites[0]!)).toContain('Connections: 233.')
  })

  test('every number of the read record has a value, a known source and a class', () => {
    const rows = rowsOf(readFileSync(join(processPlantReadRecordDirectory, 'process-plant-pwr-reference-4-loop.tsv'), 'utf8'))
    expect(rows.length).toBeGreaterThan(1000)
    for (const row of rows) {
      expect(['unsourced', 'computed']).toContain(row.class!)
      expect(row.source!).toMatch(/^(graph|operating point|schema default, \S+:\d+|code default, \S+:\d+|decided in code, \S+:\d+)$/u)
      expect(['read', 'not read', '-']).toContain(row.read!)
      expect(row.value!).not.toBe('')
      expect(row.class === 'computed').toBe(row.source === 'operating point')
    }
    for (const source of ['graph', 'operating point', 'code default', 'decided in code']) expect(rows.some(row => row.source!.startsWith(source))).toBe(true)
  })

  test('the read record runs only with every frame kept', () => {
    if (process.env.BUN_JSC_useTailCalls === readRecordEnvironment.BUN_JSC_useTailCalls) return
    expect(() => processPlantReadRecord(createPwrReferencePlantDefinition({ id: 'plant:library-test', loopCount: 2 }))).toThrow(/BUN_JSC_useTailCalls=0/u)
  })

  test('the same generator describes another loop count, with no other code', async () => {
    const described = await run(['--describe', JSON.stringify(createPwrReferencePlantDefinition({ id: 'plant:library-test', loopCount: 2 }))])
    expect(described.err).toBe('')
    const files = JSON.parse(described.out) as Record<string, string>
    expect(Object.keys(files).sort()).toEqual(['library/process-plant-pwr-reference-2-loop/component.toml', 'read-records/process-plant-pwr-reference-2-loop.tsv'])
    expect(rowsOf(files['read-records/process-plant-pwr-reference-2-loop.tsv']!).some(row => row.id === 'rcpB')).toBe(true)
    expect(rowsOf(files['read-records/process-plant-pwr-reference-2-loop.tsv']!).some(row => row.id === 'rcpC')).toBe(false)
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

  test('is described from its artifact, its numbers as the graph states them, none read by a TS solver', async () => {
    const described = await run(['--describe', JSON.stringify(ld01)], { [ld01UnitArtifactEnv]: await artifact() })
    expect(described.err).toBe('')
    const files = JSON.parse(described.out) as Record<string, string>
    const [component, record] = Object.keys(files).sort()
    expect(component).toMatch(/^library\/[a-z0-9-]+\/component\.toml$/u)
    const rows = rowsOf(files[record!]!)
    expect(rows.length).toBeGreaterThan(1)
    for (const row of rows) {
      expect(row.source).toBe('graph')
      expect(row.class).toBe('unsourced')
      expect(row.read).toBe('-')
    }
    expect(files[component!]!).toContain('model = "process-plant.ld01"')
  }, 120_000)

  test('still takes no values from outside its artifact', async () => {
    const refused = await run(['--describe', JSON.stringify({ ...ld01, operatingPoint: { ...ld01.operatingPoint, parameterOverrides: { PROTECTION: { x: 1 } } } })], { [ld01UnitArtifactEnv]: await artifact() })
    expect(refused.code).not.toBe(0)
    expect(refused.err).toContain('takes no overrides')
    const parameters = await run(['--describe', JSON.stringify({ ...ld01, model: { ...ld01.model, parameters: { loopCount: 4 } } })], { [ld01UnitArtifactEnv]: await artifact() })
    expect(parameters.code).not.toBe(0)
    expect(parameters.err).toContain('takes no parameters')
  }, 120_000)

  test('is refused without an artifact', async () => {
    const refused = await run(['--describe', JSON.stringify(ld01)], { [ld01UnitArtifactEnv]: '' })
    expect(refused.code).not.toBe(0)
    expect(refused.err).toContain('an LD-01 Plant is refused')
  }, 120_000)
})

describe('hand parts from a second root', () => {
  test('add inner parts to a generated kind, and only there', async () => {
    const hand = await temporary('leitbild-hand-parts-')
    await mkdir(join(hand, 'centrifugal-pump'))
    await writeFile(join(hand, 'centrifugal-pump', 'parts.toml'), [
      '[origin]', 'made = "person"', 'class = "decided"', 'evidence = "A wear study names the pump\'s inner parts."', '',
      '[parts]', 'motor = { label = "Drive motor" }', 'flywheel = { label = "Flywheel" }', 'seals = { label = "Shaft seals", optional = true }', '',
    ].join('\n'))
    const generated = read([processPlantLibraryRoot])
    const both = read([processPlantLibraryRoot, hand])
    expect([...both.findings, ...check(both, 'centrifugal-pump')]).toEqual([])
    expect(show(both, 'centrifugal-pump')).toContain('Parts: motor, flywheel, seals (optional).')
    expect(digest(both, 'centrifugal-pump')).not.toBe(digest(generated, 'centrifugal-pump'))
    expect(digest(both, 'reactor-core')).toBe(digest(generated, 'reactor-core'))
  })
})
