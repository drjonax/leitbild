// The petroleum Pack Runtime (weather-pack pattern): on connect it reads the Run's platform objects, builds the F0
// kernel field from them (or restores it from the Run's checkpoint), advances it with the Run clock, emits alarm
// transitions as interaction signals and answers the skeleton's command, query and observation Capabilities.
import { z } from 'zod'
import type { CommandEnvelope, CommandResult, IsoTimestamp, OperationalObject, SimulationClockState } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import type {
  PackRuntimeAdapter,
  PackRuntimeConnection,
  PackRuntimeEvent,
  PackRuntimeEventHandler,
  PackRuntimeHealth,
} from '../../../simulation/protocol.ts'
import { fieldFromPlatforms } from '../kernel/case/field.ts'
import type { FieldEvent } from '../kernel/network/field.ts'
import { petroleumObservationDeclarations } from '../observation/declarations.ts'
import { petroleumObservationRead } from '../observation/read.ts'
import { petroleumConfigSchema, petroleumPackId, platformPackDataSchema, type PlatformPackData } from '../scenario/model.ts'
import { createCheckpointStore } from './checkpoint.ts'
import { MS_PER_S, runClockFor, runTimeMapping } from './clock.ts'
import { setLoopSetPointCapability, writeLoopSetPoint } from './commands.ts'
import { petroleumRuntimeId, petroleumRuntimeVersion, platformStateQueryId, setLoopSetPointCommandId, streamFlowsQueryId } from './ids.ts'
import { alarmSignal } from './projection.ts'
import { answerPlatformState, answerStreamFlows, platformState, platformStateCapability, streamFlowsCapability } from './queries.ts'

/** A refusal of the Run's own making, named by its reason id. */
const refusal = (reasonId: string, message: string): Error & { readonly code: string } =>
  Object.assign(new Error(`${reasonId}: ${message}`), { code: reasonId })

const startSchema = z.object({ operatingPoint: z.object({ initialState: z.string() }).optional() })
/** The platform data of a petroleum object; D-11 (LB-14): a Run starts only `producing` until the post-trip start. */
const platformDataOf = (object: OperationalObject): PlatformPackData => {
  const initialState = startSchema.safeParse(object.packData).data?.operatingPoint?.initialState
  if (initialState !== undefined && initialState !== 'producing') throw refusal('initial-state-unsupported', `platform ${object.id} starts ${initialState}; only producing is built`)
  return platformPackDataSchema.parse(object.packData)
}
/** What the kernel was built from; the location in command may change (canonical packData), these may not (LB-15). */
const configurationOf = ({ definition, template, fluidId, operatingPoint, ports, process }: PlatformPackData): string =>
  JSON.stringify({ definition, template, fluidId, operatingPoint, ports, process })

/** World's runtime protocol for the petroleum kernel: commands enter only through the validated write path. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const createPetroleumPackRuntimeAdapter = (): PackRuntimeAdapter => ({
  id: petroleumRuntimeId,
  version: petroleumRuntimeVersion,
  packId: petroleumPackId,
  clock: 'simulation',
  capabilities: [setLoopSetPointCapability, platformStateCapability, streamFlowsCapability, petroleumObservationDeclarations.capability, petroleumObservationRead.capability],
  connect: async config => {
    const objects = new Map<string, OperationalObject>()
    const data = new Map<string, PlatformPackData>()
    for (const object of config.initialObjects ?? config.scenario.initialObjects) {
      if (object.packId !== petroleumPackId) continue
      objects.set(object.id, object)
      data.set(object.id, platformDataOf(object))
    }
    const store = createCheckpointStore(config.runtimeStateStore)
    const restored = await store.load([...objects.keys()])
    if (config.initialObjects && config.runtimeStateStore && !restored) {
      throw new Error('Petroleum kernel checkpoint is missing. Create a new run; the kernel state of this one cannot be reconstructed.')
    }
    if (config.scenario.runtimeConfig === undefined) throw new Error('petroleum: the runtime hub passed no runtime config (LB-18)')
    const { alarmIds } = petroleumConfigSchema.parse(config.scenario.runtimeConfig)
    const field = fieldFromPlatforms([...data].map(([plantId, { process, ports }]) => ({ plantId, process, ports })), {
      alarmIds,
      start: restored ?? undefined,
    })
    // The adapter is one subscriber of the field's events; it emits those of each advance after it.
    const pending: FieldEvent[] = []
    field.subscribe(event => { pending.push(event) })
    const time = runTimeMapping(config.scenario.world.startsAt)
    const kernelSeconds = (): number => field.time_s()
    const runClock = runClockFor(config.runClock, time.toRun(kernelSeconds()))
    let clock: SimulationClockState = runClock.reader.read()
    const handlers = new Set<PackRuntimeEventHandler>()
    let health: PackRuntimeHealth = { runtimeId: petroleumRuntimeId, state: 'ready', failureCount: 0, lastSuccessfulInteractionAt: nowIso() }
    const fail = (operation: string, error: unknown): void => {
      health = {
        ...health, state: 'degraded', failureCount: health.failureCount + 1,
        lastFailure: { operation, at: nowIso(), message: error instanceof Error ? error.message : String(error) },
      }
    }
    const emit = (events: ReadonlyArray<PackRuntimeEvent>): void => {
      if (events.length === 0) return
      for (const handler of handlers) handler({ type: 'event.emission', runtimeId: petroleumRuntimeId, emittedAt: nowIso(), events })
    }
    /** Brings every subsystem to the Run-clock instant and emits the alarm transitions of the scans passed. */
    const advance = (at: IsoTimestamp): void => {
      const to_s = time.toKernel(at)
      if (to_s < kernelSeconds()) throw new Error(`unsupported: the petroleum kernel is at ${time.toRun(kernelSeconds())} and cannot move back to ${at}`)
      field.advance(to_s)
      emit(pending.splice(0).map(({ plantId, transition }) => alarmSignal({
        simulationRunId: config.simulationRunId,
        plantId,
        locationId: data.get(plantId)!.controlLocation.inCommand,
        transition,
        time,
      })))
    }
    const save = (): Promise<void> => store.save(field)
    // A fresh kernel is saved before the Run can become restorable; later saves are the Run's checkpoints.
    if (!restored) await save()
    const tick = (): void => {
      if (clock.paused || health.state === 'degraded') return
      try {
        advance(runClock.reader.read().currentTime)
      } catch (error) {
        fail('advance', error)
      }
    }
    const interval = setInterval(tick, field.scanPeriod_s * MS_PER_S)
    const moveTo = (next: SimulationClockState): void => {
      advance(next.currentTime)
      clock = next
      runClock.setLocal(next)
      health = { ...health, state: 'ready', lastSuccessfulInteractionAt: nowIso() }
    }
    const sendCommand = async (command: CommandEnvelope): Promise<CommandResult> => {
      const at = nowIso()
      const refuse = (code: string, reason: string): CommandResult => ({ ok: false, commandId: command.id, rejectedAt: at, reason, code })
      if (command.kind !== setLoopSetPointCommandId) return refuse('unknown-command', `unknown petroleum command ${command.kind}`)
      try {
        advance(runClock.reader.read().currentTime)
      } catch (error) {
        fail('advance', error)
        return refuse('kernel-advance-failed', error instanceof Error ? error.message : String(error))
      }
      const result = writeLoopSetPoint(field, command.payload, command.id)
      return result.ok ? { ok: true, commandId: command.id, acceptedAt: at } : refuse(result.reasonId, result.message)
    }
    const states = (objectId: string) => (field.subsystems.some(item => item.plantId === objectId) ? platformState(field, objectId, time) : undefined)
    const connection: PackRuntimeConnection = {
      getSnapshot: async () => ({ simulationRunId: config.simulationRunId, objects: [...objects.values()], capturedAt: nowIso() }),
      subscribe: handler => {
        handlers.add(handler)
        return () => { handlers.delete(handler) }
      },
      sendCommand,
      invokeQuery: async request => {
        if (health.state === 'degraded') throw new Error(`Petroleum runtime is degraded: ${health.lastFailure?.message}`)
        if (request.capabilityId === platformStateQueryId) return answerPlatformState(field, time, request.input)
        if (request.capabilityId === streamFlowsQueryId) return answerStreamFlows(field, time, request.input)
        if (request.capabilityId === petroleumObservationDeclarations.capability.id) return petroleumObservationDeclarations.answer(request.input, states)
        if (request.capabilityId === petroleumObservationRead.capability.id) return petroleumObservationRead.answer(request.input, states)
        throw new Error(`Unknown petroleum query: ${request.capabilityId}`)
      },
      observeCommittedEvents: async events => {
        for (const event of events) {
          if (event.type === 'object.deleted' && objects.has(event.objectId)) throw refusal('platform-deleted', `platform ${event.objectId} was deleted while its kernel subsystem runs`)
          if (event.type !== 'object.upserted' || event.object.packId !== petroleumPackId) continue
          const previous = objects.get(event.object.id)
          if (previous === undefined) throw refusal('platform-placed', `platform ${event.object.id} was placed during the Run; the kernel field is built at connect`)
          if (previous.revision >= event.object.revision) continue
          const next = platformDataOf(event.object)
          if (configurationOf(data.get(event.object.id)!) !== configurationOf(next)) {
            throw refusal('platform-configuration-changed', `platform ${event.object.id} changed its definition, template, fluid, operating point, process or ports during the Run; that needs a new Scenario Revision`)
          }
          objects.set(event.object.id, event.object)
          data.set(event.object.id, next)
        }
      },
      validateObjectDeletion: objectId => {
        if (objects.has(objectId)) throw refusal('platform-deleted', `platform ${objectId} cannot be deleted during a Run: its kernel subsystem is built at connect`)
      },
      validateClock: async next => {
        if (time.toKernel(next.currentTime) < kernelSeconds()) throw new Error(`unsupported: the petroleum kernel cannot move back in time to ${next.currentTime}`)
      },
      setClock: async next => { moveTo(next) },
      advanceTo: async next => { moveTo(next) },
      checkpoint: save,
      health: () => [health],
      close: async () => {
        clearInterval(interval)
        handlers.clear()
        await save()
      },
    }
    return connection
  },
})
