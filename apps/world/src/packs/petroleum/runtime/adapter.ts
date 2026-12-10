// The petroleum Pack Runtime (weather-pack pattern): on connect it reads the Run's platform objects, builds the L0
// kernel field from them (or restores it from the Run's checkpoint), advances it with the Run clock, emits alarm
// transitions as interaction signals and answers the skeleton's command, query and observation Capabilities.
import type { CommandEnvelope, CommandResult, IsoTimestamp, OperationalObject, SimulationClockState } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import type {
  PackRuntimeAdapter,
  PackRuntimeConnection,
  PackRuntimeEvent,
  PackRuntimeEventHandler,
  PackRuntimeHealth,
} from '../../../simulation/protocol.ts'
import { fieldFromPlatforms, type PlatformInstance } from '../kernel/case/field.ts'
import { logicInputsAtPin } from '../kernel/logic/inputs.ts'
import { petroleumObservationDeclarations } from '../observation/declarations.ts'
import { petroleumObservationRead } from '../observation/read.ts'
import { petroleumConfigSchema, petroleumPackId, type PlatformPackData } from '../scenario/model.ts'
import { runClockFor, runTimeMapping } from './clock.ts'
import { setLoopSetPointCapability, writeLoopSetPoint } from './commands.ts'
import { petroleumRuntimeId, petroleumRuntimeVersion, platformStateQueryId, setLoopSetPointCommandId } from './ids.ts'
import { assertCheckpointCovers, createFieldJournal } from './journal.ts'
import { alarmSignal, platformCatalogue, platformDataOf, platformState, type PlatformCatalogue } from './projection.ts'
import { answerPlatformState, platformStateCapability } from './queries.ts'

// numeric: wall milliseconds between checkpoint saves while the Run plays (the weather pack's cadence); not a plant value.
const SAVE_INTERVAL_MS = 10_000
// numeric: milliseconds per second, to tick the wall-paced clock once per control-node scan.
const MS_PER_S = 1000

const instanceOf = (object: OperationalObject, data: PlatformPackData): PlatformInstance => ({ plantId: object.id, process: data.process, ports: data.ports })
const sameInstance = (left: PlatformPackData, right: PlatformPackData): boolean =>
  left.process === right.process && JSON.stringify(left.ports) === JSON.stringify(right.ports)

export const createPetroleumPackRuntimeAdapter = (): PackRuntimeAdapter => ({
  id: petroleumRuntimeId,
  version: petroleumRuntimeVersion,
  packId: petroleumPackId,
  clock: 'simulation',
  capabilities: [setLoopSetPointCapability, platformStateCapability, petroleumObservationDeclarations.capability, petroleumObservationRead.capability],
  connect: async config => {
    const objects = new Map<string, OperationalObject>()
    const data = new Map<string, PlatformPackData>()
    for (const object of config.initialObjects ?? config.scenario.initialObjects) {
      if (object.packId !== petroleumPackId) continue
      objects.set(object.id, object)
      data.set(object.id, platformDataOf(object))
    }
    const journal = createFieldJournal(config.runtimeStateStore)
    const restored = await journal.load()
    if (config.initialObjects && config.runtimeStateStore && !restored) {
      throw new Error('Petroleum kernel checkpoint is missing. Create a new run; the kernel state of this one cannot be reconstructed.')
    }
    if (restored) assertCheckpointCovers(restored, [...objects.keys()])
    const { alarmIds } = petroleumConfigSchema.parse(config.scenario.runtimeConfig ?? {})
    const field = fieldFromPlatforms([...objects.values()].map(object => instanceOf(object, data.get(object.id)!)), {
      alarmIds,
      checkpoints: restored?.subsystems,
    })
    const catalogues = new Map<string, PlatformCatalogue>([...data].map(([id, platform]) => [id, platformCatalogue(platform.process, alarmIds)]))
    const time = runTimeMapping(config.scenario.world.startsAt)
    const kernelSeconds = (): number => field.subsystems[0]?.truth().time_s ?? time.toKernel(config.scenario.world.startsAt)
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
      emit(field.subsystems.flatMap(subsystem => subsystem.drainTransitions().map(transition => alarmSignal({
        simulationRunId: config.simulationRunId,
        plantId: subsystem.plantId,
        locationId: data.get(subsystem.plantId)!.controlLocation.inCommand,
        transition,
        time,
      }))))
    }
    const save = async (): Promise<void> => {
      await journal.save(field)
      lastSaved = Date.now()
    }
    let lastSaved = 0
    // A fresh kernel is saved before the Run can become restorable.
    if (!restored) await save()
    const tick = (): void => {
      if (clock.paused || health.state === 'degraded') return
      try {
        advance(runClock.reader.read().currentTime)
        if (Date.now() - lastSaved >= SAVE_INTERVAL_MS) void save().catch(error => fail('checkpoint', error))
      } catch (error) {
        fail('advance', error)
      }
    }
    const interval = setInterval(tick, logicInputsAtPin().controlNodeScanPeriod_s * MS_PER_S)
    const moveTo = (next: SimulationClockState): void => {
      advance(next.currentTime)
      clock = next
      runClock.setLocal(next)
      health = { ...health, state: 'ready', lastSuccessfulInteractionAt: nowIso() }
    }
    const sendCommand = async (command: CommandEnvelope): Promise<CommandResult> => {
      const at = nowIso()
      const refuse = (reason: string): CommandResult => ({ ok: false, commandId: command.id, rejectedAt: at, reason })
      if (command.kind !== setLoopSetPointCommandId) return refuse(`unknown petroleum command ${command.kind}`)
      try {
        advance(runClock.reader.read().currentTime)
      } catch (error) {
        fail('advance', error)
        return refuse(error instanceof Error ? error.message : String(error))
      }
      const result = writeLoopSetPoint(field, command.payload)
      return result.ok ? { ok: true, commandId: command.id, acceptedAt: at } : refuse(result.reason)
    }
    const states = (objectId: string) => {
      const catalogue = catalogues.get(objectId)
      const subsystem = field.subsystems.find(item => item.plantId === objectId)
      return catalogue === undefined || subsystem === undefined ? undefined : platformState(subsystem, catalogue, time)
    }
    const connection: PackRuntimeConnection = {
      getSnapshot: async () => ({ simulationRunId: config.simulationRunId, objects: [...objects.values()], capturedAt: nowIso() }),
      subscribe: handler => {
        handlers.add(handler)
        return () => { handlers.delete(handler) }
      },
      sendCommand,
      invokeQuery: async request => {
        if (health.state === 'degraded') throw new Error(`Petroleum runtime is degraded: ${health.lastFailure?.message}`)
        if (request.capabilityId === platformStateQueryId) return answerPlatformState(field, catalogues, time, request.input)
        if (request.capabilityId === petroleumObservationDeclarations.capability.id) return petroleumObservationDeclarations.answer(request.input, states)
        if (request.capabilityId === petroleumObservationRead.capability.id) return petroleumObservationRead.answer(request.input, states)
        throw new Error(`Unknown petroleum query: ${request.capabilityId}`)
      },
      observeCommittedEvents: async events => {
        for (const event of events) {
          if (event.type === 'object.deleted' && objects.has(event.objectId)) throw new Error(`unsupported: platform ${event.objectId} was deleted while its kernel subsystem runs`)
          if (event.type !== 'object.upserted' || event.object.packId !== petroleumPackId) continue
          const previous = objects.get(event.object.id)
          if (previous === undefined) throw new Error(`unsupported: platform ${event.object.id} was placed during the Run; the kernel field is built at connect`)
          if (previous.revision >= event.object.revision) continue
          const next = platformDataOf(event.object)
          if (!sameInstance(data.get(event.object.id)!, next)) throw new Error(`unsupported: platform ${event.object.id} changed its process or ports during the Run`)
          objects.set(event.object.id, event.object)
          data.set(event.object.id, next)
        }
      },
      validateObjectDeletion: objectId => {
        if (objects.has(objectId)) throw new Error(`Platform ${objectId} cannot be deleted during a Run: its kernel subsystem is built at connect`)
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
