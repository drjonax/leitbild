import { accessContextSchema, newRequestId, newWorkspaceId } from '@leitbild/contracts'
import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import normalOperation from '../src/scenarios/halden-normal-operation.scenario.json'
import { scenarioDefinitionSchema } from '../src/core/scenarios/definition.ts'
import { compileScenarioDefinition } from '../src/core/scenarios/compiler.ts'
import { scenarioAuthoringCatalogFor } from '../src/core/scenarios/authoring.ts'
import { createScenarioRuntimeResolver } from '../src/core/scenarios/runtime-resolver.ts'
import { createSimulationRunRegistry, type SimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import type { SimulationRunRuntime } from '../src/core/simulation-runs/runtime.ts'
import { handleSimulationRunApi } from '../src/core/api/simulation-run-routes.ts'
import { pageEventsOf, pageObjectsOf } from '../src/core/packs/page-objects.ts'
import type { OperationalObject, SimulationRunEvent } from '../src/core/model/index.ts'
import { createDirectRoutingAdapter } from '../src/routing/direct-adapter.ts'
import { processPlantPack } from '../src/packs/process-plant/pack.ts'
import { electricGridPack } from '../src/packs/electric-grid/pack.ts'
import { weatherPack } from '../src/packs/weather/pack.ts'
import { physicalLayoutPack } from '../src/packs/physical-layout/pack.ts'
import { physicalLayoutDataSchema } from '../src/packs/physical-layout/model.ts'
import { physicalLayoutPageDataSchema, physicalLayoutPageObject, physicalLayoutPageObjects } from '../src/packs/physical-layout/page-object.ts'
import { describePhysicalLayoutPage, loadPhysicalLayoutPage, loadPhysicalLayoutScene } from '../src/packs/physical-layout/scene.ts'
import { explorerBuildingFootprints } from '../src/packs/physical-layout/explorer-footprints.ts'
import { physicalInspectionFeatureMetres } from '../src/packs/physical-layout/inspection-feature.ts'
import { physicalLayoutViewDefaults } from '../src/packs/physical-layout/view-defaults.ts'
import { physicalLayoutSources } from '../src/ui/physical-layout/sources.ts'
import { createLocalProcessPlantPackRuntimeAdapter } from '../src/packs/process-plant/sim/adapter.ts'
import { createLocalElectricGridPackRuntimeAdapter } from '../src/packs/electric-grid/sim/adapter.ts'
import { createLocalWeatherPackRuntimeAdapter } from '../src/packs/weather/sim/adapter.ts'

const packs = [processPlantPack, electricGridPack, weatherPack, physicalLayoutPack]
const compiled = () => compileScenarioDefinition(scenarioDefinitionSchema.parse(normalOperation), packs, { routing: createDirectRoutingAdapter() })
const layoutsOf = (objects: ReadonlyArray<OperationalObject>) => objects.filter(object => object.packId === 'physical-layout')
/** What a browser holds after JSON parsing the Run read. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const withRun = async (work: (registry: SimulationRunRegistry, run: SimulationRunRuntime) => Promise<void>) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'leitbild-layout-page-read-'))
  const registry = createSimulationRunRegistry({ dataDir, workspaceId: newWorkspaceId(), scenarioDefinitions: [scenarioDefinitionSchema.parse(normalOperation)], compileScenarioDefinition: value => compileScenarioDefinition(value, packs, { routing: createDirectRoutingAdapter() }),
    scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(packs), scenarioRuntimeResolver: createScenarioRuntimeResolver({ packs }),
    runtimeAdapters: [createLocalProcessPlantPackRuntimeAdapter(), createLocalElectricGridPackRuntimeAdapter(), createLocalWeatherPackRuntimeAdapter()] })
  try { const run = await registry.create({ scenarioId: 'halden-normal-operation' }); await run.setClock({ paused: true }); await work(registry, run) }
  finally { await registry.shutdown(); await rm(dataDir, { recursive: true, force: true }) }
}
const runRead = async (registry: SimulationRunRegistry, run: SimulationRunRuntime) => {
  const request = new Request(`http://leitbild.test/api/workspaces/${registry.workspaceId}/world/simulation-runs/${run.id}?scenario=declarations`)
  const response = await handleSimulationRunApi(request, new URL(request.url), { registry, accessContext: accessContextSchema.parse({ workspaceId: registry.workspaceId, requestId: newRequestId(), actor: { kind: 'anonymous' } }), roleHolders: () => ({}) })
  if (!response) throw new Error('Run read was not handled')
  const text = await response.text()
  return { status: response.status, bytes: text.length, body: JSON.parse(text) as { readonly snapshot: { readonly objects: ReadonlyArray<OperationalObject> } } }
}

describe('A physical layout as a Run page reads it', () => {
  test('carries no retained source, bindings, coverage evidence or unplaced owner subjects, and describes on the map exactly as the source does', async () => {
    const { initialObjects } = await compiled()
    const pages = wire(physicalLayoutPageObjects(initialObjects))
    expect(layoutsOf(initialObjects)).toHaveLength(5)
    for (const object of layoutsOf(initialObjects)) {
      const retained = physicalLayoutDataSchema.parse(object.packData), source = retained.source
      const page = pages.find(candidate => candidate.id === object.id)!, data = page.packData as Record<string, unknown>
      for (const key of ['source', 'bindings', 'coverageEvidence']) expect(Object.hasOwn(data, key)).toBe(false)
      expect(data.coverage).toEqual({ representedSubjectIds: retained.coverage.representedSubjectIds })
      expect(physicalLayoutPageDataSchema.safeParse(data).success).toBe(true)
      expect(JSON.stringify(data).length * 20).toBeLessThan(JSON.stringify(object.packData).length)
      const descriptor = describePhysicalLayoutPage(page, pages)!
      // The source-derived values, computed from the retained source as the map's description always did.
      const authored = explorerBuildingFootprints(source)
      expect(descriptor.overviewFootprints).toEqual(source.northAxis === 'negative-y' ? authored.map(footprint => ({ ...footprint, ring: footprint.ring.map(([x, y]) => [x, -y] as [number, number]) })) : authored)
      expect(descriptor.levels).toEqual(source.levels.map(level => ({ ...level, cutHeight: level.elevation + level.cutHeight })))
      expect(descriptor.inspectionFeatureMetres).toEqual(physicalInspectionFeatureMetres(source))
      expect(descriptor.viewDefaults).toEqual(physicalLayoutViewDefaults(source, retained.presentation.layers))
      expect(descriptor).toMatchObject({ id: object.id, revision: retained.design.digest, targetObjectId: retained.owner.objectId, anchor: retained.placement.anchor, bounds: retained.bounds, subjectIds: retained.coverage.representedSubjectIds, locationValid: true })
    }
    // The campus depends on the four units' physical configurations; the page forms keep that check.
    const campus = describePhysicalLayoutPage(pages.find(object => object.id === 'layout:halden-campus')!, pages.filter(object => object.id !== 'layout:halden-1'))!
    expect(campus.locationValid).toBe(false)
    expect(campus.reason).toContain('Physical layout dependency mismatch')
  }, 30_000)

  test('refuses a page form that names an undeclared layer or an unsupported Design', async () => {
    const layout = layoutsOf((await compiled()).initialObjects)[0]!
    const page = physicalLayoutPageObject(layout), data = page.packData as { overview: { viewDefaults: { visibleLayerIds: string[] } }; design: { revision: string } }
    expect(physicalLayoutPageDataSchema.safeParse({ ...data, overview: { ...data.overview, viewDefaults: { visibleLayerIds: ['no-such-layer'] } } }).success).toBe(false)
    expect(physicalLayoutPageDataSchema.safeParse({ ...data, design: { ...data.design, revision: 'r0' } }).success).toBe(false)
    expect(physicalLayoutPageDataSchema.safeParse({ ...data, source: physicalLayoutDataSchema.parse(layout.packData).source }).success).toBe(false)
  }, 30_000)

  test('loads its scene from the retained object, and only from the very layout it describes', async () => {
    const { initialObjects } = await compiled()
    const object = initialObjects.find(candidate => candidate.id === 'layout:halden-2')!, page = wire(physicalLayoutPageObject(object))
    const scene = await loadPhysicalLayoutPage(page, async () => object), direct = await loadPhysicalLayoutScene(object)
    expect({ id: scene.id, revision: scene.revision, anchor: scene.anchor, levels: scene.levels, objects: scene.objects.length }).toEqual({ id: direct.id, revision: direct.revision, anchor: direct.anchor, levels: direct.levels, objects: direct.objects.length })
    const other = initialObjects.find(candidate => candidate.id === 'layout:halden-3')!
    await expect(loadPhysicalLayoutPage(page, async () => other)).rejects.toThrow('is another object')
    const moved = { ...object, packData: { ...physicalLayoutDataSchema.parse(object.packData), placement: { anchor: [11.47, 59.087] as [number, number], bearing: 90 } } }
    await expect(loadPhysicalLayoutPage(page, async () => moved)).rejects.toThrow('changed since this page described it')
  }, 60_000)

  test('loads when the page form\'s source-derived values differ in the last digit from what this engine would compute', async () => {
    // Chromium's Math.sin differs from Bun's in the last digit for some angles, so a round building's outline in the
    // page form (computed on the server) need not equal one computed in the browser. Identity never rests on it.
    const { initialObjects } = await compiled()
    const object = initialObjects.find(candidate => candidate.id === 'layout:halden-1')!, page = wire(physicalLayoutPageObject(object))
    const footprints = (page.packData as { overview: { footprints: Array<{ ring: Array<[number, number]> }> } }).overview.footprints
    const nextUp = (value: number): number => { const bits = new DataView(new ArrayBuffer(8)); bits.setFloat64(0, value); bits.setBigUint64(0, bits.getBigUint64(0) + (value >= 0 ? 1n : -1n)); return bits.getFloat64(0) }
    const point = footprints.find(footprint => footprint.ring.length > 5)!.ring[3]!
    point[0] = nextUp(point[0]); point[1] = nextUp(point[1])
    expect(physicalLayoutPageDataSchema.safeParse(page.packData).success).toBe(true)
    const scene = await loadPhysicalLayoutPage(page, async () => object)
    expect({ id: scene.id, revision: scene.revision }).toEqual({ id: object.id, revision: physicalLayoutDataSchema.parse(object.packData).design.digest })
    const repinned = { ...object, packData: { ...physicalLayoutDataSchema.parse(object.packData), presentationDigest: 'f'.repeat(64) } }
    await expect(loadPhysicalLayoutPage(page, async () => repinned)).rejects.toThrow('changed since this page described it')
  }, 60_000)

  test('the live channel carries an upserted layout in its page form and leaves every other event as it is', async () => {
    const { initialObjects } = await compiled()
    const layout = initialObjects.find(candidate => candidate.id === 'layout:halden-1')!, plant = initialObjects.find(candidate => candidate.packId === 'process-plant')!
    const base = { simulationRunId: 'run-page', at: '2026-10-24T00:00:00.000Z', provenance: { source: 'scenario' } }
    const events = [{ ...base, id: 'e1', seq: 1, type: 'object.upserted', object: layout }, { ...base, id: 'e2', seq: 2, type: 'object.upserted', object: plant }, { ...base, id: 'e3', seq: 3, type: 'object.deleted', objectId: plant.id }] as unknown as ReadonlyArray<SimulationRunEvent>
    const paged = pageEventsOf(packs, events)
    expect(paged[0]).toEqual({ ...events[0]!, object: physicalLayoutPageObject(layout) } as SimulationRunEvent)
    expect(paged[1]).toBe(events[1]!)
    expect(paged[2]).toBe(events[2]!)
    expect(pageEventsOf(packs, [events[1]!, events[2]!])).toEqual([events[1]!, events[2]!])
    expect(pageEventsOf([processPlantPack], events)).toBe(events)
    expect(pageObjectsOf([processPlantPack], initialObjects)).toBe(initialObjects)
  }, 30_000)

  test('the Run read carries page forms while the Run itself keeps the retained layouts', async () => withRun(async (registry, run) => {
    const read = await runRead(registry, run)
    expect(read.status).toBe(200)
    const held = run.snapshot().objects
    for (const object of layoutsOf(held)) {
      expect(physicalLayoutDataSchema.safeParse(object.packData).success).toBe(true)
      const page = read.body.snapshot.objects.find(candidate => candidate.id === object.id)!
      expect(page).toEqual(wire(physicalLayoutPageObject(object)))
      expect(describePhysicalLayoutPage(page, read.body.snapshot.objects)?.locationValid).toBe(true)
    }
    const others = read.body.snapshot.objects.filter(object => object.packId !== 'physical-layout')
    expect(others).toEqual(wire(held.filter(object => object.packId !== 'physical-layout')))
    const retainedBytes = JSON.stringify({ ...read.body, snapshot: { ...read.body.snapshot, objects: held } }).length
    console.log(`Run read of halden-normal-operation: ${retainedBytes} bytes with retained layouts, ${read.bytes} bytes with page forms`)
    expect(read.bytes * 10).toBeLessThan(retainedBytes)
  }), 60_000)
})

describe('The map explorer\'s scene sources', () => {
  test('describe page forms and load each scene through the retained object read, only when the scene loads', async () => {
    const { initialObjects } = await compiled()
    const pages = wire(physicalLayoutPageObjects(initialObjects))
    const reads: string[] = []
    const sources = physicalLayoutSources({
      bindings: [{ packId: 'physical-layout', contribution: physicalLayoutPack.physicalScenes! }], objects: pages, hiddenCategoryIds: [],
      // The layout presentation reads no context.
      presentationFor: object => physicalLayoutPack.presentation.presentObject(object, {} as never),
      readObject: async objectId => { reads.push(objectId); return initialObjects.find(object => object.id === objectId)! },
    })
    expect(sources.map(source => source.descriptor.id).sort()).toEqual(layoutsOf(initialObjects).map(object => object.id).sort())
    expect(reads).toEqual([])
    const source = sources.find(candidate => candidate.descriptor.id === 'layout:halden-4')!, scene = await source.load()
    expect(reads).toEqual(['layout:halden-4'])
    expect({ id: scene.id, revision: scene.revision, levels: scene.levels }).toEqual({ id: 'layout:halden-4', revision: source.descriptor.revision, levels: source.descriptor.levels })
  }, 60_000)
})
