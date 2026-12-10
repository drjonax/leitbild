import type { ProcessPlantDefinition } from '../config.ts'
import { resolveLd01UnitArtifact } from '../engine/artifact.ts'
import { connectNativeProcessPlantEngine, ld01GridExchangeS, type NativeEngineFailure, type NativeProcessPlantEngine } from '../engine/native-engine.ts'
import { runsOnNativeEngine } from '../engine/port.ts'
import { compileProcessPlants, type CompiledProcessPlant } from '../plant-compiler.ts'
import { restoredNativeCheckpointFor, restoredRuntimeCheckpointFor, restoredRuntimeStateEntryFor, type ProcessPlantRuntimeState, type ProcessPlantRuntimeStateEntry } from './runtime-state.ts'

// A Run's Plants as its connect finds them: compiled, each LD-01 Plant with its native engine connected. A
// fresh Run with an LD-01 Plant the engine cannot serve is refused (its creation refused it already). A restored
// Run's LD-01 Plant whose engine is unavailable (no artifact here, another artifact, a refused RESTORE) connects
// as "engine unavailable": it keeps its saved state unchanged, and nothing runs in its place.

export interface UnavailableProcessPlant {
  readonly reason: string
  /** Its state as last saved, kept unchanged and saved again with the Run's, for a later restore. */
  readonly retained?: ProcessPlantRuntimeStateEntry
}

export interface ConnectedProcessPlants {
  readonly compiled: ReadonlyArray<CompiledProcessPlant>
  readonly nativeEngines: Map<string, NativeProcessPlantEngine>
  readonly unavailable: Map<string, UnavailableProcessPlant>
}

/**
 * A restored Run whose TS Plant was saved under another model identity (component library programme, step 8: the
 * digest's sorted keys, or any changed model or library default) is refused whole, before any engine starts or any
 * slot is read: the saved values belong to another variable table, and there is no migration (AGENTS.md). The
 * refusal carries simulation_run_failed, so the Run is answered as failed (409) with this message. The adapter's
 * refuseRestore asks it before any Pack of the Run connects, so no file of the Run is written; connect asks again.
 */
export const refuseCheckpointsOfAnotherModel = (compiled: ReadonlyArray<CompiledProcessPlant>, runtimeState: ProcessPlantRuntimeState | null): void => {
  const changed = compiled.flatMap(plant => {
    if (runsOnNativeEngine(plant.modelRef)) return []
    const saved = restoredRuntimeCheckpointFor(runtimeState, plant.id)
    return saved === undefined || saved.modelDigest === plant.modelDigest ? [] : [`${plant.id} (saved ${saved.modelDigest.slice(0, 12)}, now ${plant.modelDigest.slice(0, 12)})`]
  })
  if (changed.length === 0) return
  throw Object.assign(new Error(`This Run was saved with an earlier plant model and cannot be restored: ${changed.join(', ')}. Saved plant Runs are not converted to a new model. Start a fresh Run.`), { code: 'simulation_run_failed' })
}

export const connectProcessPlants = async (config: {
  readonly definitions: ReadonlyArray<ProcessPlantDefinition>
  readonly runtimeState: ProcessPlantRuntimeState | null
  readonly onEngineFailure: (plantId: string, failure: NativeEngineFailure) => void
  /** The Plants a Scenario's Electrical Connection joins to a Grid: only they exchange with one (R4-GRID). */
  readonly gridConnectedPlantIds: ReadonlySet<string>
}): Promise<ConnectedProcessPlants> => {
  const restoring = config.runtimeState !== null
  const unavailable = new Map<string, UnavailableProcessPlant>()
  const unavailableAs = (plantId: string, reason: string): void => {
    const retained = restoredRuntimeStateEntryFor(config.runtimeState, plantId)
    unavailable.set(plantId, { reason: `LD-01 engine unavailable: ${reason}`, ...(retained === undefined ? {} : { retained }) })
  }
  const native = config.definitions.filter(definition => runsOnNativeEngine(definition.model.ref))
  const artifact = native.length === 0 ? null : resolveLd01UnitArtifact()
  if (artifact !== null && !artifact.ok) {
    if (!restoring) throw new Error(`an LD-01 Plant is refused: ${artifact.reason}`)
    for (const definition of native) unavailableAs(definition.id, artifact.reason)
  }
  const compiled = compileProcessPlants(config.definitions.filter(definition => !unavailable.has(definition.id)))
  refuseCheckpointsOfAnotherModel(compiled, config.runtimeState)
  const nativeEngines = new Map<string, NativeProcessPlantEngine>()
  if (artifact === null || !artifact.ok) return { compiled: compiled, nativeEngines, unavailable }
  const connecting = compiled.filter(plant => runsOnNativeEngine(plant.modelRef))
  const settled = await Promise.allSettled(connecting.map(async plant => {
    const restored = restoredNativeCheckpointFor(config.runtimeState, plant.id)
    return await connectNativeProcessPlantEngine({
      plant,
      tagMap: artifact.artifact.tagMap,
      load: artifact.artifact.load,
      gridExchangeS: config.gridConnectedPlantIds.has(plant.id) ? ld01GridExchangeS : null,
      artifactSha256: artifact.artifact.manifestSha256,
      command: [artifact.artifact.binary],
      ...(restored === undefined ? {} : { restored }),
      onFailure: failure => { config.onEngineFailure(plant.id, failure) },
    })
  }))
  const refused: string[] = []
  for (const [index, outcome] of settled.entries()) {
    const plant = connecting[index]!
    if (outcome.status === 'fulfilled') nativeEngines.set(plant.id, outcome.value)
    else if (restoring) unavailableAs(plant.id, outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason))
    else refused.push(outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason))
  }
  if (refused.length > 0) {
    await Promise.allSettled([...nativeEngines.values()].map(engine => engine.close()))
    throw new Error(`an LD-01 Plant is refused: ${refused.join('; ')}`)
  }
  return { compiled: compiled.filter(plant => !unavailable.has(plant.id)), nativeEngines, unavailable }
}
