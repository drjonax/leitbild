import { processPlantPhysicalTargets } from '../src/packs/process-plant/physical-targets.ts'
import { physicalTargetsDigest } from '../src/core/packs/physical-targets.ts'
import { accessContextSchema, newRequestId, newWorkspaceId } from '@leitbild/contracts'
import { expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSimulationRunApi } from '../src/core/api/simulation-run-routes.ts'
import { actorIdSchema, objectIdSchema, type IsoTimestamp } from '../src/core/model/index.ts'
import { compileScenarioDefinition } from '../src/core/scenarios/compiler.ts'
import { scenarioDefinitionSchema } from '../src/core/scenarios/definition.ts'
import { scenarioAuthoringCatalogFor } from '../src/core/scenarios/authoring.ts'
import { createScenarioRuntimeResolver } from '../src/core/scenarios/runtime-resolver.ts'
import { createSimulationRunRegistry } from '../src/core/simulation-runs/registry.ts'
import { lineStateProjectionRevision } from '../src/packs/process-plant/observation/declarations.ts'
import { processPlantPack } from '../src/packs/process-plant/pack.ts'
import { createLocalProcessPlantPackRuntimeAdapter } from '../src/packs/process-plant/sim/adapter.ts'
import { compileProcessPlant, createPwrReferencePlantDefinition } from '../src/packs/process-plant/index.ts'
import { physicalLayoutPack } from '../src/packs/physical-layout/pack.ts'
import { pwrShutdownCoolingUnitPhysicalDesignRef, resolvePhysicalDesign } from '../src/packs/physical-layout/design.ts'
import { createDirectRoutingAdapter } from '../src/routing/direct-adapter.ts'
import { layoutLiveResponseSchema, type LayoutLiveResponse } from '../src/ui/physical-layout/read-model.ts'
import { resolvePhysicalSubjectOperation } from '../src/ui/physical-layout/operation.ts'

const plantId = objectIdSchema.parse('plant:rhr-live'), layoutId = 'layout:rhr-live'
const actor = { id: actorIdSchema.parse('actor:rhr-live'), label: 'RHR live inspection proof', role: 'operator' as const }
const packs = [processPlantPack, physicalLayoutPack]
const definition = scenarioDefinitionSchema.parse({ id: 'rhr-live-proof', title: 'Actual RHR layout inspection', view: { map: { center: [11.477, 59.085], zoom: 16 } }, world: { startsAt: '2026-10-29T04:00:00.000Z' }, packs: [
  { id: 'process-plant', config: {}, items: [{ type: 'plant', id: plantId, label: 'Current four-loop PWR', location: [11.477, 59.085], model: { ref: 'process-plant.pwr.reference', parameters: { loopCount: 4 } }, operatingPoint: { ref: 'process-plant.pwr.full-power' }, automation: { ref: 'process-plant.pwr.standard' } }] },
  { id: 'physical-layout', config: {}, items: [{ type: 'site-layout', id: layoutId, label: 'Current RHR unit', design: pwrShutdownCoolingUnitPhysicalDesignRef, members: { unit: plantId }, bearing: 0 }] },
], timeline: { cues: [{ id: 'primary-release', at: { kind: 'after_scenario_start', seconds: 10 }, title: 'Actual primary release', actions: [{ type: 'invoke_capability', capabilityId: 'world.process-plant.control.write', input: { plantId, path: 'rcp-a-to-core.leak.areaFraction', value: .5 } }] }] } })

// The actual World/Pack admission, numerical runtime, shared owner observation
// reader and people-facing map API are exercised together. Nothing supplies a
// fabricated physical-target description, process observation or topology.
test('current R10 live map retains fresh owner source-transfer machines, routes and physical feedback', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'leitbild-rhr-live-'))
  const registry = createSimulationRunRegistry({ dataDir, workspaceId: newWorkspaceId(), scenarioDefinitions: [definition],
    compileScenarioDefinition: source => compileScenarioDefinition(source, packs, { routing: createDirectRoutingAdapter() }),
    scenarioAuthoringCatalog: scenarioAuthoringCatalogFor(packs), scenarioRuntimeResolver: createScenarioRuntimeResolver({ packs }), runtimeAdapters: [createLocalProcessPlantPackRuntimeAdapter()] })
  try {
    const run = await registry.create({ scenarioId: definition.id }); await run.setClock({ paused: true })
    const plant = compileProcessPlant(createPwrReferencePlantDefinition({ id: plantId, loopCount: 4 })), design = await resolvePhysicalDesign(pwrShutdownCoolingUnitPhysicalDesignRef)
    if (design.profile !== 'drafting') throw Error('Expected current RHR drafting admission')
    expect(design.modelRequirement).toEqual({ modelRef: plant.modelRef, targetsDigest: physicalTargetsDigest(processPlantPhysicalTargets(plant)) })
    const observations = run.observations.bind(run)
    let ownerReads = 0
    const counted = spyOn(run, 'observations').mockImplementation(caller => {
      const port = observations(caller)
      return { ...port, read: async request => { ownerReads++; return port.read(request) } }
    })
    const read = async () => {
      const before = ownerReads
      const request = new Request(`http://leitbild.test/api/workspaces/${registry.workspaceId}/world/simulation-runs/${run.id}/displays/layout`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ layoutObjectId: layoutId, expectedRevision: pwrShutdownCoolingUnitPhysicalDesignRef.digest }),
      })
      const response = await handleSimulationRunApi(request, new URL(request.url), { registry,
        accessContext: accessContextSchema.parse({ workspaceId: registry.workspaceId, requestId: newRequestId(), actor: { kind: 'anonymous' } }), roleHolders: () => ({}) })
      if (!response) throw Error('RHR layout route was not handled')
      const body = await response.json()
      if (response.status !== 200) throw Error(`RHR layout API ${response.status}: ${JSON.stringify(body)}`)
      const result = layoutLiveResponseSchema.parse(body)
      expect(ownerReads - before).toBe(1)
      expect(result.scope).toMatchObject({ runId: run.id, layoutObjectId: layoutId, revision: design.design.digest, objectId: plantId, packId: 'process-plant', targetsDigest: physicalTargetsDigest(processPlantPhysicalTargets(plant)), sequence: run.snapshot().seq })
      expect(result.sample.at).toEqual({ at: run.snapshot().clock!.currentTime, clock: 'simulation', paused: true })
      const direct = await observations(actor).read({ refs: result.sample.observations.map(value => value.ref) })
      expect(direct.refused).toEqual([]); expect(direct.unknown).toEqual([])
      const ownerValues = new Map(direct.observations.map(value => [value.ref, value]))
      for (const value of result.sample.observations) {
        expect(value.at).toBe(result.sample.at.at)
        expect(value.clock).toBe('simulation')
        expect(ownerValues.get(value.ref)).toEqual(value)
      }
      return result
    }
    const advance = async (seconds: number) => {
      const until = new Date(Date.parse(run.snapshot().clock!.currentTime) + seconds * 1_000).toISOString() as IsoTimestamp
      await run.runMaximumPace(until, { shouldStop: () => false, onProgress: () => undefined }); await run.setClock({ paused: true })
    }
    const write = async (path: string, value: number | boolean) => {
      const outcome = await run.invokeCapability(actor, { capabilityId: 'world.process-plant.control.write', input: { plantId, path, value } })
      expect(outcome.kind).toBe('command')
      if (outcome.kind !== 'command') throw Error(`Expected actual control command: ${path}`)
      expect(outcome.result.ok).toBe(true)
    }
    const observation = (sample: LayoutLiveResponse, path: string) => {
      const value = sample.sample.observations.find(value => value.ref === `${plantId}#${path}`)
      if (!value) throw Error(`Actual layout did not acquire ${path}`)
      expect(value.quality).toBe('good'); return value
    }
    try {
      const before = await read()
      await advance(120)
      for (const train of ['A', 'B']) {
        for (const prefix of ['rhrSumpSuctionValve', 'rhrInjectionValve', 'siPiggybackValve']) await write(`${prefix}${train}.positionFraction`, 1)
        await write(`rhrPump${train}.running`, true); await write(`safetyInjectionPump${train}.running`, true)
      }
      await advance(12)
      const established = await read()
      for (const train of ['A', 'B']) {
        const suffix = train.toLowerCase()
        expect(observation(established, `rhrSumpSuctionValve${train}.effectivePositionFraction`).value).toBe(1)
        expect(observation(established, `siPiggybackValve${train}.effectivePositionFraction`).value).toBe(1)
        for (const prefix of ['rhrRwstSuctionValve', 'siRwstSuctionValve']) expect(observation(established, `${prefix}${train}.effectivePositionFraction`).value).toBe(1)
        for (const id of [`rhr-sump-suction-valve-${suffix}-to-suction-header`, `si-piggyback-valve-${suffix}-to-suction-header`, `safety-injection-pump-${suffix}-to-header`]) expect(observation(established, `${id}.flowKgPerS`).value).toBeGreaterThan(0)
      }
      // This validates the aligned map state, not the separately qualified
      // seven-step procedure's operator order or unobserved history.
      for (const train of ['A', 'B']) for (const prefix of ['rhrRwstSuctionValve', 'siRwstSuctionValve']) await write(`${prefix}${train}.positionFraction`, 0)
      await advance(168)
      const loaded = await read()
      expect(loaded.scope.epoch).toBe(before.scope.epoch)
      expect(loaded.scope.sequence).toBeGreaterThan(before.scope.sequence)
      expect(Date.parse(loaded.sample.at.at)).toBeGreaterThan(Date.parse(before.sample.at.at))
      const machines = ['A', 'B'].flatMap(train => ['rhrHeatExchanger', 'componentCoolingHeatExchanger', 'componentCoolingTank', 'componentCoolingWaterPumpBreaker', 'serviceWaterPumpBreaker', 'rhrRwstSuctionValve', 'rhrSumpSuctionValve', 'rhrInjectionValve', 'siPiggybackValve', 'siRwstSuctionValve', 'rhrSuctionHeader', 'rhrDischargeHeader', 'siSuctionHeader'].map(prefix => `${prefix}${train}`))
      const subjects = new Map(loaded.subjects.map(subject => [subject.elementId, subject]))
      for (const id of machines) {
        const subject = subjects.get(id)!
        expect(subject).toBeDefined(); expect(subject.topology?.kind).toBe('node')
        expect(subject.values.length).toBeGreaterThan(0)
      }
      const topology = await observations(actor).topology(plantId)
      if ('refused' in topology) throw Error(topology.refused.message)
      expect(topology.objectId).toBe(plantId)
      expect(topology.revision).toBe(lineStateProjectionRevision(plant))
      for (const train of ['A', 'B']) for (const prefix of ['rhrHeatExchanger', 'componentCoolingHeatExchanger']) {
        const id = `${prefix}${train}`, wire = topology.nodes.find(node => node.id === id)!
        expect(wire).toMatchObject({ class: 'transfer', kind: 'heatExchanger' })
        for (const [port, circuit] of [['hotIn', 'hot'], ['hotOut', 'hot'], ['coldIn', 'cold'], ['coldOut', 'cold']]) {
          const actual = wire.ports.find(value => value.id === port)!
          expect(actual.circuit).toBe(circuit)
          const medium = prefix === 'rhrHeatExchanger' ? (circuit === 'hot' ? 'residualHeatRemoval' : 'componentCoolingWater') : (circuit === 'hot' ? 'componentCoolingWater' : 'serviceWater')
          expect(actual.media).toEqual([medium])
        }
        expect(observation(loaded, `${id}.heatTransferMw`).value).toBeGreaterThan(0)
        expect(subjects.get(id)!.values.find(value => value.ref === `${plantId}#${id}.heatTransferMw`)?.unit).toBe('MW')
      }

    } finally { counted.mockRestore() }
  } finally { await registry.shutdown(); await rm(dataDir, { recursive: true, force: true }) }
}, 30_000)
