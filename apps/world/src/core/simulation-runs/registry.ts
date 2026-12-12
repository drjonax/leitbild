import { semanticVersionSchema,workspaceResourceReferenceSchema,type WorkspaceId } from '@leitbild/contracts'
import { createOperationScope, createStorageBudget, type StorageBudget } from '@leitbild/module-runtime'
import { createCaptureAdmission } from '../../features/historian/capture-admission.ts'
import { readDashboards, writeDashboards, type DashboardFile } from '../../features/displays/dashboards/store.ts'
import { lstat,mkdir,readdir,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z,ZodError } from 'zod'
import { openRunHistorian, recordedHistoryOf } from '../../features/historian/store.ts'
import { createProcedureSourceService,type ProcedureSourceService } from '../../features/procedures/source.ts'
import { capabilityJsonSchema, isPublicCapability } from '../../simulation/capabilities.ts'
import { worldCoreCapabilities } from '../../simulation/core-capabilities.ts'
import type { PackRuntimeAdapter, PackWorkspaceCapability } from '../../simulation/protocol.ts'
import { createRuntimeHub } from '../../simulation/runtime-hub.ts'
import type { CompiledScenario,IsoTimestamp,RunRoles,SimulationClockState,SimulationRunEvent,SimulationRunId } from '../model/index.ts'
import {
  newSimulationRunId,
  pausedClock,
  runRolesOf,
} from '../model/index.ts'
import { createSimulationClock,nowIso,pausedAsShown } from '../model/time.ts'
import { createPlanningSourceEpoch, readPlanningSourceEpoch } from './planning-source-epoch.ts'
import { scenarioPreviewFor,type ScenarioPreview } from '../scenarios/authoring-preview.ts'
import type { ScenarioAuthoringCatalog } from '../scenarios/authoring.ts'
import type { ScenarioDefinition } from '../scenarios/definition.ts'
import { createLocalScenarioLibrary,type ScenarioLibrary,type ScenarioRecord,type ScenarioRevision,type ScenarioRevisionId } from '../scenarios/library.ts'
import type { ResolvedScenarioRuntime, ScenarioRuntimeResolver } from '../scenarios/runtime-resolver.ts'
import { worldWorkspacePaths } from '../workspaces/paths.ts'
import { compiledScenarioDigest,createCompiledScenarioStore } from './compiled-scenario-store.ts'
import { readRunDisplayName,runDisplayNameSchema,writeRunDisplayName } from './display-name.ts'
import { createJsonlEventLog } from './event-log.ts'
import {
  createSimulationRunManifestStore,
  scenarioRevisionIdFromManifest,
  simulationRunManifestSchema,
  type SimulationRunManifest,
} from './manifest.ts'
import type { SimulationRunRuntimeMetricsSnapshot } from './runtime-metrics.ts'
import { defaultSimulationRunRuntimePolicy } from './runtime-persistence-policy.ts'
import { createJsonRuntimeStateStore } from './runtime-state-store.ts'
import { listStoredSimulationRunIds } from './stored-runs.ts'
import { createExecutionStore } from './execution-store.ts'
import { accelerationStateSchema,executionAdvanceInputSchema,executionCheckpointWallIntervalMs,executionSetInputSchema,runCopyInputSchema,runExecutionStateSchema,type AccelerationState,type AdvanceCompletion,type ExecutionSetInput,type RunCopyOrigin,type RunExecutionState,type RunPace,type RunPlayback } from './execution.ts'
import type { SimulationRunCapabilities } from './runtime.ts'
import { createSimulationRunRuntime,type ActiveSimulationCapability,type SimulationRunRuntime } from './runtime.ts'
import { assertSimulationRunRecoveryNotRequired,createSimulationRunSnapshotStore } from './snapshot-store.ts'
import { createSimulationRunStateStore } from './state-store.ts'
import { createKeyedOperations } from '../storage/keyed-operations.ts'
import { readGuideAttempt, type GuideFile } from '../guides/store.ts'
import { guideAttemptIdSchema, guideAttemptSchema } from '../guides/attempt.ts'
import { createPresentationDelivery, type PresentationDelivery } from '../guides/presentation.ts'
import type { GuidePromptEvidenceReader } from '../guides/prompt-evidence.ts'
import { writeAtomic } from '../storage/atomic-write.ts'
import type { RunContinuationSeed } from './execution.ts'
import type { PackRuntimeQuery } from '../../simulation/protocol.ts'
import { createEngineeringService, type EngineeringService } from '../engineering/service.ts'
import { isExternalRunId, lastWrittenMs, sharedScreensOtherScenario, sharedScreensRealtimeOnly, type SharedScreensPolicy } from './shared-screens.ts'

const maxRestoredEventHistoryBytes = 8 * 1024 * 1024

export type SimulationRunLeaseKind = 'realtime' | 'api' | 'background' | 'maximum-pace'

export interface SimulationRunLeaseSummary {
  readonly simulationRunId: SimulationRunId
  readonly leaseCount: number
  readonly leasesByKind: Readonly<Record<SimulationRunLeaseKind, number>>
}

export interface SimulationRunSummary {
  readonly id: SimulationRunId
  readonly name: string | null
  readonly title: string
  readonly scenarioId: string | null
  readonly scenarioTitle: string | null
  readonly scenarioRevisionId: string | null
  readonly createdAt: string | null
  readonly loaded: boolean
  // Of a loaded Run, live; of another, where it stood when last closed, or as its stored snapshot was first read.
  readonly snapshotSeq: number | null
  readonly objectCount: number | null
  readonly clock: SimulationClockState | null
  readonly activeCapabilityIds: ReadonlyArray<string>
  readonly origin: RunCopyOrigin | null
  /** The roles the Run declares; null in open mode or when unreadable. */
  readonly roles: RunRoles | null
  readonly loadError?: string
}

/** What a summary says of a Run's snapshot. */
export type StandingRun = Pick<SimulationRunSummary, 'snapshotSeq' | 'objectCount' | 'clock'>

const standingOf = (snapshot: { readonly seq: number; readonly objects: ReadonlyArray<unknown>; readonly clock?: SimulationClockState }): StandingRun =>
  ({ snapshotSeq: snapshot.seq, objectCount: snapshot.objects.length, clock: snapshot.clock ?? null })

/**
 * A Run as /health/details reports it, without reading its files: its snapshot's facts from memory (a loaded Run's, or
 * where a Run not loaded stands, when known), and the size of its stored snapshot (null before the first is written).
 */
export type SimulationRunHealth = { readonly id: SimulationRunId; readonly loaded: boolean; readonly snapshotBytes: number | null } & Partial<StandingRun>

export interface SimulationRunRegistryStatus {
  readonly dataDir: string
  readonly storage: {
    readonly totalBytes: number
    readonly fileCount: number
    readonly directoryCount: number
  }
  readonly simulationRuns: ReadonlyArray<SimulationRunHealth>
  readonly loadedRuntimeMetrics: ReadonlyArray<SimulationRunRuntimeMetricsSnapshot>
  readonly leases: ReadonlyArray<SimulationRunLeaseSummary>
}

/** The Runs a Workspace holds in memory now, and which of them advance. */
export interface SimulationRunRegistryActivity {
  readonly loadedRunIds: ReadonlyArray<SimulationRunId>
  /** Loaded Runs whose clock plays, or that a maximum-pace job is still advancing. */
  readonly advancingRunIds: ReadonlyArray<SimulationRunId>
}

/** Arms one idle-close countdown and returns its disarm; the countdown's close settles when the Run is closed or kept. */
export type IdleRuntimeCloseTimer = (closeIfIdle: () => Promise<void>, delayMs: number) => () => void

const wallClockIdleRuntimeCloseTimer: IdleRuntimeCloseTimer = (closeIfIdle, delayMs) => {
  const timer = setTimeout(() => { void closeIfIdle() }, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

interface MaximumPaceController {
  stopRequested: boolean
  destination: { playback: RunPlayback; pace: RunPace }
  preserveAcceleration: boolean
  readonly done: Promise<void>
}

interface CreateSimulationRun {
  readonly scenarioId: string
  readonly scenarioRevisionId?: ScenarioRevisionId
  readonly autoPlay?: boolean
}

/** What `ensure` asks for: an external Run of this Scenario revision, playing. */
export interface EnsureSimulationRun {
  readonly scenarioId: string
  readonly scenarioRevisionId: ScenarioRevisionId
}

/** How `ensure` found the Run: loaded already, loaded from disk, made fresh, or made fresh in place of a failed one. */
export type EnsuredSimulationRunState = 'existing' | 'loaded' | 'created' | 'recreated'

export interface SimulationRunRegistry {
  readonly workspaceId: WorkspaceId
  readonly engineering: EngineeringService
  readonly sourceEpoch: (id: SimulationRunId) => Promise<string | null>
  readonly captureContinuation: (id: SimulationRunId, reads: ReadonlyArray<PackRuntimeQuery>) => Promise<RunContinuationSeed>
  /** Used by the private worker registry only, rooted outside public Run storage. */
  readonly restoreContinuation: (seed: RunContinuationSeed) => Promise<SimulationRunRuntime>
  readonly scenarioAuthoringCatalog: ScenarioAuthoringCatalog
  readonly installedCapabilities: ReadonlyArray<ActiveSimulationCapability>
  readonly workspaceCapabilities: ReadonlyArray<PackWorkspaceCapability>
  readonly create: (config: CreateSimulationRun) => Promise<SimulationRunRuntime>
  /**
   * The external Run with this id, ready to join (only where the registry has
   * a shared-screens policy): a loaded one is kept, one on disk is loaded, a
   * failed one of this Scenario is deleted and made fresh, a missing one is
   * created with this id, playing. One of another Scenario is refused
   * (shared_screens_other_scenario), never replaced. Answers once the Run is registered,
   * before it has finished starting; a join waits for it. Concurrent ensures
   * of one id give one Run.
   */
  readonly ensure: (id: SimulationRunId, request: EnsureSimulationRun) => Promise<EnsuredSimulationRunState>
  /** Deletes stored external Runs not written for the policy's lifetime and not watched now; returns their ids. */
  readonly sweepExternalRuns: (now: number) => Promise<ReadonlyArray<SimulationRunId>>
  readonly copy: (sourceId: SimulationRunId, input: { readonly name?: string }) => Promise<SimulationRunRuntime>
  /** Whether this loaded Run advances, including a running maximum-pace job over its paused realtime clock. */
  readonly isAdvancing: (id: SimulationRunId) => boolean
  readonly executionStatus: (id: SimulationRunId) => Promise<RunExecutionState>
  readonly executionOverview: (id: SimulationRunId) => Promise<RunExecutionState>
  readonly setExecution: (id: SimulationRunId, input: ExecutionSetInput) => Promise<RunExecutionState>
  /**
   * A screen holding roles joined the Run. A new Run that declares roles
   * starts paused, so its clock does not run while its players still choose
   * their roles; the first screen to join with roles starts it playing in
   * realtime. Once anyone set the Run's execution, or it played, a join
   * changes nothing. A start that fails leaves the Run waiting, so the next
   * join retries; after a World restart the Run waits for the Host's Play.
   */
  readonly screenJoined: (id: SimulationRunId) => Promise<void>
  /**
   * Shared screens: whether any screen of external Run `id` is in sight now (realtime `rest`). With none in sight for
   * `unwatchedHoldDelayMs` a playing clock holds, marked `unwatched`; with one in sight again a clock held so plays
   * on at once. A clock a person paused stays paused. Any other Run, a Leitbild operator's own, is never held.
   */
  readonly watching: (id: SimulationRunId, watched: boolean) => void
  readonly advanceExecution: (id: SimulationRunId, input: { readonly minutes: number; readonly onComplete?: AdvanceCompletion }) => Promise<RunExecutionState>
  readonly load: (id: SimulationRunId) => Promise<SimulationRunRuntime>
  readonly reset: (id: SimulationRunId) => Promise<SimulationRunRuntime>
  readonly delete: (id: SimulationRunId) => Promise<boolean>
  readonly rename: (id: SimulationRunId, name: string | null, expectedTitle: string) => Promise<SimulationRunSummary>
  /** The Run's stored dashboards (runs/<id>/dashboards.json): read when asked, never on load; a change is one step of the Run's lifecycle. */
  readonly dashboards: (id: SimulationRunId) => DashboardFile
  /** Participant progress is read by opaque attempt identity, never broadcast with the Run snapshot. */
  readonly guideFile: (id: SimulationRunId, attemptId: string) => GuideFile
  readonly presentation: PresentationDelivery
  readonly readGuidePromptEvidence: GuidePromptEvidenceReader
  readonly get: (id: SimulationRunId) => SimulationRunRuntime | undefined
  readonly list: () => ReadonlyArray<SimulationRunRuntime>
  readonly listKnown: () => Promise<ReadonlyArray<SimulationRunSummary>>
  readonly summary: (id: SimulationRunId) => Promise<SimulationRunSummary>
  /** The roles a Run declares, read from its pinned Compiled Scenario without loading it. */
  readonly runRoles: (id: SimulationRunId) => Promise<RunRoles | null>
  readonly status: () => Promise<SimulationRunRegistryStatus>
  /**
   * The loaded Runs and those advancing, read from memory alone: it loads no
   * Run, does no I/O and touches no lease or idle-close countdown.
   */
  readonly activity: () => SimulationRunRegistryActivity
  readonly acquireLease: (id: SimulationRunId, kind: SimulationRunLeaseKind) => () => void
  readonly setBackgroundExecution: (id: SimulationRunId, enabled: boolean) => Promise<SimulationRunLeaseSummary>
  readonly leaseSummary: (id: SimulationRunId) => SimulationRunLeaseSummary
  readonly listScenarios: () => Promise<ReadonlyArray<ScenarioRecord>>
  readonly currentScenario: (id: string) => Promise<ScenarioRevision | undefined>
  readonly createScenario: (source: ScenarioDefinition) => Promise<ScenarioRevision>
  readonly previewScenario: (source: ScenarioDefinition) => Promise<ScenarioPreview>
  readonly updateScenario: (source: ScenarioDefinition, expectedRevisionId: ScenarioRevisionId) => Promise<ScenarioRevision>
  readonly deleteScenario: (id: string, revisionId: ScenarioRevisionId) => Promise<boolean>
  readonly scenarioRevisionForRun: (id: SimulationRunId) => Promise<ScenarioRevision | undefined>
  readonly compileScenarioRevision: (revision: ScenarioRevision) => Promise<CompiledScenario>
  readonly compiledScenarioForRun: (id: SimulationRunId) => Promise<CompiledScenario>
  /** The Compiled Scenario a loaded Run started from, read without I/O; throws for a Run that is not loaded. */
  readonly loadedCompiledScenario: (id: SimulationRunId) => CompiledScenario
  readonly shutdown: () => Promise<void>
  readonly close: (id: SimulationRunId) => Promise<boolean>
  readonly isIdle: () => boolean
  /** The Workspace is closing: waits on its Runs end at once while its requests drain before shutdown. */
  readonly beginClose: () => void
  /** True from beginClose or shutdown on. */
  readonly closing: () => boolean
}

export const createSimulationRunRegistry = (config: {
  readonly dataDir: string
  readonly workspaceId: WorkspaceId
  readonly runtimeAdapters: ReadonlyArray<PackRuntimeAdapter>
  readonly workspaceCapabilities?: ReadonlyArray<PackWorkspaceCapability>
  readonly scenarioRuntimeResolver: ScenarioRuntimeResolver
  readonly scenarioDefinitions: ReadonlyArray<ScenarioDefinition>
  readonly compileScenarioDefinition: (source: unknown) => Promise<CompiledScenario>
  readonly scenarioAuthoringCatalog: ScenarioAuthoringCatalog
  readonly scenarioLibrary?: ScenarioLibrary
  readonly storageBudget?: StorageBudget
  readonly idleRuntimeCloseDelayMs?: number
  readonly idleRuntimeCloseTimer?: IdleRuntimeCloseTimer
  readonly procedureSourceService?: ProcedureSourceService
  readonly readGuidePromptEvidence?: GuidePromptEvidenceReader
  /** The reserved Workspace's policy (shared-screens.ts); absent everywhere else. */
  readonly sharedScreens?: SharedScreensPolicy
}): SimulationRunRegistry => {
  const simulationRuns = new Map<SimulationRunId, SimulationRunRuntime>()
  /**
   * New Runs that declare roles, paused until the first screen joins with roles
   * (`screenJoined`). The mark lives in this process: it survives an idle close
   * and reload, but after a World restart such a Run waits for the Host's Play.
   */
  const awaitingFirstScreen = new Set<SimulationRunId>()
  const loadedCompiledScenarios = new Map<SimulationRunId, CompiledScenario>()
  const lifecycle = createKeyedOperations<SimulationRunId>()
  const presentation = createPresentationDelivery()
  const runSubject = (id: SimulationRunId) => workspaceResourceReferenceSchema.parse({ workspaceId: config.workspaceId, moduleId: 'world', type: 'world.simulation-run', id })
  let shuttingDown = false
  let closeRequested = false
  const definitionOperations = createOperationScope('World scenario library')
  const procedureSourceService = config.procedureSourceService ?? createProcedureSourceService()
  const creatingSimulationRuns = new Map<SimulationRunId, Promise<SimulationRunRuntime>>()
  const leasesBySimulationRun = new Map<SimulationRunId, Map<string, SimulationRunLeaseKind>>()
  const backgroundReleases = new Map<SimulationRunId, () => void>()
  const maximumPaceJobs = new Map<SimulationRunId, MaximumPaceController>()
  const executionStates = new Map<SimulationRunId, RunExecutionState>()
  const executionOperations = createKeyedOperations<SimulationRunId>()
  const familyOperations = createKeyedOperations<SimulationRunId>()
  const idleRuntimeCloseDisarms = new Map<SimulationRunId, () => void>()
  // Shared screens: the external Runs out of sight, each with its pending hold (`watching`).
  const unwatchedHolds = new Map<SimulationRunId, () => void>()
  const ensureOperations = createKeyedOperations<SimulationRunId>()
  const idleRuntimeCloseDelayMs = config.idleRuntimeCloseDelayMs ?? defaultSimulationRunRuntimePolicy.idleRuntimeCloseDelayMs
  const armIdleRuntimeClose = config.idleRuntimeCloseTimer ?? wallClockIdleRuntimeCloseTimer
  let nextLeaseNumber = 0
  let engineering: EngineeringService | undefined
  const workspacePaths = worldWorkspacePaths(config.dataDir, config.workspaceId)
  const workspaceRoot = workspacePaths.root
  const storageBudget = config.storageBudget ?? createStorageBudget({ root: config.dataDir })
  const simulationRunRoot = workspacePaths.simulationRuns
  const scenarioLibrary = config.scenarioLibrary ?? createLocalScenarioLibrary({
    workspaceId: config.workspaceId,
    rootDir: workspacePaths.scenarios,
  })
  let scenarioLibraryReady: Promise<void> | null = null
  const compiledScenarios = new Map<ScenarioRevisionId, Promise<CompiledScenario>>()
  // A Run's Compiled Scenario is immutable, so its title and roles are pinned
  // once read, independent of later edits to the authored Definition.
  const pinnedScenarioFacts = new Map<string, { readonly title: string; readonly roles: RunRoles | null }>()
  // Where each Run not loaded now stands: as it was when last closed, or as its stored snapshot was first read. A summary
  // or execution read of such a Run answers from here, so a page polling it does not read its snapshot each time.
  const standingRuns = new Map<SimulationRunId, StandingRun>()
  const installedCapabilities: ReadonlyArray<ActiveSimulationCapability> = [
    ...worldCoreCapabilities.map(capability => ({ packId: 'world', runtimeId: 'world.core', capability })),
    ...config.runtimeAdapters.flatMap(adapter =>
      adapter.capabilities.map(capability => ({ packId: adapter.packId, runtimeId: adapter.id, capability }))),
  ]

  const compileValidatedDefinition = async (source: unknown): Promise<CompiledScenario> => {
    let compiled: CompiledScenario
    try { compiled = await config.compileScenarioDefinition(source) }
    catch (error) {
      if (error instanceof z.ZodError) throw error
      throw new z.ZodError([{ code: 'custom', path: [], message: error instanceof Error ? error.message : String(error) }])
    }
    const resolved = config.scenarioRuntimeResolver.resolve(compiled)
    const runtimeIds = new Set(resolved.runtimes.map(runtime => runtime.runtimeId))
    const available = new Map(installedCapabilities.filter(entry => entry.runtimeId === 'world.core' || runtimeIds.has(entry.runtimeId)).map(entry => [entry.capability.id, entry.capability]))
    for (const runtime of resolved.runtimes) {
      const adapter = config.runtimeAdapters.find(adapter => adapter.id === runtime.runtimeId)!
      for (const queryId of adapter.requiredQueries?.(resolved.runtimeConfigByRuntimeId[runtime.runtimeId]) ?? []) {
        if (available.get(queryId)?.kind !== 'query') throw new z.ZodError([{ code: 'custom', path: ['packs', runtime.packId, 'config'], message: `${runtime.packId} requires an active query provider: ${queryId}` }])
      }
    }
    for (const [index, cue] of (compiled.timeline?.cues ?? []).entries()) {
      for (const [actionIndex, action] of cue.actions.entries()) {
        if (action.type !== 'invoke_capability') continue
        const capability = available.get(action.capabilityId)
        const path = ['timeline', 'cues', index, 'actions', actionIndex]
        if (!capability || capability.kind !== 'command' || capability.schedulable !== true) {
          throw new z.ZodError([{ code: 'custom', path, message: `Capability ${action.capabilityId} is not an active schedulable command` }])
        }
        const input = capability.input.safeParse(action.input)
        if (!input.success) throw new z.ZodError(input.error.issues.map(issue => ({ ...issue, path: [...path, 'input', ...issue.path] })))
      }
    }
    return compiled
  }

  const capabilityIdsForRuntimeIds = (runtimeIds: ReadonlyArray<string>): ReadonlyArray<string> => {
    const activeRuntimeIds = new Set(runtimeIds)
    return [...new Set(installedCapabilities
      .filter(entry => isPublicCapability(entry.capability) && (entry.runtimeId === 'world.core' || activeRuntimeIds.has(entry.runtimeId)))
      .map(entry => entry.capability.id))].sort()
  }

  const ensureScenarioLibrary = (): Promise<void> => {
    scenarioLibraryReady ??= scenarioLibrary.seed(config.scenarioDefinitions.map(config.scenarioRuntimeResolver.publish))
    return scenarioLibraryReady
  }

  const compileRevision = (revision: ScenarioRevision): Promise<CompiledScenario> => {
    const existing = compiledScenarios.get(revision.id)
    if (existing) return existing
    const compiling = compileValidatedDefinition(revision.document)
    compiledScenarios.set(revision.id, compiling)
    // Revisions are immutable; keep only a small working set, not every edit forever.
    if (compiledScenarios.size > 32) compiledScenarios.delete(compiledScenarios.keys().next().value!)
    void compiling.catch(() => {
      if (compiledScenarios.get(revision.id) === compiling) compiledScenarios.delete(revision.id)
    })
    return compiling
  }

  const clearIdleRuntimeCloseTimer = (id: SimulationRunId): void => {
    const disarm = idleRuntimeCloseDisarms.get(id)
    if (!disarm) return
    disarm()
    idleRuntimeCloseDisarms.delete(id)
  }

  const leaseCountFor = (id: SimulationRunId): number =>
    leasesBySimulationRun.get(id)?.size ?? 0

  const leaseSummary = (id: SimulationRunId): SimulationRunLeaseSummary => {
    const leasesByKind: Record<SimulationRunLeaseKind, number> = {
      realtime: 0,
      api: 0,
      background: 0,
      'maximum-pace': 0,
    }
    const leases = leasesBySimulationRun.get(id)
    if (leases) for (const kind of leases.values()) leasesByKind[kind] += 1
    return { simulationRunId: id, leaseCount: leases?.size ?? 0, leasesByKind }
  }

  const scheduleIdleRuntimeCloseIfUnleased = (id: SimulationRunId): void => {
    clearIdleRuntimeCloseTimer(id)
    if (idleRuntimeCloseDelayMs < 0) return
    if (!simulationRuns.has(id)) return
    if (creatingSimulationRuns.has(id)) return
    if (leaseCountFor(id) > 0) return
    idleRuntimeCloseDisarms.set(id, armIdleRuntimeClose(async () => {
      idleRuntimeCloseDisarms.delete(id)
      if (leaseCountFor(id) > 0) return
      if (!simulationRuns.has(id)) return
      try {
        await lifecycle.run(id, async () => {
          if (leaseCountFor(id) === 0) await closeLoaded(id)
        })
      } catch (err) {
        console.error(`idle simulation run close failed for ${id}:`, err)
      }
    }, idleRuntimeCloseDelayMs))
  }

  const leaseSummaries = (): ReadonlyArray<SimulationRunLeaseSummary> =>
    [...leasesBySimulationRun.keys()]
      .map(leaseSummary)
      .sort((left, right) => left.simulationRunId.localeCompare(right.simulationRunId))

  const acquireLease = (id: SimulationRunId, kind: SimulationRunLeaseKind): (() => void) => {
    if (shuttingDown) throw new Error('Simulation Run registry is shutting down')
    clearIdleRuntimeCloseTimer(id)
    const leaseId = `${kind}:${++nextLeaseNumber}`
    const leases = leasesBySimulationRun.get(id) ?? new Map<string, SimulationRunLeaseKind>()
    leases.set(leaseId, kind)
    leasesBySimulationRun.set(id, leases)
    let released = false
    return () => {
      if (released) return
      released = true
      const current = leasesBySimulationRun.get(id)
      if (!current) return
      current.delete(leaseId)
      if (current.size === 0) leasesBySimulationRun.delete(id)
      scheduleIdleRuntimeCloseIfUnleased(id)
    }
  }

  const capabilitiesFor = (
    scenarioRuntime: ReturnType<ScenarioRuntimeResolver['resolve']>,
    scenarioRevisionId: ScenarioRevision['id'],
  ): Omit<SimulationRunCapabilities, 'simulationRunId'> => {
    const activeRuntimeIds = new Set(scenarioRuntime.runtimes.map(runtime => runtime.runtimeId))
    const activeAdapters = config.runtimeAdapters.filter(adapter => activeRuntimeIds.has(adapter.id))
    const capabilities = [
      ...worldCoreCapabilities.map(capability => ({
        id: capability.id,
        kind: capability.kind,
        title: capability.title,
        description: capability.description,
        risk: capability.risk,
        idempotent: capability.idempotent,
        ...(capability.schedulable === undefined ? {} : { schedulable: capability.schedulable }),
        inputSchema: capabilityJsonSchema(capability.input),
        outputSchema: capabilityJsonSchema(capability.output),
        packId: 'world',
        runtimeId: 'world.core',
      })),
      ...activeAdapters.flatMap(adapter => adapter.capabilities.filter(isPublicCapability).map(capability => ({
        id: capability.id,
        kind: capability.kind,
        title: capability.title,
        description: capability.description,
        risk: capability.risk,
        idempotent: capability.idempotent,
        ...(capability.schedulable === undefined ? {} : { schedulable: capability.schedulable }),
        inputSchema: capabilityJsonSchema(capability.input),
        outputSchema: capabilityJsonSchema(capability.output),
        packId: adapter.packId,
        runtimeId: adapter.id,
      }))),
    ].sort((left, right) => left.id.localeCompare(right.id) || left.runtimeId.localeCompare(right.runtimeId))
    return {
      workspaceId: config.workspaceId,
      scenarioId: scenarioRuntime.scenarioId,
      scenarioRevisionId,
      activePackIds: [...scenarioRuntime.scenario.packs],
      runtimes: activeAdapters.map(adapter => ({
        id: adapter.id,
        packId: adapter.packId,
        clock: adapter.clock,
      })).sort((left, right) => left.id.localeCompare(right.id)),
      capabilities,
      wikiRefs: scenarioRuntime.packs.flatMap(pack => pack.knowledge?.wikiRefs ?? []),
      recording: {
        selections: scenarioRuntime.scenario.recording,
        profiles: scenarioRuntime.packs.flatMap(pack => {
          const runtimeId = scenarioRuntime.runtimes.find(runtime => runtime.packId === pack.descriptor.id)?.runtimeId
          if (runtimeId === undefined) return []
          return (pack.recording?.profiles ?? []).map(profile => ({
            ...profile,
            packId: pack.descriptor.id,
            runtimeId,
          }))
        }),
      },
    }
  }

  const validateRestoredEvents = (id: SimulationRunId, events: ReadonlyArray<SimulationRunEvent>): void => {
    let previousSeq = 0
    for (const event of events) {
      if (event.simulationRunId !== id) {
        throw new Error(`event log simulation run mismatch: expected ${id}, got ${event.simulationRunId}`)
      }
      if (event.seq <= previousSeq) {
        throw new Error(`event log sequence regression for ${id}: ${event.seq} after ${previousSeq}`)
      }
      previousSeq = event.seq
    }
  }

  const validateRestoredEventTail = (id: SimulationRunId, event: SimulationRunEvent | null): void => {
    if (event === null) return
    if (event.simulationRunId !== id) {
      throw new Error(`event log simulation run mismatch: expected ${id}, got ${event.simulationRunId}`)
    }
  }

  const isUnreadableSnapshotError = (err: unknown): boolean =>
    err instanceof SyntaxError || err instanceof ZodError

  const unreadableSnapshotMessage = (err: unknown): string => {
    const message = err instanceof Error ? err.message : 'snapshot could not be read'
    return message.length <= 2_000 ? message : `${message.slice(0, 1_997)}...`
  }

  const manifestStoreFor = (id: SimulationRunId) =>
    createSimulationRunManifestStore(join(simulationRunRoot, id, 'manifest.json'))

  const executionStoreFor = (id: SimulationRunId) =>
    createExecutionStore(join(simulationRunRoot, id, 'execution.json'))

  const validateRetainedObjects = (runtime: ResolvedScenarioRuntime, objects: ResolvedScenarioRuntime['initialObjects']): void => {
    for (const pack of runtime.packs) {
      if (pack.validateRetainedObjects) pack.validateRetainedObjects(objects.filter(object => object.packId === pack.descriptor.id))
    }
  }

  const resolveManifest = async (manifest: SimulationRunManifest): Promise<{
    readonly revision: ScenarioRevision
    readonly scenarioRuntime: NonNullable<ReturnType<ScenarioRuntimeResolver['resolve']>>
  }> => {
    if (manifest.workspaceId !== config.workspaceId) {
      throw new Error(`Simulation Run Workspace mismatch: expected ${config.workspaceId}, got ${manifest.workspaceId}`)
    }
    const revision = await scenarioLibrary.getRevision(scenarioRevisionIdFromManifest(manifest))
    if (!revision) throw new Error(`Scenario Revision not found: ${manifest.scenario.revisionId}`)
    if (revision.definitionId !== manifest.scenario.id || revision.digest !== manifest.scenario.digest) {
      throw new Error(`Simulation Run Scenario Revision mismatch: ${manifest.id}`)
    }
    const compiledScenario = await createCompiledScenarioStore(join(simulationRunRoot, manifest.id, 'compiled-scenario.json')).load()
    if (compiledScenario.id !== revision.definitionId) {
      throw new Error(`Simulation Run Compiled Scenario mismatch for ${manifest.id}: expected ${revision.definitionId}, got ${compiledScenario.id}`)
    }
    if (compiledScenarioDigest(compiledScenario) !== manifest.scenario.compiledDigest) {
      throw new Error(`Simulation Run Compiled Scenario integrity mismatch: ${manifest.id}`)
    }
    const scenarioRuntime = config.scenarioRuntimeResolver.resolve(compiledScenario)
    const packVersions = new Map(scenarioRuntime.packs.map(pack => [pack.descriptor.id, pack.descriptor.version]))
    const installedAdapters = new Map(config.runtimeAdapters.map(adapter => [adapter.id, adapter]))
    const expectedPackIds = manifest.packs.map(pack => pack.id).sort()
    const resolvedPackIds = scenarioRuntime.packs.map(pack => pack.descriptor.id).sort()
    if (JSON.stringify(expectedPackIds) !== JSON.stringify(resolvedPackIds)) {
      throw new Error(`Simulation Run resolved Pack set mismatch: ${manifest.id}`)
    }
    const expectedRuntimeIds = manifest.runtimes.map(runtime => runtime.id).sort()
    const resolvedRuntimeIds = scenarioRuntime.runtimes.map(runtime => runtime.runtimeId).sort()
    if (JSON.stringify(expectedRuntimeIds) !== JSON.stringify(resolvedRuntimeIds)) {
      throw new Error(`Simulation Run resolved Pack Runtime set mismatch: ${manifest.id}`)
    }
    for (const pack of manifest.packs) {
      if (packVersions.get(pack.id) !== pack.version) {
        throw new Error(`Simulation Run Pack version mismatch for ${pack.id}: expected ${pack.version}, installed ${packVersions.get(pack.id) ?? 'missing'}`)
      }
    }
    for (const runtime of manifest.runtimes) {
      const installed = installedAdapters.get(runtime.id)
      if (installed?.version !== runtime.version) {
        throw new Error(`Simulation Run runtime version mismatch for ${runtime.id}: expected ${runtime.version}, installed ${installed?.version ?? 'missing'}`)
      }
      if (installed.packId !== runtime.packId || installed.clock !== runtime.clock) {
        throw new Error(`Simulation Run Pack Runtime contract mismatch for ${runtime.id}`)
      }
    }
    validateRetainedObjects(scenarioRuntime, scenarioRuntime.initialObjects)
    return { revision, scenarioRuntime }
  }

  const createManifest = async (id: SimulationRunId, scenarioId: string, scenarioRevisionId?: ScenarioRevisionId): Promise<{
    readonly manifest: SimulationRunManifest
    readonly compiledScenario: CompiledScenario
  }> => {
    await ensureScenarioLibrary()
    const revision = scenarioRevisionId === undefined
      ? await scenarioLibrary.currentRevision(scenarioId)
      : await scenarioLibrary.getRevision(scenarioRevisionId)
    if (!revision) throw new Error(`unknown Scenario: ${scenarioId}`)
    if (revision.definitionId !== scenarioId) throw new Error(`Scenario Revision does not belong to Scenario: ${scenarioId}`)
    const compiledScenario = await compileRevision(revision).catch(async (error: unknown) => {
      // An older revision, such as one a Run is pinned to, may no longer compile: name the current one to start if it
      // compiles, and otherwise what it still needs. The request's input is not wrong, so the refusal has its own code.
      const current = await scenarioLibrary.currentRevision(scenarioId)
      if (!(error instanceof ZodError) || current === undefined || current.id === revision.id) throw error
      const currentFailure = await compileRevision(current).then(() => undefined, (failure: unknown) => failure)
      if (currentFailure !== undefined && !(currentFailure instanceof ZodError)) throw currentFailure
      const message = currentFailure === undefined
        ? `Start the current revision ${current.id} instead: ${revision.id} no longer compiles`
        : `The current revision ${current.id} does not compile either: state what follows in it, then start it (${revision.id} no longer compiles)`
      throw new ZodError([{ code: 'custom', path: [], input: undefined, message, params: { code: 'scenario_revision_outdated' } }, ...(currentFailure ?? error).issues])
    })
    const scenarioRuntime = config.scenarioRuntimeResolver.resolve(compiledScenario)
    const adaptersById = new Map(config.runtimeAdapters.map(adapter => [adapter.id, adapter]))
    const manifest = simulationRunManifestSchema.parse({
      schemaVersion: 1,
      id,
      workspaceId: config.workspaceId,
      scenario: {
        id: revision.definitionId,
        revisionId: revision.id,
        digest: revision.digest,
        compiledDigest: compiledScenarioDigest(compiledScenario),
      },
      packs: scenarioRuntime.packs.map(pack => ({
        id: pack.descriptor.id,
        version: semanticVersionSchema.parse(pack.descriptor.version),
      })),
      runtimes: scenarioRuntime.runtimes.map(runtime => {
        const adapter = adaptersById.get(runtime.runtimeId)
        if (!adapter) throw new Error(`missing Pack Runtime: ${runtime.runtimeId}`)
        return {
          id: runtime.runtimeId,
          version: semanticVersionSchema.parse(adapter.version),
          packId: runtime.packId,
          clock: adapter.clock,
        }
      }),
      createdAt: new Date().toISOString(),
    })
    return { manifest, compiledScenario }
  }

  const createRuntime = async (createConfig: {
    readonly manifest: SimulationRunManifest
    readonly initialSeq?: number
    readonly scenarioRuntime?: ResolvedScenarioRuntime
    readonly autoPlay?: boolean
  }): Promise<SimulationRunRuntime> => {
    if (shuttingDown) throw new Error('Workspace runtime is closing')
    standingRuns.delete(createConfig.manifest.id)
    await ensureScenarioLibrary()
    const scenarioRuntime = createConfig.scenarioRuntime ?? (await resolveManifest(createConfig.manifest)).scenarioRuntime
    const interactionHandlers = scenarioRuntime.packs.flatMap(pack => pack.interactions?.handlers ?? [])
    const interactionHandlerIds = new Set<string>()
    for (const handler of interactionHandlers) {
      if (interactionHandlerIds.has(handler.id)) throw new Error(`duplicate active interaction handler id: ${handler.id}`)
      interactionHandlerIds.add(handler.id)
    }
    const id = createConfig.manifest.id
    const runDir = join(simulationRunRoot, id)
    const eventLog = createJsonlEventLog(join(runDir, 'events.jsonl'))
    const snapshotStore = createSimulationRunSnapshotStore({
      simulationRunId: id,
      path: join(runDir, 'snapshot.json'),
    })
    const runtimeStateStores = Object.fromEntries(scenarioRuntime.runtimes.map(runtime => [
      runtime.runtimeId,
      createJsonRuntimeStateStore({
        runtimeId: runtime.runtimeId,
        path: join(runDir, 'runtimes', `${runtime.runtimeId}.json`),
      }),
    ]))
    let restoredSnapshot
    try {
      restoredSnapshot = await snapshotStore.load()
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'simulation_run_recovery_required') throw err
      throw new Error(`Simulation Run snapshot is unreadable for ${id}: ${unreadableSnapshotMessage(err)}`, { cause: err })
    }
    let restoredEvents: ReadonlyArray<SimulationRunEvent> = []
    let maxEventSeq = 0
    if (restoredSnapshot?.scenario?.scenarioId !== undefined && restoredSnapshot.scenario.scenarioId !== createConfig.manifest.scenario.id) {
      throw new Error(`Simulation Run snapshot Scenario mismatch for ${id}: expected ${createConfig.manifest.scenario.id}, got ${restoredSnapshot.scenario.scenarioId}`)
    }
    if (restoredSnapshot) validateRetainedObjects(scenarioRuntime, restoredSnapshot.objects)
    // A restore any active Pack refuses is refused here, before any Pack connects or the historian opens: no file of
    // the Run is written (a connected Pack saves its state when it closes).
    if (restoredSnapshot) {
      for (const adapter of config.runtimeAdapters.filter(candidate => scenarioRuntime.runtimes.some(runtime => runtime.runtimeId === candidate.id))) {
        if (adapter.refuseRestore === undefined) continue
        adapter.refuseRestore({ objects: restoredSnapshot.objects.filter(object => object.packId === adapter.packId), runtimeState: (await runtimeStateStores[adapter.id]?.load()) ?? null })
      }
    }
    const eventLogBytes = await eventLog.sizeBytes()
    if (eventLogBytes <= maxRestoredEventHistoryBytes) {
      restoredEvents = await eventLog.readAll()
      validateRestoredEvents(id, restoredEvents)
      maxEventSeq = restoredEvents.at(-1)?.seq ?? 0
    } else {
      const lastEvent = await eventLog.readLast()
      validateRestoredEventTail(id, lastEvent)
      maxEventSeq = lastEvent?.seq ?? 0
      console.warn(`simulation run ${id} has a ${eventLogBytes} byte durable event log; restoring current state from snapshot without preloading full event history`)
    }
    if (restoredSnapshot && restoredSnapshot.seq < maxEventSeq) {
      throw new Error(`snapshot sequence ${restoredSnapshot.seq} is behind event log sequence ${maxEventSeq} for ${id}`)
    }
    const recordingByRuntimeId = Object.fromEntries(scenarioRuntime.scenario.recording.map(selection => {
      const runtime = scenarioRuntime.runtimes.find(candidate => candidate.packId === selection.packId)
      if (!runtime) throw new Error(`recording selection has no active Pack Runtime: ${selection.packId}`)
      return [runtime.runtimeId, selection]
    }))
    const historian = scenarioRuntime.scenario.recording.length === 0
      ? undefined
      : openRunHistorian(join(runDir, 'history.sqlite'), { captureAdmission: await createCaptureAdmission(storageBudget, workspaceRoot) })
    // Each recording runtime reads back only its own series, by simulation
    // time, as the displays it answers for read them.
    const recordedHistoryByRuntimeId = historian === undefined ? {} : Object.fromEntries(Object.keys(recordingByRuntimeId).map(runtimeId => [runtimeId, recordedHistoryOf(historian, runtimeId)]))
    let runtimeConnection
    const runClock = createSimulationClock({
      currentTime: restoredSnapshot?.clock?.currentTime ?? scenarioRuntime.scenario.world.startsAt,
      updatedAt: nowIso(), paused: true,
    })
    // The compiled artifact is deterministic authored startup, not an actual
    // observation. Stamp fresh shared objects when their Run is instantiated.
    const observedAt = nowIso()
    const initialObjects = scenarioRuntime.initialObjects.map(object => ({
      ...object,
      timestamps: { createdAt: observedAt, updatedAt: observedAt },
      spatial: { ...object.spatial, ...(object.spatial.position ? { position: { ...object.spatial.position, observedAt } } : {}) },
    }))
    // Runtime readers share the actual Run projection, not the Hub's delayed
    // observation mirror. A deletion is visible even while its journal flush
    // is awaiting I/O, so late route preparation cannot resurrect that object.
    const stateStore = createSimulationRunStateStore()
    stateStore.hydrate(restoredSnapshot ?? { objects: initialObjects, seq: createConfig.initialSeq ?? 0 })
    try {
      runtimeConnection = await createRuntimeHub(config.runtimeAdapters.filter(adapter => scenarioRuntime.runtimes.some(runtime => runtime.runtimeId === adapter.id))).connect({
        simulationRunId: id,
        workspace: { id: config.workspaceId, dataDir: workspaceRoot, storageBudget },
        runClock,
        objectById: stateStore.getObject,
        scenario: {
          scenarioId: scenarioRuntime.scenarioId,
          runtimeIds: scenarioRuntime.runtimes.map(runtime => runtime.runtimeId),
          world: scenarioRuntime.scenario.world,
          initialObjects,
          connections: scenarioRuntime.scenario.connections,
          runtimeConfigByRuntimeId: scenarioRuntime.runtimeConfigByRuntimeId,
          runtimeConfig: {},
          ...(scenarioRuntime.scenario.roles === undefined ? {} : { roles: scenarioRuntime.scenario.roles }),
          ...(scenarioRuntime.scenario.sides === undefined ? {} : { sides: scenarioRuntime.scenario.sides }),
        },
        ...(restoredSnapshot ? { initialObjects: restoredSnapshot.objects } : {}),
        runtimeStateStores,
        recordingByRuntimeId,
        recordedHistoryByRuntimeId,
      })
    } catch (error) {
      historian?.close()
      throw error
    }
    const scenarioRoles = runRolesOf(scenarioRuntime.scenario)
    // A new Run whose players choose roles waits, paused, for the first of them
    // (`screenJoined`). Reloading the Run, after an idle close, keeps the mark;
    // only a choice, a join that started it, or a delete clears it.
    const guideStartsPaused = !createConfig.autoPlay && scenarioRuntime.scenario.guide?.startPaused === true
    const awaitsScreen = !restoredSnapshot && scenarioRoles !== null && !guideStartsPaused
    if (awaitsScreen) awaitingFirstScreen.add(id)
    let runtime
    try {
      runtime = await createSimulationRunRuntime({
        id,
        runtimeConnection,
        stateStore,
        runClock,
        eventLog,
        snapshotStore,
        ...(interactionHandlers.length === 0 ? {} : { interactionHandlers }),
        ...(restoredSnapshot ? { restoredSnapshot } : {}),
        ...(!restoredSnapshot && (awaitsScreen || guideStartsPaused) ? { startPaused: true } : {}),
        ...(restoredEvents.length === 0 ? {} : { restoredEvents }),
        ...(createConfig?.initialSeq === undefined && maxEventSeq === 0 ? {} : { initialSeq: Math.max(createConfig.initialSeq ?? 0, maxEventSeq) }),
        scenario: {
          id: scenarioRuntime.scenarioId,
          startsAt: scenarioRuntime.scenario.world.startsAt,
          agentRestrictions: scenarioRuntime.scenario.agentRestrictions,
          ...(scenarioRoles === null ? {} : { roles: scenarioRoles }),
          ...(scenarioRuntime.scenario.timeline === undefined ? {} : { timeline: scenarioRuntime.scenario.timeline }),
        },
        capabilities: capabilitiesFor(scenarioRuntime, scenarioRevisionIdFromManifest(createConfig.manifest)),
        runtimeCapabilities: installedCapabilities.filter(entry =>
          entry.runtimeId === 'world.core'
          || scenarioRuntime.runtimes.some(runtime => runtime.runtimeId === entry.runtimeId)),
        roleAwarePackIds: scenarioRuntime.packs.flatMap(pack => pack.roleAware === true ? [pack.descriptor.id] : []),
        procedureSourceService,
        procedureProvider: object => scenarioRuntime.packs.find(pack => pack.descriptor.id === object.packId)?.procedures,
        packs: scenarioRuntime.packs,
        runtimeStateLoaders: Object.fromEntries(Object.entries(runtimeStateStores).map(([runtimeId, store]) => [runtimeId, store.load])),
        ...(historian === undefined ? {} : { historian }),
      })
    } catch (error) {
      await runtimeConnection.close()
      historian?.close()
      throw error
    }
    // Shutdown began while this Run was built (a reset or copy in flight): close
    // it rather than leave a live Run in a registry that has already closed its Runs.
    if (shuttingDown) {
      await runtime.close()
      throw new Error('Workspace runtime is closing')
    }
    simulationRuns.set(id, runtime)
    runtime.subscribe(notification => {
      if (notification.events.some(event => event.type === 'scenario.agent-restrictions.set' || event.type === 'object.deleted')) {
        void engineering?.invalidateSource(id, false).catch(error => console.error('Engineering source invalidation failed', id, error))
      }
    })
    loadedCompiledScenarios.set(id, scenarioRuntime.scenario)
    const priorExecution = await executionStoreFor(id).load()
    if (priorExecution) executionStates.set(id, priorExecution)
    if (priorExecution?.acceleration?.status === 'failed') runtime.failStop(priorExecution.acceleration.error ?? 'maximum-pace execution failed')
    scheduleIdleRuntimeCloseIfUnleased(id)
    return runtime
  }

  const storageRefused = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'storage_budget_exceeded'

  /**
   * Shared screens: the stored external Run to delete first when a new one does not fit the storage budget: one not
   * loaded, not being created and not watched, least recently written first. Null when there is none.
   */
  const leastRecentlyWrittenUnwatched = async (keep: SimulationRunId): Promise<SimulationRunId | null> => {
    const candidates: Array<{ readonly id: SimulationRunId; readonly writtenMs: number }> = []
    for (const id of await listPersistedIds()) {
      if (id === keep || !isExternalRunId(id) || simulationRuns.has(id) || creatingSimulationRuns.has(id) || leaseCountFor(id) > 0) continue
      candidates.push({ id, writtenMs: await lastWrittenMs(join(simulationRunRoot, id)) })
    }
    candidates.sort((left, right) => left.writtenMs - right.writtenMs || left.id.localeCompare(right.id))
    return candidates[0]?.id ?? null
  }

  /**
   * Admits `estimatedBytes` of growth for building Run `id`. In the shared-screens Workspace a Run that does not fit
   * makes room: unwatched external Runs are deleted, least recently written first, until it fits; it is refused only
   * when none is left to delete. Elsewhere the budget refuses as it is.
   */
  const withRoomFor = async <T>(id: SimulationRunId, estimatedBytes: number, work: () => Promise<T>): Promise<T> => {
    for (;;) {
      let admitted = false
      try {
        return await storageBudget.withGrowth(workspaceRoot, estimatedBytes, async () => { admitted = true; return await work() })
      } catch (error) {
        if (admitted || config.sharedScreens === undefined || !isExternalRunId(id) || !storageRefused(error)) throw error
        const victim = await leastRecentlyWrittenUnwatched(id)
        if (victim === null) throw error
        console.log(`External Run ${victim} deleted to make room for ${id} within the storage budget`)
        await deleteSimulationRun(victim)
      }
    }
  }

  /** Registers the Run `id` as being created and returns its construction. */
  const startCreate = async (id: SimulationRunId, createConfig: CreateSimulationRun): Promise<{ readonly creating: Promise<SimulationRunRuntime> }> => {
    if (shuttingDown) throw new Error('Workspace runtime is closing')
    const requestedScenarioId = z.string().min(1).parse(createConfig.scenarioId)
    if (simulationRuns.has(id) || creatingSimulationRuns.has(id)) throw new Error(`simulation run already exists: ${id}`)
    // Conservative admission reservation for initial graphs/checkpoints; ongoing
    // observation growth is checked separately and never blocks control commands.
    const creating = withRoomFor(id, 16 * 1024 * 1024, async () => {
      const { manifest, compiledScenario } = await createManifest(id, requestedScenarioId, createConfig?.scenarioRevisionId)
      await manifestStoreFor(id).create(manifest)
      await createPlanningSourceEpoch(join(simulationRunRoot, id, 'planning-source-epoch.json'))
      await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).create(compiledScenario)
      return await createRuntime({ manifest, ...(createConfig.autoPlay ? { autoPlay: true } : {}) })
    }).finally(() => {
      creatingSimulationRuns.delete(id)
      scheduleIdleRuntimeCloseIfUnleased(id)
    })
    creatingSimulationRuns.set(id, creating)
    return { creating }
  }

  const create = async (createConfig: CreateSimulationRun): Promise<SimulationRunRuntime> =>
    await (await startCreate(newSimulationRunId(), createConfig)).creating

  const maximumPaceAvailabilityFor = (
    runtimes: ReadonlyArray<{ readonly id: string; readonly clock: 'simulation' | 'live' | 'none' }>,
  ): RunExecutionState['maximumPace'] => {
    const liveRuntimes = runtimes.filter(candidate => candidate.clock === 'live')
    return liveRuntimes.length === 0
      ? { available: true }
      : {
          available: false,
          reason: `Maximum pace cannot synthesize future live observations from: ${liveRuntimes.map(candidate => candidate.id).join(', ')}`,
        }
  }

  const maximumPaceAvailability = async (id: SimulationRunId): Promise<RunExecutionState['maximumPace']> => {
    const manifest = await manifestStoreFor(id).load()
    if (!manifest) throw new Error(`Simulation Run not found: ${id}`)
    return maximumPaceAvailabilityFor(manifest.runtimes)
  }

  const executionStatus = async (id: SimulationRunId): Promise<RunExecutionState> => {
    const runtime = await load(id)
    const clock = runtime.snapshot().clock
    if (!clock) throw new Error('Simulation Run clock is not initialized')
    const cached = executionStates.get(id) ?? await executionStoreFor(id).load()
    // The job remains registered while its terminal state is being persisted so
    // commands cannot start a competing worker. Once the acceleration itself is
    // terminal, expose that committed destination rather than briefly reporting
    // maximum/playing solely because final persistence is still in flight.
    const runningMaximum = maximumPaceJobs.has(id) && cached?.acceleration?.status === 'running'
    const state = runExecutionStateSchema.parse({
      playback: runningMaximum ? 'playing' : pausedAsShown(clock) ? 'paused' : 'playing',
      pace: runningMaximum ? 'maximum' : pausedAsShown(clock) ? cached?.pace ?? 'realtime' : 'realtime',
      currentSimulationTime: clock.currentTime,
      updatedAt: runningMaximum ? cached?.acceleration?.updatedAt ?? clock.updatedAt : clock.updatedAt,
      maximumPace: maximumPaceAvailabilityFor(runtime.capabilities().runtimes),
      acceleration: cached?.acceleration ?? null,
    })
    executionStates.set(id, state)
    return state
  }

  const executionOverview = async (id: SimulationRunId): Promise<RunExecutionState> => {
    if (simulationRuns.has(id)) return await executionStatus(id)
    const summary = await summaryFor(id)
    if (!summary.clock) throw new Error(`Simulation Run clock is unavailable: ${id}`)
    const cached = executionStates.get(id) ?? await executionStoreFor(id).load()
    const state = runExecutionStateSchema.parse({
      playback: pausedAsShown(summary.clock) ? 'paused' : 'playing',
      pace: pausedAsShown(summary.clock) ? cached?.pace ?? 'realtime' : 'realtime',
      currentSimulationTime: summary.clock.currentTime,
      updatedAt: summary.clock.updatedAt,
      maximumPace: await maximumPaceAvailability(id),
      acceleration: cached?.acceleration ?? null,
    })
    executionStates.set(id, state)
    return state
  }

  const startMaximumPace = async (
    id: SimulationRunId,
    configInput: {
      readonly targetSimulationTime: IsoTimestamp | null
      readonly onComplete: AdvanceCompletion
      readonly resume?: AccelerationState
    },
  ): Promise<RunExecutionState> => {
    if (config.sharedScreens !== undefined) throw sharedScreensRealtimeOnly()
    if (maximumPaceJobs.has(id)) return await executionStatus(id)
    const runtime = await load(id)
    let currentClock = runtime.snapshot().clock
    if (!currentClock) throw new Error('Simulation Run clock is not initialized')
    const maximumPace = maximumPaceAvailabilityFor(runtime.capabilities().runtimes)
    if (!maximumPace.available) throw Object.assign(new Error(maximumPace.reason), { code: 'fast_forward_unsupported' })
    if (!currentClock.paused) currentClock = await runtime.setClock({ paused: true })
    const releaseLease = acquireLease(id, 'maximum-pace')
    let finishJob!: () => void
    const controller: MaximumPaceController = {
      stopRequested: false,
      destination: { playback: 'paused', pace: 'maximum' },
      preserveAcceleration: true,
      done: new Promise<void>(resolve => { finishJob = resolve }),
    }
    maximumPaceJobs.set(id, controller)
    const startedAt = configInput.resume?.startedAt ?? nowIso()
    const startedSimulationTime = configInput.resume?.startedSimulationTime ?? currentClock.currentTime
    const priorActiveWallMs = configInput.resume?.activeWallMs ?? 0
    let acceleration = accelerationStateSchema.parse({
      kind: configInput.targetSimulationTime === null ? 'continuous' : 'timed',
      status: 'running',
      startedSimulationTime,
      ...(configInput.targetSimulationTime === null ? {} : { targetSimulationTime: configInput.targetSimulationTime }),
      currentSimulationTime: currentClock.currentTime,
      onComplete: configInput.onComplete,
      startedAt,
      updatedAt: nowIso(),
      activeWallMs: priorActiveWallMs,
      simulatedMs: Date.parse(currentClock.currentTime) - Date.parse(startedSimulationTime),
      measuredSpeed: 0,
    })
    let state = runExecutionStateSchema.parse({
      playback: 'playing', pace: 'maximum', currentSimulationTime: currentClock.currentTime,
      updatedAt: acceleration.updatedAt, maximumPace, acceleration,
    })
    executionStates.set(id, state)
    try { await executionStoreFor(id).save(state) }
    catch (error) {
      maximumPaceJobs.delete(id)
      executionStates.delete(id)
      releaseLease()
      finishJob()
      throw error
    }
    const wallStart = performance.now()
    let lastPersistedAt = wallStart
    const work = runtime.runMaximumPace(configInput.targetSimulationTime, {
      shouldStop: () => controller.stopRequested,
      onProgress: async currentSimulationTime => {
        const wallTime = performance.now()
        const activeWallMs = priorActiveWallMs + wallTime - wallStart
        const simulatedMs = Date.parse(currentSimulationTime) - Date.parse(startedSimulationTime)
        acceleration = accelerationStateSchema.parse({
          ...acceleration, currentSimulationTime, updatedAt: nowIso(), activeWallMs, simulatedMs,
          measuredSpeed: activeWallMs > 0 ? simulatedMs / activeWallMs : 0,
        })
        state = runExecutionStateSchema.parse({ ...state, currentSimulationTime, updatedAt: acceleration.updatedAt, acceleration })
        executionStates.set(id, state)
        if (wallTime - lastPersistedAt >= executionCheckpointWallIntervalMs) {
          lastPersistedAt = wallTime
          await executionStoreFor(id).save(state)
        }
      },
    }).then(async result => {
      const completedTarget = !result.stoppedEarly && configInput.targetSimulationTime !== null
      const destination = completedTarget
        ? { playback: configInput.onComplete === 'pause' ? 'paused' : 'playing', pace: 'realtime' } as const
        : controller.destination
      if (destination.playback === 'playing' && destination.pace === 'realtime') await runtime.setClock({ paused: false })
      const status = completedTarget ? 'completed' : controller.preserveAcceleration ? 'paused' : 'stopped'
      acceleration = accelerationStateSchema.parse({
        ...acceleration, status, currentSimulationTime: result.currentSimulationTime, updatedAt: nowIso(),
      })
      state = runExecutionStateSchema.parse({
        ...state, ...destination, currentSimulationTime: result.currentSimulationTime,
        updatedAt: acceleration.updatedAt, acceleration,
      })
      executionStates.set(id, state)
      await executionStoreFor(id).save(state)
    }).catch(async error => {
      const reason = error instanceof Error ? error.message : String(error)
      runtime.failStop(reason)
      const currentSimulationTime = runtime.snapshot().clock?.currentTime ?? acceleration.currentSimulationTime
      acceleration = accelerationStateSchema.parse({ ...acceleration, status: 'failed', currentSimulationTime, updatedAt: nowIso(), error: reason })
      state = runExecutionStateSchema.parse({
        ...state, playback: 'paused', currentSimulationTime, updatedAt: acceleration.updatedAt, acceleration,
      })
      executionStates.set(id, state)
      try { await executionStoreFor(id).save(state) }
      catch (persistError) { console.error(`failed to persist maximum-pace failure for ${id}`, persistError) }
    }).finally(() => {
      maximumPaceJobs.delete(id)
      releaseLease()
      finishJob()
    })
    void work
    return state
  }

  // A maximum-pace job that has committed its terminal state is completing: it
  // still holds the Run's lease until its final persistence settles. Callers that
  // would act on that terminal state wait for it; a job still running is not waited on.
  const settleCompletingMaximumPace = async (id: SimulationRunId): Promise<void> => {
    const job = maximumPaceJobs.get(id)
    if (job && executionStates.get(id)?.acceleration?.status !== 'running') await job.done
  }

  const applyExecution = async (id: SimulationRunId, input: ExecutionSetInput): Promise<RunExecutionState> => {
    let current = await executionStatus(id)
    let active = maximumPaceJobs.get(id)
    if (current.playback === 'playing' && current.pace === 'maximum' && !active) {
      current = await executionStatus(id)
      active = maximumPaceJobs.get(id)
    }
    const destination = {
      playback: input.playback ?? current.playback,
      pace: input.pace ?? current.pace,
    }
    // A person's play or pause of a clock held for want of a watcher is theirs: it clears the hold, though the read says playing.
    const clearsHold = input.playback !== undefined && simulationRuns.get(id)?.snapshot().clock?.unwatched === true
    if (destination.playback === current.playback && destination.pace === current.pace && !clearsHold) {
      if (!active || executionStates.get(id)?.acceleration?.status === 'running') return current
      await active.done
      return await executionStatus(id)
    }
    if (active) {
      active.destination = destination
      active.preserveAcceleration = destination.playback === 'paused' && destination.pace === 'maximum'
      active.stopRequested = true
      await active.done
      return await executionStatus(id)
    }
    const runtime = await load(id)
    if (destination.pace === 'maximum' && destination.playback === 'playing') {
      const resumable = current.acceleration?.status === 'paused' ? current.acceleration : undefined
      return await startMaximumPace(id, {
        targetSimulationTime: resumable?.targetSimulationTime ?? null,
        onComplete: resumable?.onComplete ?? 'pause',
        ...(resumable === undefined ? {} : { resume: resumable }),
      })
    }
    const clock = await runtime.setClock({ paused: destination.playback === 'paused' })
    const stoppedAcceleration = current.acceleration === null || current.pace !== 'maximum' || destination.pace === 'maximum'
      ? current.acceleration
      : accelerationStateSchema.parse({ ...current.acceleration, status: 'stopped', currentSimulationTime: clock.currentTime, updatedAt: nowIso() })
    const state = runExecutionStateSchema.parse({
      ...current, ...destination, currentSimulationTime: clock.currentTime, updatedAt: nowIso(), acceleration: stoppedAcceleration,
    })
    executionStates.set(id, state)
    await executionStoreFor(id).save(state)
    return state
  }

  const setExecution = async (id: SimulationRunId, rawInput: ExecutionSetInput): Promise<RunExecutionState> => {
    const input = executionSetInputSchema.parse(rawInput)
    awaitingFirstScreen.delete(id)
    return await executionOperations.run(id, async () => await applyExecution(id, input))
  }

  const screenJoined = async (id: SimulationRunId): Promise<void> => {
    if (!awaitingFirstScreen.has(id)) return
    await executionOperations.run(id, async () => {
      // A choice made while this join waited wins; a failed start keeps the mark, so the next join retries.
      if (!awaitingFirstScreen.has(id)) return
      await applyExecution(id, { playback: 'playing' })
      awaitingFirstScreen.delete(id)
    })
  }

  /** The clock of loaded Run `id` held for want of a watcher, or played on; a Run closing or failed is left alone. */
  const holdUnwatched = async (id: SimulationRunId, hold: boolean): Promise<void> => {
    const runtime = simulationRuns.get(id)
    if (runtime === undefined) return
    try {
      await executionOperations.run(id, async () => { if (simulationRuns.get(id) === runtime && runtime.failure() === null) await runtime.holdUnwatched(hold) })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'simulation_run_busy') return
      console.error(`External Run ${id} could not be ${hold ? 'held' : 'played on'} for its screens`, error)
    }
  }

  const watching = (id: SimulationRunId, watched: boolean): void => {
    const policy = config.sharedScreens
    if (policy === undefined || !isExternalRunId(id)) return
    unwatchedHolds.get(id)?.()
    unwatchedHolds.delete(id)
    if (watched) { void holdUnwatched(id, false); return }
    unwatchedHolds.set(id, armIdleRuntimeClose(async () => {
      unwatchedHolds.delete(id)
      await holdUnwatched(id, true)
    }, policy.unwatchedHoldDelayMs))
  }

  const advanceExecution = async (id: SimulationRunId, rawInput: { readonly minutes: number; readonly onComplete?: AdvanceCompletion }): Promise<RunExecutionState> => {
    const input = executionAdvanceInputSchema.parse(rawInput)
    awaitingFirstScreen.delete(id)
    return await executionOperations.run(id, async () => {
      const active = maximumPaceJobs.get(id)
      if (active) {
        active.destination = { playback: 'paused', pace: 'maximum' }
        active.preserveAcceleration = false
        active.stopRequested = true
        await active.done
      }
      const runtime = await load(id)
      const clock = runtime.snapshot().clock
      if (!clock) throw new Error('Simulation Run clock is not initialized')
      const targetSimulationTime = new Date(Date.parse(clock.currentTime) + input.minutes * 60_000).toISOString() as IsoTimestamp
      return await startMaximumPace(id, { targetSimulationTime, onComplete: input.onComplete })
    })
  }

  const copyRun = async (sourceId: SimulationRunId, rawInput: { readonly name?: string }) => {
    const input = runCopyInputSchema.parse(rawInput)
    const sourceManifest = await manifestStoreFor(sourceId).load()
    if (!sourceManifest) throw new Error(`Simulation Run not found: ${sourceId}`)
    const familyId = sourceManifest.origin?.familyId ?? sourceId
    return await familyOperations.run(familyId, async () => {
      const source = await load(sourceId)
      const checkpoint = await source.checkpointForCopy()
      const ids = await listPersistedIds()
      const manifests = (await Promise.all(ids.map(id => manifestStoreFor(id).load()))).filter((manifest): manifest is SimulationRunManifest => manifest !== null)
      const copyNumber = Math.max(0, ...manifests
        .filter(manifest => manifest.origin?.familyId === familyId)
        .map(manifest => manifest.origin?.copyNumber ?? 0)) + 1
      const id = newSimulationRunId()
      const copiedAt = nowIso()
      const manifest = simulationRunManifestSchema.parse({
        ...sourceManifest,
        id,
        createdAt: copiedAt,
        origin: { kind: 'copy', familyId, copyNumber, sourceRunId: sourceId, sourceSequence: checkpoint.snapshot.seq, copiedAt },
      })
      const compiledScenario = await createCompiledScenarioStore(join(simulationRunRoot, sourceId, 'compiled-scenario.json')).load()
      await storageBudget.withGrowth(workspaceRoot, 32 * 1024 * 1024, async () => {
        await manifestStoreFor(id).create(manifest)
        await createPlanningSourceEpoch(join(simulationRunRoot, id, 'planning-source-epoch.json'))
        await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).create(compiledScenario)
        await createSimulationRunSnapshotStore({ simulationRunId: id, path: join(simulationRunRoot, id, 'snapshot.json') }).save({
          ...checkpoint.snapshot,
          seq: 0,
          ...(checkpoint.snapshot.clock ? { clock: pausedClock(checkpoint.snapshot.clock) } : {}),
        })
        for (const [runtimeId, runtimeState] of Object.entries(checkpoint.runtimeStates)) {
          await createJsonRuntimeStateStore({ runtimeId, path: join(simulationRunRoot, id, 'runtimes', `${runtimeId}.json`) }).save(runtimeState)
        }
        const sourceSummary = await summaryFor(sourceId)
        await writeRunDisplayName(join(simulationRunRoot, id, 'display-name.json'), input.name ?? `${sourceSummary.title} - copy ${copyNumber}`)
        // A copy holds the source's dashboards as they stand (A4).
        const dashboards = await readDashboards(join(simulationRunRoot, sourceId, 'dashboards.json'))
        if (dashboards.dashboards.length > 0) await writeDashboards(join(simulationRunRoot, id, 'dashboards.json'), dashboards)
      })
      return await createRuntime({ manifest })
    })
  }

  const load = (id: SimulationRunId): Promise<SimulationRunRuntime> => lifecycle.run(id, async () => {
    if (shuttingDown) throw new Error('Workspace runtime is closing')
    const existing = simulationRuns.get(id)
    if (existing) {
      scheduleIdleRuntimeCloseIfUnleased(id)
      return existing
    }
    const creating = creatingSimulationRuns.get(id)
    if (creating) return await creating
    const loading = (async (): Promise<SimulationRunRuntime> => {
      const manifest = await manifestStoreFor(id).load()
      if (!manifest) throw new Error(`Simulation Run not found: ${id}`)
      return await createRuntime({ manifest })
    })().finally(() => {
      creatingSimulationRuns.delete(id)
      scheduleIdleRuntimeCloseIfUnleased(id)
    })
    creatingSimulationRuns.set(id, loading)
    return await loading
  })

  /** `interruptRequests`: an explicit delete closes the Run under requests in flight; a wait on it ends at once. */
  const closeLoaded = async (id: SimulationRunId, options: { readonly interruptRequests?: boolean } = {}): Promise<boolean> => {
    // A failed construction has already released its resources; close still succeeds as a no-op.
    await creatingSimulationRuns.get(id)?.catch(() => undefined)
    const runtime = simulationRuns.get(id)
    if (!runtime) return false
    await settleCompletingMaximumPace(id)
    const leases = leaseSummary(id).leasesByKind
    if (!shuttingDown && options.interruptRequests !== true && leases.api > 0) throw Object.assign(new Error('Simulation Run has active requests; retry after they complete'), { code: 'simulation_run_busy' })
    if (!shuttingDown && leases['maximum-pace'] > 0) throw Object.assign(new Error('Simulation Run is playing at maximum pace; pause it before closing'), { code: 'simulation_run_busy' })
    backgroundReleases.get(id)?.()
    backgroundReleases.delete(id)
    clearIdleRuntimeCloseTimer(id)
    unwatchedHolds.get(id)?.()
    unwatchedHolds.delete(id)
    leasesBySimulationRun.delete(id)
    const standing = standingOf(runtime.snapshot())
    await runtime.close()
    presentation.clear(runSubject(id))
    simulationRuns.delete(id)
    loadedCompiledScenarios.delete(id)
    standingRuns.set(id, standing)
    return true
  }
  const close = (id: SimulationRunId): Promise<boolean> => lifecycle.run(id, () => closeLoaded(id))

  const reset = async (id: SimulationRunId): Promise<SimulationRunRuntime> => {
    await registry.engineering.invalidateSource(id, true, true)
    try { return await lifecycle.run(id, async () => {
    await assertSimulationRunRecoveryNotRequired(join(simulationRunRoot, id, 'snapshot.json'))
    await settleCompletingMaximumPace(id)
    const leases = leaseSummary(id).leasesByKind
    if (leases.api > 0) throw Object.assign(new Error('Simulation Run has active requests; retry after they complete'), { code: 'simulation_run_busy' })
    if (leases['maximum-pace'] > 0) throw Object.assign(new Error('Simulation Run is playing at maximum pace; pause it before resetting'), { code: 'simulation_run_busy' })
    const manifest = await manifestStoreFor(id).load()
    if (!manifest) throw new Error(`Simulation Run not found: ${id}`)
    await ensureScenarioLibrary()
    const { scenarioRuntime } = await resolveManifest(manifest)
    const existing = simulationRuns.get(id)
    const resetEvent = existing
      ? await existing.publishResetBoundary({ scenarioId: manifest.scenario.id })
      : undefined
    await closeLoaded(id)
    const runDir = join(simulationRunRoot, id)
    // Revoke retained planning qualification before destructive reset writes,
    // including a crash between removing the old snapshot and starting anew.
    await createPlanningSourceEpoch(join(runDir, 'planning-source-epoch.json'))
    await Promise.all([
      rm(join(runDir, 'snapshot.json'), { force: true }),
      rm(join(runDir, 'events.jsonl'), { force: true }),
      rm(join(runDir, 'runtimes'), { recursive: true, force: true }),
      rm(join(runDir, 'history.sqlite'), { force: true }),
      rm(join(runDir, 'history.sqlite-wal'), { force: true }),
      rm(join(runDir, 'history.sqlite-shm'), { force: true }),
      rm(join(runDir, 'execution.json'), { force: true }),
      rm(join(runDir, 'guides'), { recursive: true, force: true }),
    ])
    return createRuntime({
      manifest, scenarioRuntime,
      ...(resetEvent === undefined ? {} : { initialSeq: resetEvent.seq + 1 }),
    })
    }) } finally { registry.engineering.releaseSource(id) }
  }

  // Serialized with execution changes too, so none persists into a deleted Run's directory.
  const deleteSimulationRun = (id: SimulationRunId): Promise<boolean> => executionOperations.run(id, async () => {
    await registry.engineering.invalidateSource(id, true, true)
    return await lifecycle.run(id, async () => {
    awaitingFirstScreen.delete(id)
    const maximumPaceJob = maximumPaceJobs.get(id)
    if (maximumPaceJob) {
      maximumPaceJob.destination = { playback: 'paused', pace: 'realtime' }
      maximumPaceJob.preserveAcceleration = false
      maximumPaceJob.stopRequested = true
      await maximumPaceJob.done
    }
    // Deleting is the owner's explicit decision: a Run an AI is waiting on or
    // a viewer is querying is stopped with it, never refused as busy.
    const wasLoaded = await closeLoaded(id, { interruptRequests: true })
    pinnedScenarioFacts.delete(id)
    executionStates.delete(id)
    standingRuns.delete(id)
    const runDir = join(simulationRunRoot, id)
    let existedOnDisk = true
    try {
      await lstat(runDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      existedOnDisk = false
    }
    if (existedOnDisk) await rm(runDir, { recursive: true, force: true })
    return wasLoaded || existedOnDisk
    })
  })

  const listPersistedIds = (): Promise<ReadonlyArray<SimulationRunId>> => listStoredSimulationRunIds(simulationRunRoot)

  const unavailableSummary = (id: SimulationRunId, loadError: string): SimulationRunSummary => ({
    id, name: null, title: id, scenarioId: null, scenarioTitle: null,
    scenarioRevisionId: null, createdAt: null, loaded: false,
    snapshotSeq: null, objectCount: null, clock: null, activeCapabilityIds: [], origin: null, roles: null, loadError,
  })

  const pinnedScenarioFactsFor = async (id: SimulationRunId): Promise<{ readonly title: string; readonly roles: RunRoles | null }> => {
    const pinned = pinnedScenarioFacts.get(id)
    if (pinned) return pinned
    const scenario = await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).load()
    const facts = { title: scenario.title, roles: runRolesOf(scenario) }
    pinnedScenarioFacts.set(id, facts)
    return facts
  }

  const runRoles = async (id: SimulationRunId): Promise<RunRoles | null> => {
    const loaded = simulationRuns.get(id)
    if (loaded) return loaded.roles()
    // A Run still being created has no manifest yet: its roles are known once it is built.
    const creating = creatingSimulationRuns.get(id)
    if (creating) return (await creating).roles()
    if (!await manifestStoreFor(id).load()) throw new Error(`Simulation Run not found: ${id}`)
    return (await pinnedScenarioFactsFor(id)).roles
  }

  /** Where Run `id`, not loaded now, stands (`standingRuns`); its stored snapshot is read for it only the first time. */
  const standingRunOf = async (id: SimulationRunId): Promise<StandingRun> => {
    const path = join(simulationRunRoot, id, 'snapshot.json')
    const known = standingRuns.get(id)
    if (known !== undefined) {
      await assertSimulationRunRecoveryNotRequired(path)
      return known
    }
    const snapshot = await createSimulationRunSnapshotStore({ simulationRunId: id, path }).load()
    if (snapshot === null) return { snapshotSeq: null, objectCount: null, clock: null }
    const standing = standingOf(snapshot)
    if (!simulationRuns.has(id) && !standingRuns.has(id)) standingRuns.set(id, standing)
    return standing
  }

  const readSummary = async (id: SimulationRunId): Promise<SimulationRunSummary> => {
    const manifest = await manifestStoreFor(id).load()
    if (!manifest) return unavailableSummary(id, 'Simulation Run Manifest is missing')
    const loaded = simulationRuns.get(id)
    // Names must not follow a mutable or deleted catalog entry. Read the pinned
    // compiled artifact independently of the authored revision.
    const { title: scenarioTitle, roles } = await pinnedScenarioFactsFor(id)
    const name = await readRunDisplayName(join(simulationRunRoot, id, 'display-name.json'))
    const title = name ?? scenarioTitle
    let standing: StandingRun = { snapshotSeq: null, objectCount: null, clock: null }
    let loadError: string | undefined
    if (loaded) standing = standingOf(loaded.snapshot())
    else {
      try { standing = await standingRunOf(id) } catch (err) {
        if (!isUnreadableSnapshotError(err)) throw err
        loadError = unreadableSnapshotMessage(err)
      }
    }
    return {
      id,
      name,
      title,
      scenarioId: manifest.scenario.id,
      scenarioTitle,
      scenarioRevisionId: manifest.scenario.revisionId,
      createdAt: manifest.createdAt,
      loaded: loaded !== undefined,
      ...standing,
      activeCapabilityIds: capabilityIdsForRuntimeIds(manifest.runtimes.map(runtime => runtime.id)),
      origin: manifest.origin ?? null,
      roles,
      ...(loadError === undefined ? {} : { loadError }),
    }
  }

  const summaryFor = async (id: SimulationRunId): Promise<SimulationRunSummary> => {
    try { return await readSummary(id) }
    catch (error) {
      // One damaged/unsupported retained resource must not hide the workspace.
      // Its state remains untouched, and loading still rejects the real error.
      const reason = error instanceof ZodError
        ? error.issues.slice(0, 3).map(issue => `${issue.path.join('.') || 'state'}: ${issue.message}`).join('; ')
        : error instanceof Error ? error.message : String(error)
      return unavailableSummary(id, `Simulation Run is unreadable: ${reason}`)
    }
  }

  const listKnown = async (): Promise<ReadonlyArray<SimulationRunSummary>> => {
    const ids = new Set<SimulationRunId>([...simulationRuns.keys(), ...await listPersistedIds()])
    const summaries: SimulationRunSummary[] = []
    for (const id of [...ids].sort()) summaries.push(await summaryFor(id))
    return summaries
  }

  const renameRun = (id: SimulationRunId, name: string | null, expectedTitle: string): Promise<SimulationRunSummary> => {
    return lifecycle.run(id, async () => {
      runDisplayNameSchema.parse(name)
      const current = await summaryFor(id)
      if (current.scenarioId === null) throw new Error(`Simulation Run not found: ${id}`)
      if (current.title !== expectedTitle) throw Object.assign(new Error('Simulation Run name changed; refresh before renaming'), { code: 'simulation_run_name_changed' })
      await writeRunDisplayName(join(simulationRunRoot, id, 'display-name.json'), name)
      return await summaryFor(id)
    })
  }

  const scenarioRevisionForRun = async (id: SimulationRunId): Promise<ScenarioRevision | undefined> => {
    await ensureScenarioLibrary()
    const manifest = await manifestStoreFor(id).load()
    if (!manifest) return undefined
    return await scenarioLibrary.getRevision(scenarioRevisionIdFromManifest(manifest))
  }

  const measureDirectory = async (path: string): Promise<SimulationRunRegistryStatus['storage']> => {
    let totalBytes = 0
    let fileCount = 0
    let directoryCount = 0
    const visit = async (entryPath: string): Promise<void> => {
      let entryStats
      try {
        entryStats = await lstat(entryPath)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
        throw err
      }
      if (entryStats.isDirectory()) {
        directoryCount += 1
        for (const entry of await readdir(entryPath)) await visit(join(entryPath, entry))
        return
      }
      if (entryStats.isFile()) {
        fileCount += 1
        totalBytes += entryStats.size
      }
    }
    await visit(workspaceRoot)
    return { totalBytes, fileCount, directoryCount }
  }

  // Maximum pace advances a Run with its clock paused; as in executionStatus,
  // the job counts while its acceleration runs, not while it settles its end.
  const advances = (id: SimulationRunId, runtime: SimulationRunRuntime): boolean => {
    if (maximumPaceJobs.has(id) && executionStates.get(id)?.acceleration?.status === 'running') return true
    const clock = runtime.snapshot().clock
    if (!clock) throw new Error(`Simulation Run clock is not initialized: ${id}`)
    return !clock.paused
  }

  const activity = (): SimulationRunRegistryActivity => {
    const loadedRuns = [...simulationRuns]
    return {
      loadedRunIds: loadedRuns.map(([id]) => id),
      advancingRunIds: loadedRuns.filter(([id, runtime]) => advances(id, runtime)).map(([id]) => id),
    }
  }

  /** Run `id` for /health/details (SimulationRunHealth): none of its files is read. */
  const runHealth = async (id: SimulationRunId): Promise<SimulationRunHealth> => {
    let snapshotBytes: number | null = null
    try { snapshotBytes = (await lstat(join(simulationRunRoot, id, 'snapshot.json'))).size } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const loaded = simulationRuns.get(id)
    return { id, loaded: loaded !== undefined, snapshotBytes, ...(loaded === undefined ? standingRuns.get(id) : standingOf(loaded.snapshot())) }
  }

  const status = async (): Promise<SimulationRunRegistryStatus> => ({
    dataDir: workspaceRoot,
    storage: await measureDirectory(workspaceRoot),
    simulationRuns: await Promise.all([...new Set([...simulationRuns.keys(), ...await listPersistedIds()])].sort().map(runHealth)),
    loadedRuntimeMetrics: [...simulationRuns.values()].map(runtime => runtime.metrics()),
    leases: leaseSummaries(),
  })

  const ensure = (id: SimulationRunId, request: EnsureSimulationRun): Promise<EnsuredSimulationRunState> => ensureOperations.run(id, async () => {
    if (config.sharedScreens === undefined || !isExternalRunId(id)) throw new Error(`Only an external Run of the shared-screens Workspace can be ensured: ${id}`)
    if (shuttingDown) throw new Error('Workspace runtime is closing')
    // A Run already being built or loaded is the one: its join waits for it.
    if (creatingSimulationRuns.has(id)) return 'existing'
    // A loaded, healthy Run of the item's Scenario is the one, read from memory: every screen of a Run ensures it,
    // and a manifest read for each would hold the others behind this lock.
    const live = simulationRuns.get(id)
    if (live !== undefined && live.failure() === null && loadedCompiledScenarios.get(id)?.id === request.scenarioId) return 'existing'
    const fresh = async (state: 'created' | 'recreated'): Promise<EnsuredSimulationRunState> => {
      const { creating } = await startCreate(id, { scenarioId: request.scenarioId, scenarioRevisionId: request.scenarioRevisionId, autoPlay: true })
      // The page joins next and waits for the Run there; a failure to build it is reported to that join.
      void creating.catch(error => console.error(`External Run ${id} could not be created:`, error))
      return state
    }
    const replace = async (): Promise<EnsuredSimulationRunState> => {
      await deleteSimulationRun(id)
      return await fresh('recreated')
    }
    let manifest: SimulationRunManifest | null
    try { manifest = await manifestStoreFor(id).load() } catch (error) {
      console.error(`External Run ${id} has an unreadable manifest; it is made fresh:`, error)
      return await replace()
    }
    if (manifest === null) return await deleteSimulationRun(id) ? await fresh('recreated') : await fresh('created')
    // A Run of another Scenario under this name is someone's: a joiner never replaces it.
    if (manifest.scenario.id !== request.scenarioId) throw sharedScreensOtherScenario()
    const loaded = simulationRuns.get(id)
    if (loaded !== undefined) return loaded.failure() === null ? 'existing' : await replace()
    try {
      const runtime = await load(id)
      return runtime.failure() === null ? 'loaded' : await replace()
    } catch (error) {
      if (shuttingDown) throw error
      console.error(`External Run ${id} could not be loaded; it is made fresh:`, error)
      return await replace()
    }
  })

  const sweepExternalRuns = async (now: number): Promise<ReadonlyArray<SimulationRunId>> => {
    const policy = config.sharedScreens
    if (policy === undefined) return []
    const swept: SimulationRunId[] = []
    for (const id of await listPersistedIds()) {
      if (!isExternalRunId(id) || leaseCountFor(id) > 0 || creatingSimulationRuns.has(id)) continue
      if (now - await lastWrittenMs(join(simulationRunRoot, id)) <= policy.unwatchedLifetimeMs) continue
      if (await deleteSimulationRun(id)) swept.push(id)
    }
    return swept
  }

  const registry: SimulationRunRegistry = {
    workspaceId: config.workspaceId,
    get engineering() { return engineering ??= createEngineeringService({ registry, root: join(workspaceRoot, 'engineering'), storageBudget }) },
    sourceEpoch: id => readPlanningSourceEpoch(join(simulationRunRoot, id, 'planning-source-epoch.json')),
    captureContinuation: async (id, reads) => {
      const source = await load(id)
      const manifest = await manifestStoreFor(id).load()
      if (!manifest) throw new Error('Continuation source is unavailable')
      const { revision } = await resolveManifest(manifest)
      const compiledScenario = await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).load()
      return { manifest, definition: revision.document, compiledScenario, checkpoint: await source.checkpointForCopy(reads) }
    },
    restoreContinuation: async seed => {
      await ensureScenarioLibrary()
      await scenarioLibrary.seed([seed.definition])
      const id = newSimulationRunId()
      const manifest = simulationRunManifestSchema.parse({ ...seed.manifest, id, workspaceId: config.workspaceId })
      if (compiledScenarioDigest(seed.compiledScenario) !== manifest.scenario.compiledDigest) throw new Error('Continuation compiled Scenario digest mismatch')
      await manifestStoreFor(id).create(manifest)
      await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).create(seed.compiledScenario)
      await createSimulationRunSnapshotStore({ simulationRunId: id, path: join(simulationRunRoot, id, 'snapshot.json') }).save({
        ...seed.checkpoint.snapshot, seq: 0, ...(seed.checkpoint.snapshot.clock ? { clock: pausedClock(seed.checkpoint.snapshot.clock) } : {}),
      })
      for (const [runtimeId, state] of Object.entries(seed.checkpoint.runtimeStates)) await createJsonRuntimeStateStore({ runtimeId, path: join(simulationRunRoot, id, 'runtimes', `${runtimeId}.json`) }).save(state)
      await createPlanningSourceEpoch(join(simulationRunRoot, id, 'planning-source-epoch.json'))
      return await createRuntime({ manifest })
    },
    scenarioAuthoringCatalog: {
      ...config.scenarioAuthoringCatalog,
      commands: installedCapabilities.filter(entry => entry.capability.kind === 'command' && entry.capability.schedulable).map(entry => ({
        id: entry.capability.id, title: entry.capability.title, description: entry.capability.description,
        packId: entry.packId, runtimeId: entry.runtimeId, inputSchema: z.toJSONSchema(entry.capability.input, { io: 'input' }),
      })),
    },
    installedCapabilities,
    workspaceCapabilities: [...config.workspaceCapabilities ?? [], ...config.runtimeAdapters.flatMap(adapter => adapter.workspaceCapabilities ?? [])],
    create,
    ensure,
    sweepExternalRuns,
    copy: copyRun,
    isAdvancing: id => {
      const runtime = simulationRuns.get(id)
      if (!runtime) throw new Error(`Simulation Run is not loaded: ${id}`)
      return advances(id, runtime)
    },
    executionStatus,
    executionOverview,
    setExecution,
    screenJoined,
    watching,
    advanceExecution,
    load,
    reset,
    delete: deleteSimulationRun,
    rename: renameRun,
    dashboards: id => {
      const path = join(simulationRunRoot, id, 'dashboards.json')
      return {
        read: () => readDashboards(path),
        change: apply => lifecycle.run(id, async () => {
          const { next, result } = apply(await readDashboards(path))
          if (next !== undefined) await writeDashboards(path, next)
          return result
        }),
      }
    },
    presentation,
    readGuidePromptEvidence: config.readGuidePromptEvidence ?? (async () => { throw Object.assign(new Error('This World instance has no Agents evidence reader'), { domain: 'world-guidance', code: 'guide_prompt_evidence_unavailable', status: 503 }) }),
    guideFile: (id, rawAttemptId) => {
      const attemptId = guideAttemptIdSchema.parse(rawAttemptId)
      const directory = join(simulationRunRoot, id, 'guides')
      const path = join(directory, `${attemptId}.json`)
      return {
        read: () => readGuideAttempt(path),
        change: apply => lifecycle.run(id, async () => {
          if (!await manifestStoreFor(id).load()) throw new Error(`Simulation Run not found: ${id}`)
          const { next, result } = apply(await readGuideAttempt(path))
          const parsed = guideAttemptSchema.parse(next)
          if (parsed.id !== attemptId) throw new Error('Guide attempt identity does not match its stored file')
          const text = `${JSON.stringify(parsed)}\n`
          await storageBudget.withGrowth(workspaceRoot, Buffer.byteLength(text), async () => {
            await mkdir(directory, { recursive: true })
            await writeAtomic(path, text)
          })
          return result
        }),
      }
    },
    get: (id: SimulationRunId) => simulationRuns.get(id),
    list: () => [...simulationRuns.values()],
    listKnown,
    summary: summaryFor,
    runRoles,
    status,
    activity,
    acquireLease,
    compiledScenarioForRun: async id => {
      const stored = await createCompiledScenarioStore(join(simulationRunRoot, id, 'compiled-scenario.json')).load()
      const manifest = await manifestStoreFor(id).load()
      if (!manifest || manifest.workspaceId !== config.workspaceId || stored.id !== manifest.scenario.id || compiledScenarioDigest(stored) !== manifest.scenario.compiledDigest) throw new Error(`Compiled Scenario integrity mismatch: ${id}`)
      return stored
    },
    loadedCompiledScenario: id => {
      const scenario = loadedCompiledScenarios.get(id)
      if (!scenario) throw new Error(`Simulation Run is not loaded: ${id}`)
      return scenario
    },
    setBackgroundExecution: async (id, enabled) => {
      if (config.sharedScreens !== undefined && enabled) throw sharedScreensRealtimeOnly()
      await load(id)
      return lifecycle.run(id, async () => {
        if (!simulationRuns.has(id)) throw new Error(`Simulation Run not loaded: ${id}`)
        if (enabled && !backgroundReleases.has(id)) backgroundReleases.set(id, acquireLease(id, 'background'))
        if (!enabled) { backgroundReleases.get(id)?.(); backgroundReleases.delete(id) }
        return leaseSummary(id)
      })
    },
    shutdown: async () => {
      shuttingDown = true
      await engineering?.close()
      for (const job of maximumPaceJobs.values()) job.stopRequested = true
      await Promise.allSettled([...maximumPaceJobs.values()].map(job => job.done))
      await executionOperations.drain()
      await familyOperations.drain()
      await definitionOperations.close()
      await Promise.allSettled([...creatingSimulationRuns.values()])
      await lifecycle.drain()
      const results = await Promise.allSettled([...simulationRuns.keys()].map(close))
      compiledScenarios.clear()
      pinnedScenarioFacts.clear()
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Simulation Run shutdown failed')
    },
    leaseSummary,
    beginClose: () => { closeRequested = true },
    closing: () => closeRequested || shuttingDown,
    isIdle: () => simulationRuns.size === 0 && creatingSimulationRuns.size === 0 && definitionOperations.activeCount() === 0 && leasesBySimulationRun.size === 0 && !engineering?.busy(),
    listScenarios: () => definitionOperations.run(async () => {
      await ensureScenarioLibrary()
      return await scenarioLibrary.list()
    }),
    currentScenario: (id: string) => definitionOperations.run(async () => {
      await ensureScenarioLibrary()
      return await scenarioLibrary.currentRevision(id)
    }),
    createScenario: authored => definitionOperations.run(async () => {
      await ensureScenarioLibrary()
      const source = config.scenarioRuntimeResolver.publish(authored)
      await compileValidatedDefinition(source)
      return await storageBudget.withGrowth(workspaceRoot, Buffer.byteLength(JSON.stringify(source)) * 2, () => scenarioLibrary.create(source))
    }),
    previewScenario: authored => definitionOperations.run(async () => {
      const compiled = await compileValidatedDefinition(config.scenarioRuntimeResolver.publish(authored))
      return scenarioPreviewFor(compiled, config.scenarioRuntimeResolver.resolve(compiled).packs)
    }),
    updateScenario: (authored, expectedRevisionId) => definitionOperations.run(async () => {
      await ensureScenarioLibrary()
      const source = config.scenarioRuntimeResolver.publish(authored)
      await compileValidatedDefinition(source)
      return await storageBudget.withGrowth(workspaceRoot, Buffer.byteLength(JSON.stringify(source)) * 2, () => scenarioLibrary.update(source, expectedRevisionId))
    }),
    deleteScenario: (id: string, revisionId: ScenarioRevisionId) => definitionOperations.run(async () => {
      await ensureScenarioLibrary()
      const current = await scenarioLibrary.currentRevision(id)
      if (!current || current.id !== revisionId) return false
      return await scenarioLibrary.delete(id, revisionId)
    }),
    scenarioRevisionForRun,
    compileScenarioRevision: compileRevision,
    close,
  }
  return registry
}
