// The petroleum Pack Runtime (weather-pack pattern): on connect it reads the Run's platform objects, builds the kernel
// field from them at the scenario's fidelity (or restores an F0 or a connected F2 field from the Run's checkpoint; an F1
// checkpoint is parked, RC-40), advances it with the Run clock, emits alarm transitions as interaction signals and answers the
// command, query and observation Capabilities.
// AR-11 V6 (LB-19): World's runtime protocol gives an adapter no way to pause the Run, so on a validity event the
// kernel stops advancing, publishes it as a signal with its reason id and refuses commands with that id.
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
import { connectedFieldAt, runPointOf } from '../kernel/case/rc47.ts'
import { healthyArming } from '../kernel/logic/safety-node.ts'
import type { ConnectedField, F2FieldEvent, Field } from '../kernel/network/field.ts'
import type { PetroleumRefusalId } from '../kernel/network/subsystem.ts'
import { loadPropertyTable } from '../kernel/properties/table-reader.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { petroleumObservationDeclarations } from '../observation/declarations.ts'
import { petroleumObservationRead } from '../observation/read.ts'
import { fieldConnectionOf, petroleumObjectData, type ConnectionPackData } from '../scenario/connections.ts'
import { petroleumConfigSchema, petroleumPackId, platformPackDataSchema, type PlatformPackData } from '../scenario/model.ts'
import { createCheckpointStore } from './checkpoint.ts'
import { MS_PER_S, runClockFor, runTimeMapping } from './clock.ts'
import { petroleumCommandCapabilities, petroleumWrites } from './commands.ts'
import { fieldClosureQueryId, petroleumRuntimeId, petroleumRuntimeVersion, platformStateQueryId, streamFlowsQueryId } from './ids.ts'
import { alarmSignal, edgeSignal, loadJumpSignal, validitySignal, waiverSignal, warningSignal } from './projection.ts'
import { answerFieldClosure, answerPlatformState, answerStreamFlows, fieldClosureCapability, platformState, platformStateCapability, streamFlowsCapability } from './queries.ts'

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
const configurationOf = ({ definition, template, fluidId, operatingPoint, ports, process, parameters, overpressureProtection, tagPrefix }: PlatformPackData): string =>
  JSON.stringify({ definition, template, fluidId, operatingPoint, ports, process, parameters, overpressureProtection, tagPrefix })

/** World's runtime protocol for the petroleum kernel: commands enter only through the validated write path. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const createPetroleumPackRuntimeAdapter = (
  /** The field builders; a test passes a double (an advance that raises a validity event; a connected field). */
  options: { readonly buildField?: typeof fieldFromPlatforms; readonly buildConnectedField?: typeof connectedFieldAt } = {},
): PackRuntimeAdapter => ({
  id: petroleumRuntimeId,
  version: petroleumRuntimeVersion,
  packId: petroleumPackId,
  clock: 'simulation',
  capabilities: [...petroleumCommandCapabilities, platformStateCapability, streamFlowsCapability, fieldClosureCapability, petroleumObservationDeclarations.capability, petroleumObservationRead.capability],
  connect: async config => {
    const objects = new Map<string, OperationalObject>()
    const data = new Map<string, PlatformPackData>()
    const links = new Map<string, ConnectionPackData>() // LB-01: connection objects, told apart by the scenario's discriminator
    for (const object of config.initialObjects ?? config.scenario.initialObjects) {
      if (object.packId !== petroleumPackId) continue
      objects.set(object.id, object)
      const entry = petroleumObjectData(object.packData)
      if (entry.kind === 'connection') links.set(object.id, entry.data)
      else data.set(object.id, platformDataOf(object))
    }
    const store = createCheckpointStore(config.runtimeStateStore)
    const restored = await store.load([...objects.keys()])
    if (config.initialObjects && config.runtimeStateStore && !restored) {
      throw new Error('Petroleum kernel checkpoint is missing. Create a new run; the kernel state of this one cannot be reconstructed.')
    }
    if (config.scenario.runtimeConfig === undefined) throw new Error('petroleum: the runtime hub passed no runtime config (LB-18)')
    const { alarmIds, fidelity, shutdownLogic, separation, blowdown } = petroleumConfigSchema.parse(config.scenario.runtimeConfig)
    const platforms = [...data].map(([plantId, { process, ports }]) => ({ plantId, process, ports }))
    // LB-20: at F0 the K set is read at assembly, so a start outside the table is refused with the event's reason id.
    let field: Field | ConnectedField // S2: connection items build the connected field at F2 as case-RC-47 does
    const connected = () => {
      const connections = [...links.values()].map(fieldConnectionOf), input = { platforms, connections, alarmIds, pointId: runPointOf([...data.values()].map(p => p.parameters)) }, build = options.buildConnectedField ?? connectedFieldAt
      const { field: built } = shutdownLogic === true ? build(input, { connections, mpPressureHeld: true, ...(separation === undefined ? {} : { separation: { mpSeparator: separation, ...(blowdown === undefined ? {} : { blowdown }) } }) }) : build(input)
      if (shutdownLogic === true && !restored) built.arm(healthyArming())
      return built
    }
    try { field = links.size > 0 ? connected() : (options.buildField ?? fieldFromPlatforms)(platforms, { alarmIds, fidelity, propertyTable: loadPropertyTable(), start: restored === null || restored.kind !== 'petroleum.field-checkpoint' ? undefined : restored }) }
    catch (error) { throw error instanceof ValidityEvent ? refusal(error.reasonId, error.message) : error }
    // A connected field is built and started as new, then put at the saved instant (the start takes as long as a new Run's).
    if ('restore' in field) {
      if (restored?.kind === 'petroleum.field-checkpoint') throw new Error('Petroleum kernel checkpoint is of an unconnected field, but the Run connects its platforms. Create a new run.')
      if (restored) field.restore(restored)
    } else if (restored && restored.kind !== 'petroleum.field-checkpoint') throw new Error('Petroleum kernel checkpoint is of a connected field, but the Run holds no connection. Create a new run.')
    // The adapter is one subscriber of the field's events; it emits those of each advance after it.
    const pending: F2FieldEvent[] = [] // an F2 `unsupported` stop rethrows on advance: the Run degrades naming its unit
    field.subscribe(event => { pending.push(event) })
    const time = runTimeMapping(config.scenario.world.startsAt)
    // LB-21, SE-01: a fresh Run journals every waived refusal and every field-check warning with its first emission (no handler listens at connect).
    // A restored one journals each value a part of another version found otherwise from the same mass (SL-227).
    const starting = restored ? ('loadJumps' in field ? field.loadJumps() : []).map(jump => loadJumpSignal(config.simulationRunId, time, field.time_s(), jump)) : [...[...data.values()].flatMap(p => p.fieldCheck.waived.map(w => waiverSignal(config.simulationRunId, time.toRun(0), w))), ...[...links.values()].flatMap(l => l.fieldCheck.warnings.map(w => warningSignal(config.simulationRunId, time.toRun(0), w)))]
    /** The validity event that stopped the kernel's step (AR-11 V6); from then on the kernel does not advance. */
    let stopped: ValidityEvent | undefined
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
      if (stopped !== undefined) return
      try { field.advance(to_s) } catch (error) {
        if (!(error instanceof ValidityEvent)) throw error
        stopped = error
      }
      // The kernel's own validity field event is published once, below, from the event it raised.
      emit([
        ...starting.splice(0),
        ...pending.splice(0).flatMap(event => event.kind === 'warning' ? [edgeSignal(config.simulationRunId, time, event)] : event.kind !== 'alarm' ? []
          : [alarmSignal({ simulationRunId: config.simulationRunId, plantId: event.plantId, locationId: data.get(event.plantId)!.controlLocation.inCommand, transition: event.transition, time })]),
        ...(stopped === undefined ? [] : [validitySignal(config.simulationRunId, time, stopped, kernelSeconds())]),
      ])
    }
    // A fresh kernel is saved before the Run can become restorable; later saves are the Run's checkpoints. An F1 field
    // has no checkpoint (RC-40): World asks at every maximum-pace stop, so it saves none, and a restore or copy of the
    // Run finds none and is refused.
    const save = async (): Promise<void> => { if (field.fidelity !== 'F1') await store.save(field, [...objects.keys()]) }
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
      const refuse = (code: PetroleumRefusalId, reason: string): CommandResult => ({ ok: false, commandId: command.id, rejectedAt: at, reason, code })
      const write = petroleumWrites[command.kind]
      if (write === undefined) return refuse('unknown-command', `unknown petroleum command ${command.kind}`)
      try {
        advance(runClock.reader.read().currentTime)
      } catch (error) {
        fail('advance', error)
        return refuse('kernel-advance-failed', error instanceof Error ? error.message : String(error))
      }
      if (stopped !== undefined) return refuse(stopped.reasonId, `the petroleum kernel stopped at a validity event: ${stopped.message}`)
      const result = write(field, command.payload, command.id)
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
        if (request.capabilityId === fieldClosureQueryId) return answerFieldClosure(field, time)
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
