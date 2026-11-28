import { objectInspectionReferences } from '../packs/inspection.ts'
import { sharedScreensStatus } from '../simulation-runs/shared-screens.ts'
import { isQueryReadRefusal } from '../../simulation/query-read-policy.ts'
import { procedureRunsListInputSchema, procedureRunsListResultSchema, projectProcedureRuns } from '../../features/procedures/run-list.ts'
import { procedureChecksReadInputSchema, procedureChecksViewSchema, readProcedureChecks } from '../../features/procedures/checks-view.ts'
import { procedureDecisionReadInputSchema, procedureTransitionDecisionSchema, retainedProcedureDecision } from '../../features/procedures/transition-receipt.ts'
import { runHistorianStatusSchema } from '../../features/historian/policy.ts'
import {
  inspectionViewSchema,
  moduleActivitySchema,
  moduleCapabilityCollectionSchema,
  moduleCapabilityInvocationSchema,
  moduleDefinitionCollectionSchema,
  moduleIdSchema,
  moduleResourceCollectionSchema,
  resourceRenameInputSchema,
  sourceDocumentPathSchema,
  sourceRevisionSchema,
  workspaceIdSchema,
  workspaceModuleManifestSchema,
  workspaceDefinitionRevisionReferenceSchema,
  type ModuleCapabilityDescriptor,
  type ModuleFeaturedDefinitionCollection,
  type ModuleWorkspaceActivity,
  type ModuleResourceDescriptor,
  publishedContextSchema,
} from '@leitbild/contracts'
import { createModuleCapabilityRegistry } from '@leitbild/module-runtime'
import { mapSymbolsInput, mapSymbolsOutput, searchMapSymbols } from '../map-symbols/catalog.ts'
import { z } from 'zod'
import { capabilityJsonSchema, isPublicCapability } from '../../simulation/capabilities.ts'
import { procedureTransitionResultSchema } from '../../simulation/core-capabilities.ts'
import { assembleRunContext } from '../../features/displays/context/run-context.ts'
import { storedDashboards } from '../../features/displays/dashboards/dashboards.ts'
import { observablesSearchInputSchema, observablesSearchOutputSchema, searchObservables } from '../../features/displays/observation/search.ts'
import { displayCapabilities } from './display-capabilities.ts'
import { planningFactsCapability } from './planning-facts-capability.ts'
import { engineeringCapabilities } from './engineering-capabilities.ts'
import { guidanceCapabilities } from './guidance-capabilities.ts'
import { isGuidanceFailure } from '../guides/errors.ts'
import { isCapabilityRejection } from '../../simulation/capability-rejection.ts'
import {
  isoTimestampSchema,
  matchesLiteralSearch,
  agentRestrictionsSchema,
  agentRestrictionsStateSchema,
  operationalObjectSchema,
  procedureCatalogSchema,
  procedureDocumentSchema,
  procedureIdSchema,
  procedureRunIdSchema,
  procedureRunStartCommandKind,
  procedureRunStartPayloadSchema,
  procedureRunTransitionCommandKind,
  procedureRunTransitionPayloadSchema,
  procedureRunDriveCommandKind,
  procedureRunDrivePayloadSchema,
  procedureRunRequestInputCommandKind,
  procedureRunRequestInputPayloadSchema,
  procedureSourceIdSchema,
  procedureStepIdSchema,
  recordingSampleSchema,
  recordingSeriesDescriptorSchema,
  recordingSeriesQuerySchema,
  sameProcedureScope,
  simulationClockStateSchema,
  simulationRunEventSchema,
  simulationRunIdSchema,
  type OperationalObject
} from '../model/index.ts'
import { describeScenarioAuthoring, scenarioAuthoringCatalogSchema, scenarioAuthoringDescriptionSchema, scenarioAuthoringDetailSchema, scenarioAuthoringSelectionSchema } from '../scenarios/authoring.ts'
import { scenarioDefinitionSchema } from '../scenarios/definition.ts'
import { scenarioRevisionIdSchema } from '../scenarios/library.ts'
import { CommandIdempotencyConflictError } from '../simulation-runs/command-idempotency.ts'
import { drivenRunsOf, runWaitInputSchema, runWaitMaxMs, runWaitResultSchema, waitForRunChange } from '../simulation-runs/run-wait.ts'

/** A wait naming a procedure Run also answers with that run's current step. */
const runWaitAnswerSchema = runWaitResultSchema.extend({
  next: procedureStepReadViewSchema.optional(),
  nextUnavailable: z.string().optional(),
})
import { executionAdvanceInputSchema,executionSetInputSchema,runCopyInputSchema,runCopyOriginSchema,runExecutionStateSchema } from '../simulation-runs/execution.ts'
import type { SimulationRunRegistry } from '../simulation-runs/registry.ts'
import { aiRoleRunRefusal, hiddenInRoleRun, isRoleGateRefusal, roleRequiredRefusal, roleRunOpenCapabilityIds } from '../simulation-runs/role-gates.ts'
import type { WorldWorkspaceActivity, WorldWorkspaceRuntimeRegistry } from '../workspaces/runtime-registry.ts'
import { apiError,json,readJson,zodReason } from './responses.ts'
import {
  buildSimulationRunActorForAccess,
} from './simulation-run-routes.ts'
import {
  composeProcedureRunView,
  composeProcedureRunReadView,
  composeProcedureStepView,
  projectProcedureStepGuidance,
  procedureStepNotFoundCode,
  procedureStepReadViewSchema,
  procedureRunReadViewSchema,
  procedureStepViewSchema,
  type ProcedureStepView,
  type ProcedureRunReadView,
  type ProcedureStepViewPorts,
} from '../../features/procedures/step-view.ts'

const WORLD_MODULE_ID = moduleIdSchema.parse('world')

/** A refusal a validator named with its own code (e.g. a role Run's Pack check); otherwise invalid_request. */
const zodErrorCode = (error: z.ZodError): string => {
  for (const issue of error.issues) {
    const code = issue.code === 'custom' ? (issue.params as { readonly code?: unknown } | undefined)?.code : undefined
    if (typeof code === 'string') return code
  }
  return 'invalid_request'
}

export const worldModuleManifest = workspaceModuleManifestSchema.parse({
  module: {
    id: WORLD_MODULE_ID,
    title: 'World',
    description: 'Shared scenarios, Simulation Runs, operational state, and simulation mechanics.',
  },
  endpoints: {
    workspace: '/internal/workspaces/{workspaceId}',
    definitions: '/internal/workspaces/{workspaceId}/definitions',
    resources: '/internal/workspaces/{workspaceId}/resources',
    capabilities: '/internal/workspaces/{workspaceId}/capabilities',
    invoke: '/internal/workspaces/{workspaceId}/capabilities/{capabilityId}/invoke',
    featuredDefinitions: '/internal/featured-definitions',
    activity: '/internal/activity',
  },
  ui: {
    workspace: '/workspaces/{workspaceId}/world',
  },
})

/**
 * Serves World's featured and listed Scenarios from bundled memory. It takes no Workspace
 * registry, so a landing page reading it never loads a Workspace runtime.
 */
export const handleWorldFeaturedDefinitions = (
  request: Request,
  url: URL,
  featured: ModuleFeaturedDefinitionCollection,
): Response | null =>
  url.pathname === worldModuleManifest.endpoints.featuredDefinitions && request.method === 'GET' ? json(featured) : null

const simulationsLabel = (count: number): string => `${count} ${count === 1 ? 'simulation' : 'simulations'}`

/** A Workspace's Simulation Run facts for people; a Workspace with none is left out. */
const workspaceActivityOf = (activity: WorldWorkspaceActivity): ReadonlyArray<ModuleWorkspaceActivity> => {
  const items = [
    ...(activity.advancingRuns === 0 ? [] : [{
      key: 'simulations-running', label: `${simulationsLabel(activity.advancingRuns)} running`, count: activity.advancingRuns, active: true,
    }]),
    ...(activity.storedRuns === 0 ? [] : [{
      key: 'simulations', label: simulationsLabel(activity.storedRuns), count: activity.storedRuns, active: false,
    }]),
  ]
  return items.length === 0 ? [] : [{ workspaceId: activity.workspaceId, items }]
}

/**
 * Serves, per provisioned Workspace, how many Simulation Runs advance now and
 * how many are stored. It reads memory and one Run directory listing per
 * Workspace, so polling it never loads a Workspace runtime or a Run.
 */
export const handleWorldActivity = async (
  request: Request,
  url: URL,
  workspaces: WorldWorkspaceRuntimeRegistry,
): Promise<Response | null> => {
  if (url.pathname !== worldModuleManifest.endpoints.activity || request.method !== 'GET') return null
  try {
    const activity = await workspaces.activity()
    return json(moduleActivitySchema.parse({ workspaces: activity.flatMap(workspaceActivityOf) }))
  } catch (error) {
    // One unreadable Workspace fails the whole answer visibly, as World's own error, never as Bun's error page.
    console.error('World activity could not be read', error)
    return apiError(500, 'activity_unavailable', `World activity could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const lifecycleInputSchema = z.object({ workspaceId: workspaceIdSchema }).strict()
const emptyInputSchema = z.object({}).strict()
const scenarioAuthoringDescribeInputSchema = z.object({
  packIds: z.array(z.string().trim().min(1).max(128)).min(1).optional(),
  detail: scenarioAuthoringDetailSchema.default('catalog'),
  selection: scenarioAuthoringSelectionSchema.optional(),
}).strict().superRefine((input, context) => {
  if (input.detail === 'semantic' && input.packIds?.length !== 1) context.addIssue({ code: 'custom', path: ['packIds'], message: 'Semantic detail requires exactly one selected Pack' })
  if (input.selection !== undefined && input.detail !== 'semantic') context.addIssue({ code: 'custom', path: ['selection'], message: 'Selection applies only to semantic detail' })
})
const runScenarioSourceSchema = z.object({ source: scenarioDefinitionSchema, definition: workspaceDefinitionRevisionReferenceSchema }).strict()
const readObjectInputSchema = z.object({
  objectId: z.string().trim().min(1).max(128),
}).strict()
const searchObjectsInputSchema = z.object({
  packId: z.string().trim().min(1).max(128).optional(),
  kind: z.string().trim().min(1).max(128).optional(),
  status: z.string().trim().min(1).max(128).optional(),
  lifecycle: z.enum(['active', 'inactive', 'resolved', 'removed']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  text: z.string().trim().max(256).optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(200).default(50),
}).strict()
const readChangesInputSchema = z.object({
  afterSequence: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(500).default(100),
}).strict()
const procedureCatalogInputSchema = z.object({
  sourceId: procedureSourceIdSchema.optional(),
  refresh: z.boolean().default(false),
}).strict()
const procedureStepReadInputSchema = z.object({
  runId: procedureRunIdSchema.optional().describe('A procedure Run, as world.procedure.runs.list lists it; omit for the one active Run you drive.'),
  stepId: procedureStepIdSchema.optional().describe('A step of the run\'s procedure; omit for its current step.'),
  includeGuidance: z.boolean().optional().describe('False omits repeated static instructions, branch definitions and tag descriptions. All current facts and the exact pinned step.definition reference remain; default true. Use only after reading that exact step/source guidance.'),
}).strict()
const procedureRunReadInputSchema = procedureStepReadInputSchema.pick({ runId: true })
// Response preference belongs to this API, never the canonical transition command.
const procedureTransitionInputSchema = procedureRunTransitionPayloadSchema.extend({
  nextDetail: z.enum(['full', 'state']).optional().describe('Default full. State returns the same canonical control-state view as procedure.run.read, with observationsAcquired:false and no post-commit Pack observation. Read full guidance on a new step/source and acquire physical evidence separately.'),
}).strict()
const procedureTransitionAnswerSchema = z.discriminatedUnion('ok', [
  procedureTransitionResultSchema.options[0].extend({ next: z.union([procedureStepViewSchema, procedureRunReadViewSchema]).optional() }),
  procedureTransitionResultSchema.options[1],
])
const procedureTransitionApiDescription = 'Input {runId, stepId, branchIndex, basis, evidenceTagIds?, nextDetail?}. Atomically follows an exact authored local-step, transfer, retry, END or ABORT branch from the pinned procedure. AI selects only its current step on a Run it drives; World reacquires the complete authored criterion at commit and refuses unknown, inapplicable or contradicted evidence. On a document marked ai-workable, a branch with limits needs them met; a branch with no limit that stays in the document is a judgement, taken on a stated basis unless a reading on the step\'s lines is unbound, bad or stale; a no-limit transfer, END and every answer to a no-limit step that can transfer are refused, so ask a person with world.procedure.run.request-input. Acquire fresh native criterion evidence through step.branchAssessments or its exact pinned declared query. Inspect the full step on deviation, unknown evidence or new step/source identity. Optional citations are recorded and never refused; World retains full criterion proof independently. A person selecting off the current step of an AI-driven Run takes over. Transfers preserve source placekeeping and hand the driver to the destination; they are not completed recovery. An accepted result has a compact exact decision/event receipt and view for world.procedure.decision.read to retrieve immutable full proof. For AI, next normally carries the full next step, or the Run after END. nextDetail:"state" instead returns the same canonical control-state view as world.procedure.run.read: source, driver, current step, complete current note and proof/definition references, with observationsAcquired:false and no second Pack acquisition. State is not current physical evidence. Read full guidance when step/source changes and acquire physical facts separately. The response preference changes neither admission nor the canonical command, decision or proof. An unavailable post-commit view is reported as nextUnavailable; the accepted decision still stands. A step is finished only when this call is accepted.'
const procedureEvidenceInputSchema = z.object({
  sourceId: procedureSourceIdSchema.optional(),
  sourceRevision: sourceRevisionSchema,
  sourcePath: sourceDocumentPathSchema,
  section: z.string().min(1).optional(),
  startLine: z.number().int().positive().optional(),
  lineCount: z.number().int().positive().optional(),
}).strict()
const procedureEvidenceOutputSchema = z.object({
  revision: sourceRevisionSchema, path: sourceDocumentPathSchema, title: z.string(),
  headings: z.array(z.object({ title: z.string(), anchor: z.string(), line: z.number().int(), level: z.number().int() })),
  parent: z.string().nullable(), children: z.array(z.object({ path: z.string(), title: z.string(), summary: z.string(), parent: z.string().nullable(), hub: z.boolean() })),
  startLine: z.number().int().positive(), endLine: z.number().int().positive(), totalLines: z.number().int().positive(),
  content: z.string(), nextLine: z.number().int().positive().optional(), section: z.string().optional(), sectionComplete: z.boolean().optional(),
})
const procedureDocumentInputSchema = z.object({
  sourceId: procedureSourceIdSchema.optional(),
  procedureId: procedureIdSchema,
  sourceRevision: sourceRevisionSchema.optional(),
  sourcePath: sourceDocumentPathSchema.optional(),
  stepId: procedureStepIdSchema.optional().describe('An exact step id from this document; returns that step and its referenced tag definitions, retaining document context and cross-step targets.'),
  includeSource: z.boolean().default(false).describe('Include the complete original Markdown as well as parsed content only when source inspection needs it.'),
}).strict().superRefine((input, ctx) => {
  if (input.sourcePath !== undefined && input.sourceRevision === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'sourcePath requires sourceRevision',
    })
  }
})
const procedureDocumentReadSchema = procedureDocumentSchema.omit({ rawMarkdown: true }).extend({
  rawMarkdown: z.string().optional(),
  totalSteps: z.number().int().nonnegative(),
  totalTags: z.number().int().nonnegative(),
  selectedStepId: procedureStepIdSchema.optional(),
})
const historyTimestampSchema = z.string().datetime({ offset: true })
const listHistorySeriesInputSchema = z.object({
  runtimeId: z.string().trim().min(1).max(128).optional(),
  subjectId: z.string().trim().min(1).max(128).optional(),
  signalId: z.string().trim().min(1).max(512).optional(),
  text: z.string().trim().min(1).max(256).describe('Literal metadata search: every whitespace-separated term must match. Use one signal concept per query and batch separate focused queries for different series.').optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().positive().max(500).default(30).describe('Page size. Start small after filtering and request another page only when hasMore and the task needs it.'),
}).strict()
const readHistorySamplesInputSchema = recordingSeriesQuerySchema.safeExtend({
  runtimeId: z.string().trim().min(1).max(128),
  seriesId: z.string().trim().min(1).max(128),
  limit: z.number().int().positive().max(10_000).default(500).describe('Raw page size only; not a summary or tool-use limit.'),
})
const createScenarioInputSchema = z.object({ source: scenarioDefinitionSchema }).strict()
const setAgentRestrictionsInputSchema = z.object({
  restrictions: agentRestrictionsSchema,
  expectedRevision: z.number().int().nonnegative(),
}).strict()
const scenarioWriteInputJsonSchema = z.toJSONSchema(createScenarioInputSchema, { unrepresentable: 'any' })

import { scenarioPreviewSchema,scenarioWriteResultSchema } from '../scenarios/authoring-preview.ts'

const scenarioStartInputSchema = z.object({ playback: z.literal('playing').optional() }).strict()

const scenarioStartResultSchema = z.object({
  id: simulationRunIdSchema,
  uiPath: z.string().min(1),
}).strict()

const definitionDeleteResultSchema = z.object({
  deleted: z.literal(true),
  definitionId: z.string().min(1),
}).strict()

const simulationRunDeleteResultSchema = z.object({
  deleted: z.literal(true),
  simulationRunId: simulationRunIdSchema,
}).strict()

const simulationRunSummarySchema = z.object({
  id: simulationRunIdSchema,
  name: z.string().trim().min(1).max(256).nullable(),
  title: z.string().trim().min(1).max(256),
  scenarioId: z.string().min(1).nullable(),
  scenarioTitle: z.string().min(1).nullable(),
  scenarioRevisionId: z.string().min(1).nullable(),
  createdAt: isoTimestampSchema.nullable(),
  loaded: z.boolean(),
  snapshotSeq: z.number().int().nonnegative().nullable(),
  objectCount: z.number().int().nonnegative().nullable(),
  clock: simulationClockStateSchema.nullable(),
  activeCapabilityIds: z.array(z.string().min(1)),
  origin: runCopyOriginSchema.nullable(),
  loadError: z.string().min(1).optional(),
}).strict()

const operationalObjectSummarySchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  packId: z.string().min(1),
  label: z.string().min(1),
  lifecycle: z.string().min(1),
  revision: z.number().int().nonnegative(),
  status: z.string().min(1),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  intent: z.string().min(1).optional(),
  updatedAt: isoTimestampSchema,
}).strict()

const objectSearchResultSchema = z.object({
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  objects: z.array(operationalObjectSummarySchema),
}).strict()

const simulationChangesSchema = z.object({
  afterSequence: z.number().int().nonnegative(),
  currentSequence: z.number().int().nonnegative(),
  events: z.array(simulationRunEventSchema),
  /** Events of the page an AI caller does not learn of (an injected fault's command and its result), counted only. */
  withheld: z.number().int().positive().optional(),
  hasMore: z.boolean(),
  nextSequence: z.number().int().nonnegative(),
}).strict()

const simulationHistorySeriesSchema = z.object({
  status: runHistorianStatusSchema.nullable(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  series: z.array(recordingSeriesDescriptorSchema.extend({ runtimeId: z.string().min(1) }).strict()),
}).strict()

const compactHistorySampleSchema = recordingSampleSchema.omit({ seriesId: true }).extend({
  sequence: z.number().int().positive(),
}).strict()

const simulationHistoryWindowSchema = z.object({
  series: recordingSeriesDescriptorSchema.extend({ runtimeId: z.string().min(1) }).strict(),
  windowSummary: z.object({
    sampleCount: z.number().int().nonnegative(),
    seriesCount: z.number().int().nonnegative(),
    qualityCounts: z.object({ good: z.number().int().nonnegative(), uncertain: z.number().int().nonnegative(), bad: z.number().int().nonnegative() }).strict(),
    firstSample: compactHistorySampleSchema.nullable(),
    lastSample: compactHistorySampleSchema.nullable(),
    distinctValueCount: z.number().int().nonnegative(),
    numericMinimum: z.number().finite().nullable(),
    numericMaximum: z.number().finite().nullable(),
    numericAverage: z.number().finite().nullable().describe('Sample-weighted arithmetic mean, including every retained numeric sample quality; not a time-weighted or continuous-process average.'),
  }).strict(),
  retainedFromSequence: z.number().int().positive().nullable(),
  retainedFromObservedAt: historyTimestampSchema.nullable(),
  retainedToObservedAt: historyTimestampSchema.nullable(),
  retainedFromSimulationTime: historyTimestampSchema.nullable(),
  retainedToSimulationTime: historyTimestampSchema.nullable(),
  retentionGap: z.boolean(),
}).strict()
const simulationHistorySamplesSchema = z.discriminatedUnion('mode', [
  simulationHistoryWindowSchema.extend({ mode: z.literal('summary') }),
  simulationHistoryWindowSchema.extend({ mode: z.literal('raw'), samples: z.array(compactHistorySampleSchema), hasMore: z.boolean(), nextBeforeSequence: z.number().int().positive().nullable() }),
])

const SCENARIO_DEFINITION_TYPE = 'world.scenario'

const scenarioUiPath = (workspaceId: string, scenarioId: string, revisionId: string): string =>
  `/workspaces/${encodeURIComponent(workspaceId)}/world/scenarios/new?definition=${encodeURIComponent(scenarioId)}&revision=${encodeURIComponent(revisionId)}`

const definitionsFor = async (registry: SimulationRunRegistry) => {
  const scenarios = await registry.listScenarios()
  return moduleDefinitionCollectionSchema.parse({
    definitions: scenarios.map(scenario => ({
      ref: {
        workspaceId: registry.workspaceId,
        moduleId: WORLD_MODULE_ID,
        type: SCENARIO_DEFINITION_TYPE,
        id: scenario.id,
      },
      title: scenario.title,
      ...(scenario.description === undefined ? {} : { description: scenario.description }),
      uiPath: scenarioUiPath(registry.workspaceId, scenario.id, scenario.currentRevisionId),
      currentRevisionId: scenario.currentRevisionId,
      capabilityIds: worldCapabilities.idsForDefinitionType(SCENARIO_DEFINITION_TYPE),
      inspectionCapabilityId: 'world.scenario.inspect',
      primaryCapabilityId: 'world.scenario.start',
      deleteCapabilityId: 'world.scenario.delete',
    })),
  }).definitions
}

const resourcesFor = async (registry: SimulationRunRegistry): Promise<ReadonlyArray<ModuleResourceDescriptor>> => {
  const observedAt = new Date().toISOString()
  const simulationRuns = await registry.listKnown()
  const executionByRun = new Map(await Promise.all(simulationRuns
    // The manifest is visible before startup writes the first clock. A
    // concurrent catalogue read must still describe all the other Runs.
    .filter(simulationRun => simulationRun.loadError === undefined && simulationRun.clock !== null)
    .map(async simulationRun => [simulationRun.id, await registry.executionOverview(simulationRun.id)] as const)))
  const runRef = (id: string) => ({
    workspaceId: registry.workspaceId,
    moduleId: WORLD_MODULE_ID,
    type: 'world.simulation-run' as const,
    id,
  })
  const familyRef = (id: string) => ({
    workspaceId: registry.workspaceId,
    moduleId: WORLD_MODULE_ID,
    type: 'world.run-family' as const,
    id,
  })
  type ListedRun = (typeof simulationRuns)[number]
  const families = new Map<string, ListedRun[]>()
  const copiesBySource = new Map<string, ListedRun[]>()
  for (const run of simulationRuns) {
    const familyId = run.origin?.familyId ?? run.id
    const family = families.get(familyId)
    if (family) family.push(run)
    else families.set(familyId, [run])
    if (run.origin !== null) {
      const siblings = copiesBySource.get(run.origin.sourceRunId)
      if (siblings) siblings.push(run)
      else copiesBySource.set(run.origin.sourceRunId, [run])
    }
  }
  return moduleResourceCollectionSchema.parse({
    resources: [
      ...[...families].map(([familyId, members]) => {
        const original = members.find(member => member.id === familyId)
        const oldest = [...members].sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? ''))[0]!
        return {
          ref: familyRef(familyId),
          title: `${original?.title ?? oldest.title} · Run family`,
          description: 'The original simulation and its independent what-if copies.',
          links: members.map(member => ({ rel: 'contains', ref: runRef(member.id), title: member.title })),
          capabilityIds: [],
          summary: [{ key: 'member-count', label: 'Runs', kind: 'count' as const, value: members.length }],
          observedAt,
        }
      }),
      ...simulationRuns.map(simulationRun => {
      const viewers = registry.leaseSummary(simulationRun.id).leasesByKind.realtime
      const execution = executionByRun.get(simulationRun.id)
      const status = simulationRun.loadError !== undefined || simulationRun.clock === null
        ? 'Unavailable'
        : execution?.playback === 'playing' && execution.pace === 'maximum'
          ? `Fast-forward · ${execution.acceleration?.measuredSpeed.toFixed(1) ?? '0.0'}×`
          : execution?.playback === 'paused'
            ? 'Paused'
            : 'Running'
      return {
        ref: {
          workspaceId: registry.workspaceId,
          moduleId: WORLD_MODULE_ID,
          type: 'world.simulation-run',
          id: simulationRun.id,
        },
        title: simulationRun.title,
        ...(simulationRun.loadError === undefined ? {} : { description: simulationRun.loadError }),
        ...(simulationRun.scenarioId === null || simulationRun.scenarioRevisionId === null ? {} : {
          sourceDefinition: {
            workspaceId: registry.workspaceId,
            moduleId: WORLD_MODULE_ID,
            type: SCENARIO_DEFINITION_TYPE,
            id: simulationRun.scenarioId,
            revisionId: simulationRun.scenarioRevisionId,
          },
        }),
        links: [
          { rel: 'member-of', ref: familyRef(simulationRun.origin?.familyId ?? simulationRun.id) },
          ...(simulationRun.origin === null ? [] : [{ rel: 'copy-of', ref: runRef(simulationRun.origin.sourceRunId) }]),
          ...(copiesBySource.get(simulationRun.id) ?? [])
            .map(candidate => ({ rel: 'copy', ref: runRef(candidate.id), title: candidate.title })),
        ],
        uiPath: `/workspaces/${encodeURIComponent(registry.workspaceId)}/world/runs/${encodeURIComponent(simulationRun.id)}`,
        // A role Run offers no AI restrictions and no Inspect: AI is refused on
        // it, and the Host renders those controls only from these fields.
        capabilityIds: [
          ...worldCapabilities.idsForResourceType('world.simulation-run'),
          ...simulationRun.activeCapabilityIds,
        ].filter(capabilityId => simulationRun.roles === null || !hiddenInRoleRun(capabilityId)),
        ...(simulationRun.roles === null ? { inspectionCapabilityId: 'world.simulation-run.inspect' } : {}),
        deleteCapabilityId: 'world.simulation-run.delete',
        renameCapabilityId: 'world.simulation-run.rename',
        summary: [
          ...(simulationRun.createdAt === null ? [] : [{
            key: 'started-at',
            label: 'Started',
            kind: 'timestamp' as const,
            value: simulationRun.createdAt,
          }]),
          { key: 'status', label: 'Status', kind: 'status' as const, value: status },
          ...(simulationRun.origin === null ? [] : [{
            key: 'lineage', label: 'Lineage', kind: 'status' as const, value: 'What-if copy',
          }]),
          { key: 'viewer-count', label: 'Viewers', kind: 'count' as const, value: viewers },
          ...(simulationRun.roles === null ? [] : [{
            key: 'roles', label: 'Roles', kind: 'count' as const, value: simulationRun.roles.roles.length,
          }]),
          // A sided Run's object count would tell every reader how much each side has.
          ...(simulationRun.objectCount === null || simulationRun.roles?.sides !== undefined ? [] : [{
            key: 'object-count',
            label: 'Objects',
            kind: 'count' as const,
            value: simulationRun.objectCount,
          }]),
        ],
        observedAt,
      }
    }),
    ],
  }).resources
}

const requireScenarioDefinitionId = (
  invocation: z.infer<typeof moduleCapabilityInvocationSchema>,
): string => {
  if (invocation.definition === undefined) throw new Error('Scenario Capability requires a Definition')
  if (invocation.definition.type !== SCENARIO_DEFINITION_TYPE) throw new Error('Capability requires a World Scenario Definition')
  return invocation.definition.id
}

const requireSimulationRunResource = (
  invocation: z.infer<typeof moduleCapabilityInvocationSchema>,
): ReturnType<typeof simulationRunIdSchema.parse> => {
  if (invocation.resource === undefined) throw new Error('Simulation Run Capability requires a Resource')
  if (invocation.resource.type !== 'world.simulation-run') throw new Error('Capability requires a World Simulation Run Resource')
  return simulationRunIdSchema.parse(invocation.resource.id)
}

const countBy = (values: ReadonlyArray<string>): Readonly<Record<string, number>> => {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)))
}

const summarizeOperationalObject = (object: OperationalObject) => ({
  id: object.id,
  kind: object.kind,
  packId: object.packId,
  label: object.label,
  lifecycle: object.lifecycle,
  revision: object.revision,
  status: object.operational.status,
  ...(object.operational.priority === undefined ? {} : { priority: object.operational.priority }),
  ...(object.operational.intent === undefined ? {} : { intent: object.operational.intent }),
  updatedAt: object.timestamps.updatedAt,
})

const serializableInspection = (value: unknown) =>
  inspectionViewSchema.parse(JSON.parse(JSON.stringify(value)) as unknown)

// Installed Capability definitions are immutable; runtime state is not cached.
// A replacement/installation has a new definition identity and is compiled anew.
const runtimeDescriptorCache = new WeakMap<object, ModuleCapabilityDescriptor>()
const runtimeCapabilityDescriptorsFor = (
  registry: SimulationRunRegistry,
): ReadonlyArray<ModuleCapabilityDescriptor> => {
  const byId = new Map<string, ModuleCapabilityDescriptor>()
  for (const { capability } of registry.installedCapabilities.filter(entry => isPublicCapability(entry.capability))) {
    const descriptor = runtimeDescriptorCache.get(capability) ?? moduleCapabilityCollectionSchema.parse({ capabilities: [{
      id: capability.id,
      moduleId: WORLD_MODULE_ID,
      kind: capability.kind,
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: capability.title,
      description: capability.id === procedureRunTransitionCommandKind
        ? procedureTransitionApiDescription : capability.description,
      ...(capability.searchTerms === undefined ? {} : { searchTerms: capability.searchTerms }),
      risk: capability.risk,
      idempotent: capability.idempotent,
      ...(capability.kind === 'command' ? { acceptsIdempotencyKey: true as const } : {}),
      ...(capability.schedulable === undefined ? {} : { schedulable: capability.schedulable }),
      ...(capability.publishes === undefined ? {} : { publishes: [...capability.publishes] }),
      inputSchema: capabilityJsonSchema(capability.id === procedureRunTransitionCommandKind ? procedureTransitionInputSchema : capability.input),
      outputSchema: capabilityJsonSchema(capability.id === procedureRunTransitionCommandKind ? procedureTransitionAnswerSchema : capability.output),
    }] }).capabilities[0]!
    runtimeDescriptorCache.set(capability, descriptor)
    const existing = byId.get(descriptor.id)
    if (existing && JSON.stringify(existing) !== JSON.stringify(descriptor)) {
      throw new Error(`alternative Pack Runtimes disagree on Capability ${descriptor.id}`)
    }
    byId.set(descriptor.id, descriptor)
  }
  return [...byId.values()].sort((left, right) => left.id.localeCompare(right.id))
}

const workspacePackCapabilityDescriptorsFor = (registry: SimulationRunRegistry): ReadonlyArray<ModuleCapabilityDescriptor> => moduleCapabilityCollectionSchema.parse({ capabilities: registry.workspaceCapabilities.map(capability => ({
  id: capability.id, moduleId: WORLD_MODULE_ID, kind: capability.kind, scope: { kind: 'workspace' },
  title: capability.title, description: capability.description, risk: capability.risk, idempotent: capability.idempotent,
  ...(capability.searchTerms === undefined ? {} : { searchTerms: capability.searchTerms }),
  inputSchema: capabilityJsonSchema(capability.input), outputSchema: capabilityJsonSchema(capability.output),
})) }).capabilities

const scenarioSections = (definition: {
  readonly objectives?: ReadonlyArray<string>
  readonly packs: ReadonlyArray<string>
  readonly packRuntimes: Readonly<Record<string, unknown>>
  readonly packConfigs: Readonly<Record<string, unknown>>
  readonly connections: ReadonlyArray<unknown>
  readonly recording: ReadonlyArray<unknown>
  readonly world: unknown
  readonly initialObjects: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly packId: string
    readonly label: string
    readonly lifecycle: string
    readonly operational: { readonly status: string }
  }>
  readonly view: unknown
  readonly timeline?: unknown
}) => [{
  id: 'scenario-setup',
  title: 'Scenario setup',
  data: {
    objectives: definition.objectives ?? [],
    world: definition.world,
    view: definition.view,
  },
}, {
  id: 'packs-and-runtimes',
  title: 'Packs and runtime configuration',
  data: {
    packs: definition.packs,
    packRuntimes: definition.packRuntimes,
    packConfigs: definition.packConfigs,
    recording: definition.recording,
    connections: definition.connections,
  },
}, {
  id: 'assets',
  title: 'Initial assets',
  description: 'Initial operational assets compiled from the Scenario Items above.',
  data: {
    summary: {
      operationalObjects: definition.initialObjects.length,
      byPack: countBy(definition.initialObjects.map(object => object.packId)),
      byKind: countBy(definition.initialObjects.map(object => object.kind)),
    },
    operationalObjects: definition.initialObjects,
  },
}, {
  id: 'timeline',
  title: 'Scenario timeline',
  description: 'Configured future cues are shown here for design inspection; agent-safe Simulation Context remains separate.',
  data: definition.timeline ?? { cues: [] },
}]

type ApiRunRuntime = Awaited<ReturnType<SimulationRunRegistry['load']>>
type ApiInvocation = z.infer<typeof moduleCapabilityInvocationSchema>

// Projections must respect the same exact-subject inspection boundary as live
// queries. A procedure's comments and branch evidence can contain plant readings.
const deniedInspectionSubjects = (runtime: ApiRunRuntime, invocation: ApiInvocation): ReadonlySet<string> => {
  const snapshot = runtime.snapshot()
  const policy = runtime.inspectionPolicy(buildSimulationRunActorForAccess(invocation.access))
  const direct = invocation.access.actor.kind === 'ai' ? snapshot.scenario?.agentRestrictions.objects.filter(entry => entry.deny.includes('inspect')).map(entry => String(entry.objectId)) ?? [] : []
  return new Set([...direct, ...snapshot.objects.filter(object => !policy.canInspect(object.id)).map(object => String(object.id))])
}

const visibleProcedureState = (runtime: ApiRunRuntime, invocation: ApiInvocation) => {
  const procedures = runtime.snapshot().procedures ?? { runs: [] }
  const denied = deniedInspectionSubjects(runtime, invocation)
  return denied.size === 0 ? procedures : { runs: procedures.runs.filter(run => !denied.has(run.scope.plantId)) }
}

const procedureStepViewError = (status: number, code: string, message: string): Error =>
  Object.assign(new Error(message), { status, code })

// "Continue" names no Run: the one active Run its caller drives, if exactly one.
const drivenActiveRun = (runtime: ApiRunRuntime, invocation: ApiInvocation) => {
  const caller = buildSimulationRunActorForAccess(invocation.access).id
  const runs = visibleProcedureState(runtime, invocation).runs
  const driven = runs.filter(run => run.status === 'active' && run.driver?.actorId === caller)
  if (driven.length === 1) return driven[0]!
  const name = (run: typeof runs[number]) => `${run.procedureId} on ${run.scope.label ?? run.scope.plantId} (${run.runId})`
  if (driven.length > 1) throw procedureStepViewError(409, 'procedure_run_ambiguous', `You drive ${driven.length} active procedure runs: ${driven.map(name).join('; ')}. Name runId.`)
  const active = runs.filter(run => run.status === 'active')
  throw procedureStepViewError(404, 'procedure_run_not_found', active.length === 0
    ? 'You drive no active procedure run, and none is active; start one with world.procedure.run.start.'
    : `You drive no active procedure run. Active: ${active.map(run => `${name(run)}${run.driver === undefined ? ', nobody drives' : run.driver.kind === 'person' ? ', a person drives' : ', another AI agent drives'}`).join('; ')}. Name runId, and claim it first to work it.`)
}

/**
 * A procedure Run's step as its caller may read it: one shared builder for
 * step.read and for the step an AI agent's accepted transition leads to.
 */
const procedureStepViewFor = async (
  registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation,
  input: { readonly runId?: string | undefined; readonly stepId?: string | undefined },
  mode: 'step' | 'next',
): Promise<ProcedureStepView> => {
  const run = input.runId === undefined ? drivenActiveRun(runtime, invocation) : runtime.snapshot().procedures?.runs.find(candidate => candidate.runId === input.runId)
  if (!run) throw procedureStepViewError(404, 'procedure_run_not_found', `No procedure run ${input.runId} in this Simulation Run; world.procedure.runs.list lists them.`)
  if (deniedInspectionSubjects(runtime, invocation).has(run.scope.plantId)) {
    throw procedureStepViewError(403, 'agent_access_restricted', `AI inspection access is restricted for: ${run.scope.plantId}`)
  }
  const document = await runtime.procedureDocument({
    sourceId: run.sourceId, procedureId: run.procedureId, sourceRevision: run.sourceRevision, sourcePath: run.sourcePath,
  })
  const actor = buildSimulationRunActorForAccess(invocation.access)
  const ports: ProcedureStepViewPorts = {
    sequence: () => runtime.snapshot().seq,
    events: () => runtime.events(),
    clock: () => {
      const clock = runtime.snapshot().clock
      if (!clock) throw new Error('Simulation Run clock is not initialized')
      return { ...clock, paused: !registry.isAdvancing(runtime.id) }
    },
    observations: () => runtime.procedureObservations(actor, run.scope.plantId),
  }
  // A transfer or END leaves no step of this run to work.
  if (mode === 'next' && run.status !== 'active') return composeProcedureRunView({ run, document, ports })
  try {
    return await composeProcedureStepView({ run, document, ports, ...(input.stepId === undefined ? {} : { stepId: input.stepId }) })
  } catch (error) {
    if (error instanceof Error && (error as Error & { code?: string }).code === procedureStepNotFoundCode) throw procedureStepViewError(404, procedureStepNotFoundCode, error.message)
    throw error
  }
}

/** Source lookup may await; read canonical state only after it, with one clock/sequence frame. */
const procedureRunReadViewFor = async (
  registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation,
  input: { readonly runId?: string | undefined },
): Promise<ProcedureRunReadView> => {
  const initial = input.runId === undefined ? drivenActiveRun(runtime, invocation)
    : runtime.snapshot().procedures?.runs.find(candidate => candidate.runId === input.runId)
  if (!initial) throw procedureStepViewError(404, 'procedure_run_not_found', `No procedure run ${input.runId} in this Simulation Run; world.procedure.runs.list lists them.`)
  const pin = { runId: initial.runId, sourceId: initial.sourceId, procedureId: initial.procedureId,
    sourceRevision: initial.sourceRevision, sourcePath: initial.sourcePath }
  if (deniedInspectionSubjects(runtime, invocation).has(initial.scope.plantId)) {
    throw procedureStepViewError(403, 'agent_access_restricted', `AI inspection access is restricted for: ${initial.scope.plantId}`)
  }
  const { runId: _runId, ...definitionPin } = pin
  const document = await runtime.procedureDocument(definitionPin)
  const snapshot = runtime.snapshot()
  const run = input.runId === undefined ? drivenActiveRun(runtime, invocation)
    : snapshot.procedures?.runs.find(candidate => candidate.runId === input.runId)
  if (!run) throw procedureStepViewError(404, 'procedure_run_not_found', `Procedure run ${pin.runId} is no longer retained.`)
  if (run.runId !== pin.runId || run.sourceId !== pin.sourceId || run.procedureId !== pin.procedureId
    || run.sourceRevision !== pin.sourceRevision || run.sourcePath !== pin.sourcePath) {
    throw procedureStepViewError(409, 'procedure_run_changed', 'The selected procedure or pinned source changed during the read. Resolve and read its current state again.')
  }
  if (deniedInspectionSubjects(runtime, invocation).has(run.scope.plantId)) {
    throw procedureStepViewError(403, 'agent_access_restricted', `AI inspection access is restricted for: ${run.scope.plantId}`)
  }
  if (!snapshot.clock) throw new Error('Simulation Run clock is not initialized')
  const clock = { currentTime: snapshot.clock.currentTime, paused: !registry.isAdvancing(runtime.id) }, events = runtime.events()
  return composeProcedureRunReadView({ run, document, ports: { sequence: () => snapshot.seq, clock: () => clock, events: () => events } })
}

// A transfer hands the work on with its driver: the destination Run its
// caller now drives, where the transferred step's branch led; else the Run.
const procedureRunWorkedAfter = (runtime: ApiRunRuntime, invocation: ApiInvocation, runId: string): string => {
  const runs = visibleProcedureState(runtime, invocation).runs
  const run = runs.find(candidate => candidate.runId === runId)
  if (run?.status !== 'transferred') return runId
  const decision = run.stepStates.find(state => state.stepId === run.currentStepId)?.decision
  if (decision?.targetKind !== 'procedure') return runId
  const caller = buildSimulationRunActorForAccess(invocation.access).id
  const destination = runs.find(candidate => candidate.status === 'active' && candidate.sourceId === run.sourceId
    && candidate.procedureId === decision.target && sameProcedureScope(candidate.scope, run.scope) && candidate.driver?.actorId === caller)
  return destination?.runId ?? runId
}

// An AI agent's accepted transition answers with the step it leads to, so the
// agent decides that step without another read; after a transfer, the
// destination's current step. The command stands whatever this read finds.
const nextProcedureStep = async (registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation, runId: string, after: string): Promise<{ readonly next: ProcedureStepView } | { readonly nextUnavailable: string }> => {
  try {
    return { next: await procedureStepViewFor(registry, runtime, invocation, { runId: procedureRunWorkedAfter(runtime, invocation, runId) }, 'next') }
  } catch (error) {
    return { nextUnavailable: `${after}; reading the run's current step failed: ${error instanceof Error ? error.message : String(error)}. Read it with world.procedure.run.step.read.` }
  }
}

const nextProcedureState = async (registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation, runId: string, after: string): Promise<{ readonly next: ProcedureRunReadView } | { readonly nextUnavailable: string }> => {
  try {
    return { next: await procedureRunReadViewFor(registry, runtime, invocation, { runId: procedureRunWorkedAfter(runtime, invocation, runId) }) }
  } catch (error) {
    return { nextUnavailable: `${after}; reading canonical procedure state failed: ${error instanceof Error ? error.message : String(error)}. Read it with world.procedure.run.read.` }
  }
}

// A start names its pin: the run, and the source revision it was started (or resumed) at.
const startedProcedureRun = async (registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation) => {
  const input = procedureRunStartPayloadSchema.parse(invocation.input)
  const run = runtime.snapshot().procedures?.runs.find(candidate => candidate.status === 'active' && candidate.procedureId === input.procedureId
    && candidate.scope.plantId === input.scope.plantId && (input.sourceId === undefined || candidate.sourceId === input.sourceId))
  if (!run) return { nextUnavailable: 'The start was accepted; its run is no longer active. world.procedure.runs.list lists runs.' }
  return {
    pinned: { runId: run.runId, sourceId: run.sourceId, sourceRevision: run.sourceRevision, sourcePath: run.sourcePath },
    ...(invocation.access.actor.kind === 'ai' ? await nextProcedureStep(registry, runtime, invocation, run.runId, 'The start was accepted') : {}),
  }
}

/**
 * The commands an AI caller does not learn of (D-88, D13): those a Capability withholds from agents (an injected
 * fault, as its Pack judges the payload), by command id over the whole journal. None for people.
 */
const withheldCommands = (registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation): ReadonlySet<string> => {
  if (invocation.access.actor.kind !== 'ai') return new Set()
  const withheld = new Map(registry.installedCapabilities.flatMap(({ capability }) => capability.withheldFromAgents === undefined ? [] : [[capability.id, capability.withheldFromAgents] as const]))
  return new Set(runtime.events().flatMap(event => event.type === 'command.issued' && withheld.get(event.command.kind)?.(event.command.payload) === true ? [event.command.id] : []))
}

/** A page of the journal as the caller may read it, and how many events it withholds from an AI caller (counted, never shown). */
const readableChangeEvents = (
  registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation,
  page: ReturnType<ApiRunRuntime['events']>,
): { readonly events: ReturnType<ApiRunRuntime['events']>; readonly withheld: number } => {
  const withheld = withheldCommands(registry, runtime, invocation)
  const kept = withheld.size === 0 ? page : page.filter(event => !(event.type === 'command.issued' && withheld.has(event.command.id)) && !(event.type === 'command.result' && withheld.has(event.result.commandId)))
  return { events: visibleChangeEvents(registry, runtime, invocation, kept), withheld: page.length - kept.length }
}

const visibleChangeEvents = (
  registry: SimulationRunRegistry, runtime: ApiRunRuntime, invocation: ApiInvocation,
  page: ReturnType<ApiRunRuntime['events']>,
): ReturnType<ApiRunRuntime['events']> => {
  const denied = deniedInspectionSubjects(runtime, invocation)
  if (denied.size === 0) return page
  // Resolve historical run ids from the committed journal, not only the live
  // projection: reset and object deletion remove runs, but not their evidence.
  const scopes = new Map(runtime.snapshot().procedures?.runs.map(run => [run.runId, run.scope.plantId]) ?? [])
  const journal = runtime.events()
  for (const event of journal) {
    if (event.type === 'procedure.run.started') scopes.set(event.run.runId, event.run.scope.plantId)
  }
  const deniedCommands = new Set(journal.filter(event => {
    if (event.type !== 'command.issued') return false
    const capability = registry.installedCapabilities.find(active => active.capability.id === event.command.kind)?.capability
    if ([...event.command.targetObjectIds, ...capability?.historyObjectIds?.(event.command.payload) ?? []].some(id => denied.has(id))) return true
    // Older procedure command envelopes did not declare their plant target.
    if (!event.command.kind.startsWith('world.procedure.') || typeof event.command.payload !== 'object' || event.command.payload === null) return false
    const payload = event.command.payload as { runId?: string; scope?: { plantId?: string } }
    const scope = payload.scope?.plantId ?? (payload.runId === undefined ? undefined : scopes.get(payload.runId))
    return scope !== undefined && denied.has(scope)
  }).flatMap(event => event.type === 'command.issued' ? [event.command.id] : []))
  return page.filter(event => {
    if (event.type === 'scenario.agent-restrictions.set') return false // Administrative subjects are not observation history.
    if (event.type === 'scenario.guidance.shown') return event.guidance.objectIds.every(id => !denied.has(id))
    if (event.type === 'scenario.objects.highlighted' || event.type === 'scenario.highlights.cleared') return (event.objectIds ?? []).every(id => !denied.has(id))
    if (event.type === 'procedure.run.started') return !denied.has(event.run.scope.plantId)
    if (event.type === 'procedure.run.reset') return !denied.has(event.scope.plantId)
    if (event.type.startsWith('procedure.') && 'runId' in event) {
      const scope = scopes.get(event.runId)
      return scope !== undefined && !denied.has(scope)
    }
    if (event.type === 'object.upserted') {
      const owner = runtime.packs().find(pack => pack.descriptor.id === event.object.packId)
      if (!owner) throw new Error(`No inspection owner for Pack ${event.object.packId}`)
      return !denied.has(event.object.id) && objectInspectionReferences(event.object, owner).every(id => !denied.has(id))
    }
    if (event.type === 'object.deleted' || event.type === 'telemetry.sampled') return !denied.has(event.objectId)
    if (event.type === 'command.issued') return !deniedCommands.has(event.command.id)
    if (event.type === 'command.result') return !deniedCommands.has(event.result.commandId)
    if (event.type === 'interaction.signal.received' || event.type === 'notification.emitted') {
      const interaction = event.type === 'interaction.signal.received' ? event.signal : event.notification
      return ![interaction.source, ...interaction.targets].some(endpoint => endpoint.kind === 'object' && denied.has(endpoint.id))
    }
    return true
  })
}

const worldCapabilities = createModuleCapabilityRegistry<SimulationRunRegistry, Response>(WORLD_MODULE_ID, [
  planningFactsCapability,
  ...engineeringCapabilities,
  ...guidanceCapabilities(),
  {
    descriptor: {
      id: 'world.map.symbols', moduleId: WORLD_MODULE_ID, kind: 'query', scope: { kind: 'workspace' },
      title: 'Discover map icons', description: 'Search the locally installed Lucide catalogue by name or semantic tags. Return canonical icon IDs for Pack map symbols; optionally request SVG artwork for up to 32 specific IDs. No external network access.',
      risk: 'read', idempotent: true, inputSchema: z.toJSONSchema(mapSymbolsInput, { io: 'input' }), outputSchema: z.toJSONSchema(mapSymbolsOutput),
    },
    invoke: async (_registry, invocation) => json({ result: searchMapSymbols(invocation.input) }),
  },
  {
    descriptor: {
      id: 'world.scenario-authoring.describe',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'workspace' },
      title: 'Describe Scenario Authoring',
      description: 'Discovers World Pack scenario inputs. Default catalog is compact; authoring returns machine schemas of selected Packs; editor returns form metadata. semantic requires exactly one packId and returns owner configuration/lifecycle guidance and one selected item or configuration schema; optional selection.itemTypeId and selection.path narrow to an item or field. Includes defaults/examples, schema units/limits and compatible choices without form layout. Preserves advanced fields through the Scenario source JSON.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(scenarioAuthoringDescribeInputSchema, { io: 'input' }),
      outputSchema: z.toJSONSchema(scenarioAuthoringDescriptionSchema),
    },
    invoke: async (registry, invocation) => {
      const input = scenarioAuthoringDescribeInputSchema.parse(invocation.input)
      const requested = new Set(input.packIds ?? registry.scenarioAuthoringCatalog.packs.map(pack => pack.id))
      const missing = [...requested].filter(packId => !registry.scenarioAuthoringCatalog.packs.some(pack => pack.id === packId))
      if (missing.length > 0) return apiError(400, 'scenario_authoring_pack_not_found', `Unknown Scenario authoring Pack${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`)
      const catalog = scenarioAuthoringCatalogSchema.parse({
        packs: registry.scenarioAuthoringCatalog.packs.filter(pack => requested.has(pack.id)),
        commands: registry.scenarioAuthoringCatalog.commands.filter(command => requested.has(command.packId)),
      })
      return json({ result: scenarioAuthoringDescriptionSchema.parse(describeScenarioAuthoring(catalog, input.detail, input.selection)) })
    },
  },
  {
    descriptor: {
      id: 'world.scenario.create',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'workspace' },
      title: 'Create Scenario',
      description: 'Validates and saves a new editable Scenario Definition as an immutable revision. It runs the same validation as world.scenario.preview, so a preview first is optional.',
      risk: 'write',
      idempotent: false,
      inputSchema: scenarioWriteInputJsonSchema,
      outputSchema: capabilityJsonSchema(scenarioWriteResultSchema),
    },
    invoke: async (registry, invocation) => {
      const input = createScenarioInputSchema.parse(invocation.input)
      try {
        const revision = await registry.createScenario(input.source)
        return json({ result: {
          definition: {
            workspaceId: registry.workspaceId,
            moduleId: WORLD_MODULE_ID,
            type: SCENARIO_DEFINITION_TYPE,
            id: revision.definitionId,
            revisionId: revision.id,
          },
          title: revision.document.title,
          uiPath: scenarioUiPath(registry.workspaceId, revision.definitionId, revision.id),
        } }, { status: 201 })
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Definition already exists:')) {
          return apiError(409, 'scenario_already_exists', error.message)
        }
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.scenario.preview',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'workspace' },
      title: 'Preview Scenario',
      description: 'Validates an unsaved Scenario draft and returns its compiled asset and connection surface without creating a Definition. Optional before world.scenario.create, which runs the same validation.',
      risk: 'read',
      idempotent: true,
      inputSchema: scenarioWriteInputJsonSchema,
      outputSchema: capabilityJsonSchema(scenarioPreviewSchema),
    },
    invoke: async (registry, invocation) => {
      const input = createScenarioInputSchema.parse(invocation.input)
      const scenario = await registry.previewScenario(input.source)
      return json({ result: scenario })
    },
  },
  {
    descriptor: {
      id: 'world.scenario.update',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'definition', definitionType: SCENARIO_DEFINITION_TYPE },
      title: 'Update Scenario',
      description: 'Creates a new immutable revision from edited Scenario Definition content.',
      risk: 'write',
      idempotent: false,
      inputSchema: scenarioWriteInputJsonSchema,
      outputSchema: capabilityJsonSchema(scenarioWriteResultSchema),
    },
    invoke: async (registry, invocation) => {
      const input = createScenarioInputSchema.parse(invocation.input)
      const scenarioId = requireScenarioDefinitionId(invocation)
      if (input.source.id !== scenarioId) {
        return apiError(409, 'scenario_identity_mismatch', 'Edited Scenario id does not match the target Definition')
      }
      try {
        const revision = await registry.updateScenario(
          input.source,
          scenarioRevisionIdSchema.parse(invocation.definition!.revisionId),
        )
        return json({ result: {
          definition: { ...invocation.definition, revisionId: revision.id },
          title: revision.document.title,
          uiPath: scenarioUiPath(registry.workspaceId, revision.definitionId, revision.id),
        } })
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Definition Revision changed:')) {
          return apiError(409, 'scenario_revision_changed', error.message)
        }
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.scenario.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'definition', definitionType: SCENARIO_DEFINITION_TYPE },
      title: 'Read Scenario Definition',
      description: 'Reads the exact editable Scenario Definition for this current immutable revision without compiled assets or live Run state.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(runScenarioSourceSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const scenarioId = requireScenarioDefinitionId(invocation)
      const revision = await registry.currentScenario(scenarioId)
      if (!revision || String(revision.id) !== String(invocation.definition!.revisionId)) {
        return apiError(404, 'scenario_revision_not_found', 'Scenario Revision not found')
      }
      return json({ result: runScenarioSourceSchema.parse({
        source: revision.document,
        definition: invocation.definition,
      }) })
    },
  },
  {
    descriptor: {
      id: 'world.scenario.inspect',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'definition', definitionType: SCENARIO_DEFINITION_TYPE },
      title: 'Inspect Scenario',
      description: 'Shows the exact Scenario Revision configuration, Packs, initial assets, Plants, and timeline.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: z.toJSONSchema(inspectionViewSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const scenarioId = requireScenarioDefinitionId(invocation)
      const revision = await registry.currentScenario(scenarioId)
      if (!revision || String(revision.id) !== String(invocation.definition!.revisionId)) {
        return apiError(404, 'scenario_revision_not_found', 'Scenario Revision not found')
      }
      const definition = await registry.compileScenarioRevision(revision)
      return json({ result: serializableInspection({
        target: { kind: 'definition', definition: invocation.definition },
        title: revision.document.title,
        ...(revision.document.description === undefined ? {} : { description: revision.document.description }),
        observedAt: new Date().toISOString(),
        sections: [{
          id: 'identity',
          title: 'Identity and provenance',
          data: {
            scenarioId: revision.definitionId,
            revisionId: revision.id,
            digest: revision.digest,
            createdAt: revision.createdAt,
          },
        }, {
          id: 'authored-definition',
          title: 'Editable Scenario Definition',
          description: 'The Pack-grouped authored source retained with this immutable revision.',
          data: revision.document,
        }, ...scenarioSections(definition)],
      }) })
    },
  },
  {
    descriptor: {
      id: 'world.scenario.start',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'definition', definitionType: SCENARIO_DEFINITION_TYPE },
      title: 'Start Scenario',
      description: 'Creates a Simulation Run from the requested immutable Scenario Revision. Request playing to override the guide’s initial pause. For a Run with roles, automatic playback begins when the first screen holding roles joins, unless an execution command is used first.',
      risk: 'write',
      idempotent: false,
      inputSchema: z.toJSONSchema(scenarioStartInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(scenarioStartResultSchema),
    },
    invoke: async (registry, invocation) => {
      const input = scenarioStartInputSchema.parse(invocation.input)
      if (!invocation.definition) throw new Error('Scenario Capability requires a Definition')
      const runtime = await registry.create({
        scenarioId: requireScenarioDefinitionId(invocation),
        scenarioRevisionId: scenarioRevisionIdSchema.parse(invocation.definition.revisionId),
        autoPlay: input.playback === 'playing',
      })
      const resource = {
        workspaceId: registry.workspaceId,
        moduleId: WORLD_MODULE_ID,
        type: 'world.simulation-run',
        id: runtime.id,
      }
      return json({
        result: { id: runtime.id, uiPath: `/workspaces/${encodeURIComponent(registry.workspaceId)}/world/runs/${encodeURIComponent(runtime.id)}` },
        createdResources: [resource],
      }, { status: 201 })
    },
  },
  {
    descriptor: {
      id: 'world.scenario.delete',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'definition', definitionType: SCENARIO_DEFINITION_TYPE },
      title: 'Delete Scenario',
      description: 'Removes this Scenario from the Workspace catalog. Existing Simulation Runs retain their pinned revision.',
      risk: 'destructive',
      idempotent: false,
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(definitionDeleteResultSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const scenarioId = requireScenarioDefinitionId(invocation)
      return await registry.deleteScenario(scenarioId, scenarioRevisionIdSchema.parse(invocation.definition!.revisionId))
        ? json({ result: { deleted: true, definitionId: scenarioId } })
        : apiError(404, 'scenario_not_found', 'Scenario not found')
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.inspect',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Inspect Simulation Run',
      description: 'Shows pinned Scenario configuration, current runtime state, operational asset summaries, and available Capabilities.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: z.toJSONSchema(inspectionViewSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const simulationRunId = requireSimulationRunResource(invocation)
      const [runtime, definition, summary, execution] = await Promise.all([
        registry.load(simulationRunId),
        registry.compiledScenarioForRun(simulationRunId),
        registry.summary(simulationRunId),
        registry.executionStatus(simulationRunId),
      ])
      const snapshot = runtime.snapshot()
      const leaseSummary = registry.leaseSummary(simulationRunId)
      const denied = deniedInspectionSubjects(runtime, invocation)
      const assetSummaries = snapshot.objects.filter(object => !denied.has(object.id)).map(object => ({
        id: object.id,
        label: object.label,
        kind: object.kind,
        packId: object.packId,
        lifecycle: object.lifecycle,
        revision: object.revision,
        status: object.operational.status,
        ...(object.operational.priority === undefined ? {} : { priority: object.operational.priority }),
        ...(object.operational.intent === undefined ? {} : { intent: object.operational.intent }),
        alerts: object.alerts.length,
        updatedAt: object.timestamps.updatedAt,
      }))
      return json({ result: serializableInspection({
        target: { kind: 'resource', resource: invocation.resource },
        title: summary.title,
        ...(definition.description === undefined ? {} : { description: definition.description }),
        observedAt: new Date().toISOString(),
        sections: [{
          id: 'identity',
          title: 'Run identity and provenance',
          data: {
            ...summary,
            connections: leaseSummary,
          },
        }, {
          id: 'live-state',
          title: 'Current simulation state',
          data: {
            sequence: snapshot.seq,
            clock: snapshot.clock ?? null,
            scenario: invocation.access.actor.kind === 'ai' ? { scenarioId: snapshot.scenario?.scenarioId } : snapshot.scenario ?? null,
            runtimeHealth: runtime.health(),
            historian: runtime.recordingStatus(),
            execution,
          },
        }, {
          id: 'live-assets',
          title: 'Current asset summaries',
          description: 'Compact live summaries; detailed object state remains available through Read Operational Object.',
          data: {
            total: assetSummaries.length,
            byPack: countBy(assetSummaries.map(object => String(object.packId))),
            byKind: countBy(assetSummaries.map(object => String(object.kind))),
            objects: assetSummaries,
          },
        }, ...scenarioSections({ ...definition, initialObjects: definition.initialObjects.filter(object => !denied.has(object.id)), connections: definition.connections.filter(connection => !denied.has(connection.system.objectId) && !denied.has(connection.network.objectId)) })],
      }) })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.scenario-source',
      moduleId: WORLD_MODULE_ID, kind: 'query', scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read pinned Scenario source', description: 'Read the exact editable Scenario Definition pinned by this Run, including authoring-only scenario instructions and its timeline. Does not reconstruct source from physical state or merge runtime edits. Refused to AI callers, from whom a Scenario\'s timeline is hidden.',
      risk: 'read', idempotent: true, inputSchema: capabilityJsonSchema(emptyInputSchema), outputSchema: capabilityJsonSchema(runScenarioSourceSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const revision = await registry.scenarioRevisionForRun(requireSimulationRunResource(invocation))
      if (!revision) return apiError(404, 'scenario_revision_not_found', 'Pinned Scenario source is unavailable')
      return json({ result: runScenarioSourceSchema.parse({ source: revision.document, definition: { workspaceId: registry.workspaceId, moduleId: WORLD_MODULE_ID, type: SCENARIO_DEFINITION_TYPE, id: revision.definitionId, revisionId: revision.id } }) })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.background.set',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Set Background Execution',
      description: 'Keeps this loaded Run executing without viewers until disabled, unloaded, deleted or the service stops. Does not resume a paused clock or configure automatic restart.',
      risk: 'write',
      idempotent: true,
      inputSchema: capabilityJsonSchema(z.object({ background: z.boolean() }).strict()),
      outputSchema: capabilityJsonSchema(z.object({ simulationRunId: z.string(), leaseCount: z.number(), leasesByKind: z.object({ realtime: z.number(), api: z.number(), background: z.number(), 'maximum-pace': z.number() }) })),
    },
    invoke: async (registry, invocation) => {
      const input = z.object({ background: z.boolean() }).strict().parse(invocation.input)
      return json({ result: await registry.setBackgroundExecution(requireSimulationRunResource(invocation), input.background) })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.copy',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Copy Simulation Run',
      description: 'Creates an independent paused copy of this Run at one coherent simulation boundary. Copying does not change how either Run executes.',
      risk: 'write',
      idempotent: false,
      inputSchema: capabilityJsonSchema(runCopyInputSchema),
      outputSchema: capabilityJsonSchema(z.object({ id: simulationRunIdSchema, title: z.string().min(1) })),
    },
    invoke: async (registry, invocation) => {
      const input = runCopyInputSchema.parse(invocation.input)
      const created = await registry.copy(requireSimulationRunResource(invocation), input.name === undefined ? {} : { name: input.name })
      const resource = { workspaceId: registry.workspaceId, moduleId: WORLD_MODULE_ID, type: 'world.simulation-run', id: created.id }
      return json({
        result: { id: created.id, title: (await registry.summary(created.id)).title },
        createdResources: [resource],
      }, { status: 201 })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.execution.read', moduleId: WORLD_MODULE_ID, kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Run execution', description: 'Reads independent playback and pace state, simulation time, maximum-pace availability, and current or most recent acceleration progress.',
      risk: 'read', idempotent: true, inputSchema: capabilityJsonSchema(emptyInputSchema), outputSchema: capabilityJsonSchema(runExecutionStateSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      return json({ result: await registry.executionStatus(requireSimulationRunResource(invocation)) })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.execution.set', moduleId: WORLD_MODULE_ID, kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Set Run execution', description: 'Independently sets playback to playing or paused and pace to realtime or maximum. Omitted fields retain their current value; maximum pace uses exact shared Pack boundaries.',
      risk: 'write', idempotent: true, inputSchema: capabilityJsonSchema(executionSetInputSchema), outputSchema: capabilityJsonSchema(runExecutionStateSchema),
    },
    invoke: async (registry, invocation) => {
      const input = executionSetInputSchema.parse(invocation.input)
      const result = await registry.setExecution(requireSimulationRunResource(invocation), input)
      return json({ result }, { status: result.playback === 'playing' && result.pace === 'maximum' ? 202 : 200 })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.agent-restrictions.read', moduleId: WORLD_MODULE_ID, kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read AI restrictions', description: 'Reads the current AI restrictions for this Run. Scenario restrictions are only the initial value; this current state is authoritative.',
      risk: 'read', idempotent: true, inputSchema: capabilityJsonSchema(emptyInputSchema), outputSchema: capabilityJsonSchema(agentRestrictionsStateSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const restrictions = runtime.snapshot().scenario?.agentRestrictions
      if (!restrictions) return apiError(409, 'scenario_state_unavailable', 'Simulation Run scenario state is unavailable')
      return json({ result: restrictions })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.agent-restrictions.set', moduleId: WORLD_MODULE_ID, kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Set AI restrictions', description: 'Replaces the current AI restrictions for this Run. Human or system callers may grant or remove access without changing the source Scenario.',
      risk: 'write', idempotent: false, inputSchema: capabilityJsonSchema(setAgentRestrictionsInputSchema), outputSchema: capabilityJsonSchema(agentRestrictionsStateSchema),
    },
    invoke: async (registry, invocation) => {
      const input = setAgentRestrictionsInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      try {
        return json({ result: await runtime.setAgentRestrictions(buildSimulationRunActorForAccess(invocation.access), input.restrictions, input.expectedRevision) })
      } catch (error) {
        const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined
        if (code === 'agent_restrictions_human_required') return apiError(403, code, error instanceof Error ? error.message : String(error))
        if (code === 'agent_restrictions_revision_conflict') return apiError(409, code, error instanceof Error ? error.message : String(error))
        if (code === 'agent_restrictions_object_not_found') return apiError(409, code, error instanceof Error ? error.message : String(error))
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.execution.advance', moduleId: WORLD_MODULE_ID, kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Advance Run by duration', description: 'Plays this Run at maximum pace for a fixed simulated duration, then pauses or plays in realtime. Playback can pause and resume the active target.',
      risk: 'write', idempotent: false, inputSchema: capabilityJsonSchema(executionAdvanceInputSchema), outputSchema: capabilityJsonSchema(runExecutionStateSchema),
    },
    invoke: async (registry, invocation) => json({ result: await registry.advanceExecution(requireSimulationRunResource(invocation), executionAdvanceInputSchema.parse(invocation.input)) }, { status: 202 }),
  },
  {
    descriptor: {
      id: 'world.simulation-run.rename',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Rename Simulation Run',
      description: 'Sets an independent Run display name. Null restores the pinned Scenario title. Does not modify simulation state or its source Scenario.',
      risk: 'write',
      idempotent: false,
      inputSchema: capabilityJsonSchema(resourceRenameInputSchema),
      outputSchema: capabilityJsonSchema(simulationRunSummarySchema),
    },
    invoke: async (registry, invocation) => {
      const input = resourceRenameInputSchema.parse(invocation.input)
      const summary = await registry.rename(requireSimulationRunResource(invocation), input.name, input.expectedTitle)
      return json({ result: summary })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.delete',
      moduleId: WORLD_MODULE_ID,
      kind: 'command',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Delete Simulation Run',
      description: 'Permanently stops and deletes a Simulation Run and its persisted state, including active maximum-pace work.',
      risk: 'destructive',
      idempotent: false,
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(simulationRunDeleteResultSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const simulationRunId = requireSimulationRunResource(invocation)
      return await registry.delete(simulationRunId)
        ? json({ result: { deleted: true, simulationRunId } })
        : apiError(404, 'simulation_run_not_found', 'Simulation Run not found')
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Simulation Run',
      description: 'Reads the current summary of a selected Simulation Run.',
      risk: 'read',
      idempotent: true,
      inputSchema: capabilityJsonSchema(emptyInputSchema),
      outputSchema: capabilityJsonSchema(simulationRunSummarySchema),
    },
    invoke: async (registry, invocation) => {
      const simulationRunId = requireSimulationRunResource(invocation)
      const summary = await registry.summary(simulationRunId)
      return summary.scenarioId !== null
        ? json({ result: summary })
        : apiError(404, 'simulation_run_not_found', 'Simulation Run not found')
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.context',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Run Context',
      description: 'The Run as the Assistant sees it: title, simulation time and whether it plays; up to 8 assets with their alerts and the refs of their lead values; each presentation category\'s objects counted by status word with the worst three; record-only Packs; dashboards; each Pack\'s guidance; and how many objects AI restrictions hide. Agents pre-fetch it each turn.',
      risk: 'read',
      idempotent: true,
      publishes: ['context'],
      inputSchema: z.toJSONSchema(emptyInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(publishedContextSchema),
    },
    invoke: async (registry, invocation) => {
      emptyInputSchema.parse(invocation.input)
      const simulationRunId = requireSimulationRunResource(invocation)
      const runtime = await registry.load(simulationRunId)
      const snapshot = runtime.snapshot()
      const denied = deniedInspectionSubjects(runtime, invocation)
      const context = await assembleRunContext({
        title: (await registry.summary(simulationRunId)).title, objects: snapshot.objects, denied,
        clock: snapshot.clock === undefined ? undefined : { ...snapshot.clock, paused: !registry.isAdvancing(runtime.id) }, packs: runtime.packs(), port: runtime.observations(buildSimulationRunActorForAccess(invocation.access)),
        dashboards: storedDashboards(await registry.dashboards(simulationRunId).read(), denied),
      })
      return json({ result: publishedContextSchema.parse({ context }) })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.objects.search',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Search Operational Objects',
      description: 'Searches current operational-object summaries by Pack, kind, or text with bounded pagination.',
      risk: 'read',
      idempotent: true,
      inputSchema: capabilityJsonSchema(searchObjectsInputSchema),
      outputSchema: capabilityJsonSchema(objectSearchResultSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = searchObjectsInputSchema.parse(invocation.input)
      const denied = deniedInspectionSubjects(runtime, invocation)
      const objects = runtime.snapshot().objects
        .filter(object => !denied.has(object.id))
        .filter(object => input.packId === undefined || object.packId === input.packId)
        .filter(object => input.kind === undefined || object.kind === input.kind)
        .filter(object => input.status === undefined || object.operational.status === input.status)
        .filter(object => input.lifecycle === undefined || object.lifecycle === input.lifecycle)
        .filter(object => input.priority === undefined || object.operational.priority === input.priority)
        .filter(object => matchesLiteralSearch(input.text, [object.id, object.label, object.kind, object.packId, object.operational.status]))
        .map(summarizeOperationalObject)
        .sort((left, right) => left.id.localeCompare(right.id))
      return json({ result: {
        total: objects.length,
        offset: input.offset,
        limit: input.limit,
        objects: objects.slice(input.offset, input.offset + input.limit),
      } })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.observables.search',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Search Observables',
      description: 'Finds measured values (observables), equipment elements and objects of every Pack in this Run by name, tag or ref; up to 8 queries, 8 matches each. Folds æ, ø and å. Each match gives its exact ref (objectId#signalId), tag, element and objectId. A bare object id lists its lead values first; objectId#tag-or-label resolves a qualified name. When nothing matches fully, each Pack suggests its nearest names. Filter by pack, presentation category or objectId; a Pack id is not an objectId.',
      searchTerms: ['find signal', 'find tag', 'find value', 'which observable', 'search measurements'],
      risk: 'read',
      idempotent: true,
      inputSchema: capabilityJsonSchema(observablesSearchInputSchema),
      outputSchema: capabilityJsonSchema(observablesSearchOutputSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = observablesSearchInputSchema.parse(invocation.input)
      const results = await searchObservables({
        objects: runtime.snapshot().objects, denied: deniedInspectionSubjects(runtime, invocation), packs: runtime.packs(),
        port: runtime.observations(buildSimulationRunActorForAccess(invocation.access)),
      }, input.queries)
      return json({ result: observablesSearchOutputSchema.parse({ results }) })
    },
  },
  ...displayCapabilities({ runOf: async (registry, invocation) => { const runtime = await registry.load(requireSimulationRunResource(invocation)); return { runtime, actor: buildSimulationRunActorForAccess(invocation.access), denied: deniedInspectionSubjects(runtime, invocation) } } }),
  {
    descriptor: {
      id: 'world.simulation-run.read-object',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Operational Object',
      description: 'Reads current canonical projected state for one operational object discovered through context or object search.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(readObjectInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(operationalObjectSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = readObjectInputSchema.parse(invocation.input)
      const denied = deniedInspectionSubjects(runtime, invocation)
      if (denied.has(input.objectId)) return apiError(403, 'agent_access_restricted', 'This object contains restricted evidence for this caller')
      const object = runtime.snapshot().objects.find(candidate => candidate.id === input.objectId)
      return object
        ? json({ result: object })
        : apiError(404, 'operational_object_not_found', 'Operational Object not found')
    },
  },
  {
    descriptor: {
      id: 'world.procedure.catalog.list',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'List procedure catalog',
      description: 'Lists the procedure documents available to this Simulation Run from its configured sources.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(procedureCatalogInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureCatalogSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = procedureCatalogInputSchema.parse(invocation.input)
      return json({ result: await runtime.procedureCatalog({
        refresh: input.refresh,
        ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
      }) })
    },
  },
  {
    descriptor: {
      id: 'world.procedure.document.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read procedure document',
      description: 'Reads parsed procedure guidance, branches and tags without duplicating the original Markdown. Optional stepId selects one exact step and its referenced tags; document context, source identity and total counts remain. Request includeSource only for original-source inspection. This is authored guidance, not proof of physical conditions or executed actions. For an existing procedure Run, pass its sourceId, sourceRevision and sourcePath from world.procedure.runs.list; the current catalog may describe a newer revision.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(procedureDocumentInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureDocumentReadSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = procedureDocumentInputSchema.parse(invocation.input)
      const document = await runtime.procedureDocument({
        procedureId: input.procedureId,
        ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
        ...(input.sourceRevision === undefined ? {} : { sourceRevision: input.sourceRevision }),
        ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
      })
      const steps = input.stepId === undefined ? document.steps : document.steps.filter(step => step.id === input.stepId)
      if (input.stepId !== undefined && steps.length !== 1) return apiError(
        steps.length === 0 ? 404 : 409,
        steps.length === 0 ? 'procedure_step_not_found' : 'procedure_step_ambiguous',
        `Procedure ${document.procedureId} has ${steps.length} steps with id ${input.stepId}. Read the document without stepId to inspect its actual steps.`,
      )
      const referencedTags = new Set(steps.flatMap(step => step.tagIds))
      const { rawMarkdown, ...parsed } = document
      return json({ result: {
        ...parsed,
        steps,
        tags: input.stepId === undefined ? document.tags : document.tags.filter(tag => referencedTags.has(tag.id)),
        totalSteps: document.steps.length,
        totalTags: document.tags.length,
        ...(input.stepId === undefined ? {} : { selectedStepId: input.stepId }),
        ...(input.includeSource ? { rawMarkdown } : {}),
      } })
    },
  },
  {
    descriptor: {
      id: 'world.procedure.source.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read retained procedure basis',
      description: 'Reads exact source Markdown or a directly cited technical Basis owner retained with a selected procedure publication. Pass sourceId, sourceRevision and sourcePath from the procedure document or its Basis link. Optional section or line selection supports progressive reading. This never substitutes the latest wiki or current code for an unavailable historical source.',
      risk: 'read', idempotent: true,
      inputSchema: z.toJSONSchema(procedureEvidenceInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureEvidenceOutputSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = procedureEvidenceInputSchema.parse(invocation.input)
      return json({ result: await runtime.procedureEvidence({
        sourceRevision: input.sourceRevision, sourcePath: input.sourcePath,
        ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
        ...(input.section === undefined ? {} : { section: input.section }),
        ...(input.startLine === undefined ? {} : { startLine: input.startLine }),
        ...(input.lineCount === undefined ? {} : { lineCount: input.lineCount }),
      }) })
    },
  },
  {
    descriptor: {
      id: 'world.procedure.runs.list',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'List procedure runs',
      description: 'Lists procedure identity, pinned source, status, current step, driver, input requests, step placekeeping and decision metadata in this Simulation Run. Latest continuous-watch status, reason and time remain visible; recorded criterion proof, cited readings and raw watch evidence are omitted by default (evidenceIncluded:false). Pass includeEvidence:true to retrieve the complete retained evidence for review or qualification. This query projection does not change canonical procedure state or the journal.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(procedureRunsListInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureRunsListResultSchema),
    },
    invoke: async (registry, invocation) => {
      const input = procedureRunsListInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      return json({ result: projectProcedureRuns(visibleProcedureState(runtime, invocation), input.includeEvidence) })
    },
  },
  {
    descriptor: {
      id: 'world.procedure.run.read', moduleId: WORLD_MODULE_ID, kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' }, title: 'Read current procedure control state',
      description: 'Reads one coherent canonical procedure Run snapshot: source pin, status, current step, driver, input request, journal sequence and clock, plus the complete current step comment/assessment and existing definition/historical-proof references. Omit runId for the one active Run you drive, or name an exact Run from runs.list. observationsAcquired:false is explicit: no Pack observations, branch comparisons, live tag readings or CSFs are acquired. Recorded notes/decisions do not establish current physical conditions; use step.read or the owning Pack queries for those. This focused read is suitable for current authority/note checks and human-to-AI handback without re-reading other Runs or previous steps. It does not change placekeeping, authority, comments or stored proof.',
      searchTerms: ['current procedure state', 'procedure driver', 'procedure note', 'procedure handback'],
      risk: 'read', idempotent: true,
      inputSchema: capabilityJsonSchema(procedureRunReadInputSchema), outputSchema: capabilityJsonSchema(procedureRunReadViewSchema),
    },
    invoke: async (registry, invocation) => {
      const input = procedureRunReadInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      try {
        return json({ result: await procedureRunReadViewFor(registry, runtime, invocation, input) })
      } catch (error) {
        const failure = error as Error & { status?: number; code?: string }
        if (failure.code === procedureStepNotFoundCode) return apiError(404, failure.code, failure.message)
        if (typeof failure.status === 'number' && typeof failure.code === 'string') return apiError(failure.status, failure.code, failure.message)
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.procedure.decision.read', moduleId: WORLD_MODULE_ID, kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read recorded procedure decision',
      description: 'Reads one exact historical branch decision and its complete retained criterion proof. Pass the immutable selector from an accepted transition view: runId, sourceId, sourceRevision, sourcePath, eventId, sequence and commandId. All must match the retained branch event and the original procedure Run start. Never returns current measurements or a later decision on the same step. This detailed review is not required to continue from an accepted transition receipt.',
      risk: 'read', idempotent: true,
      inputSchema: capabilityJsonSchema(procedureDecisionReadInputSchema), outputSchema: capabilityJsonSchema(procedureTransitionDecisionSchema),
    },
    invoke: async (registry, invocation) => {
      const input = procedureDecisionReadInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const decision = retainedProcedureDecision(runtime.events(), input)
      if (!decision) return apiError(404, 'procedure_decision_unavailable', 'The exact recorded decision and pinned source are unavailable; current state is not substituted')
      if (deniedInspectionSubjects(runtime, invocation).has(decision.run.scope.plantId)) {
        return apiError(403, 'agent_access_restricted', `AI inspection access is restricted for: ${decision.run.scope.plantId}`)
      }
      return json({ result: decision })
    },
  },
  {
    descriptor: {
      id: 'world.procedure.run.checks.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read current procedure checks',
      description: 'Reads advisory model evidence for criteria paired with instructions and an optional deterministic normal branch on the exact current step of an active pinned procedure Run. Evidence uses simulation time and does not record an assessment, authorize a branch, or change the Run.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(procedureChecksReadInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureChecksViewSchema),
    },
    invoke: async (registry, invocation) => {
      const input = procedureChecksReadInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const actor = buildSimulationRunActorForAccess(invocation.access)
      try {
        return json({ result: await readProcedureChecks({
          events: () => runtime.events(),
          input, snapshot: runtime.snapshot,
          canInspect: plantId => runtime.inspectionPolicy(actor).canInspect(plantId),
          document: ({ sourceId, sourceRevision, sourcePath, procedureId }) => runtime.procedureDocument({ sourceId, sourceRevision, sourcePath, procedureId }),
          observations: plantId => runtime.procedureObservations(actor, plantId),
        }) })
      } catch (error) {
        const failure = error as Error & { status?: number; code?: string }
        if (typeof failure.status === 'number' && typeof failure.code === 'string') return apiError(failure.status, failure.code, failure.message)
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.procedure.run.step.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read procedure run step',
      description: 'Reads one operational procedure step with its pinned Run, driver, instructions, indexed branches, complete current branch facts and verdicts, tag values/quality, current CSFs and sequence. Omit runId for the one active Run you drive; omit stepId for its current step. The current comment is complete. includeGuidance:false explicitly returns guidanceIncluded:false and omits only static instruction blocks, branch definitions (including authored assessment condition/applicability) and authored tag descriptions/notes; all current verdicts, reasons, acquired facts and runtime reading caveats remain. Use it only for a known exact step/source; read full guidance when either identity changes. Default true. Historical decision metadata includes proof: an exact immutable decision.read selector where its event/source start remain, otherwise an explicitly current run-state detail reference. Full historical criterion/cited proof is retrieved through that reference. step.definition reads the exact pinned authored step/query through world.procedure.document.read. Current Pack facts remain complete; static authored input is discovered through that reference. Start/transition next retain full guidance; scoped wait accepts the same includeGuidance option. Readings are model values, not instrument validation.',
      searchTerms: ['continue procedure', 'run procedure', 'step through procedure', 'work through procedure', 'next procedure step', 'procedure placekeeping'],
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(procedureStepReadInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(procedureStepReadViewSchema),
    },
    invoke: async (registry, invocation) => {
      const input = procedureStepReadInputSchema.parse(invocation.input)
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      try {
        return json({ result: projectProcedureStepGuidance(await procedureStepViewFor(registry, runtime, invocation, input, 'step'), input.includeGuidance) })
      } catch (error) {
        const failure = error as Error & { status?: number; code?: string }
        if (typeof failure.status === 'number' && typeof failure.code === 'string') return apiError(failure.status, failure.code, failure.message)
        throw error
      }
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.wait',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Wait for a Run change',
      description: `Waits in your turn, at most ${runWaitMaxMs / 1_000} s of wall time, for the plant to respond or a person to act. Input {afterSequence?, maxWaitMs? (1000-${runWaitMaxMs}), simulationSeconds? (1-600) or untilSimulationTime? (ISO timestamp), events? [{type, procedureRunId?, signalType?}] (up to 8), procedureRunId?, includeGuidance?}; name time, events, or both; simulationSeconds and untilSimulationTime are exclusive. untilSimulationTime uses the exact execution.advance receipt target without adding request latency. On timeout, wait for the same target again; never add time. Optional procedureRunId reacquires all branch observations, including current checks and historical sample windows, into next: potentially expensive. For clock-only checkpoint waits, omit both procedureRunId and includeGuidance, then make the source-required focused reads. Takeover/release/close/reset detection for Runs you drive remains active. includeGuidance:false removes static guidance only, not acquisitions; current facts and exact step.definition remain, marked guidanceIncluded:false. Reload guidance on step/source changes. Returns at the first of: a durable event after afterSequence (a step read's sequence; omitted: from now) matching events, e.g. {"type":"interaction.signal.received","signalType":"process-plant.proposal.approved"}; simulationSeconds of plant time from now; someone else taking over, releasing, closing or resetting a procedure Run you drive (reason driver-changed: stop and report); or maxWaitMs (timeout). At the requested target, simulation-time succeeds even when completion pauses the Run. Before the target, clock-paused means execution is not advancing (including maximum pace): it never plays or advances time. If the Run is deleted, its Workspace removed or World stops, the wait fails at once with simulation_run_closed: stop. Returns reason, fromSequence, sequence, simulationTime, waitedMs, matching events and driverChanged. Call it alone.`,
      searchTerms: ['wait for plant response', 'wait plant time', 'wait for approval', 'simulation seconds', 'procedure wait'],
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(runWaitInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(runWaitAnswerSchema),
    },
    invoke: async (registry, invocation) => {
      const input = runWaitInputSchema.parse(invocation.input)
      const simulationRunId = requireSimulationRunResource(invocation)
      const runtime = await registry.load(simulationRunId)
      const caller = buildSimulationRunActorForAccess(invocation.access).id
      const clock = () => {
        const current = runtime.snapshot().clock
        if (!current) throw new Error('Simulation Run clock is not initialized')
        return { ...current, paused: !registry.isAdvancing(simulationRunId) }
      }
      const result = await waitForRunChange({
        input,
        caller,
        driven: drivenRunsOf(caller, runtime.snapshot().procedures?.runs ?? [], runtime.events()),
        ports: {
          events: afterSequence => readableChangeEvents(registry, runtime, invocation, runtime.events({ afterSeq: afterSequence })).events,
          sequence: () => runtime.snapshot().seq,
          clock,
          subscribe: wake => runtime.subscribe(() => wake()),
          now: () => performance.now(),
          schedule: (callback, delayMs) => {
            const timer = setTimeout(callback, delayMs)
            return () => clearTimeout(timer)
          },
          // Deleting the Run unloads it; removing its Workspace or stopping World closes the registry.
          closed: () => registry.get(simulationRunId) !== runtime || registry.closing(),
        },
      })
      if (input.procedureRunId === undefined) return json({ result })
      const next = await nextProcedureStep(registry, runtime, invocation, input.procedureRunId, `The wait ended (${result.reason})`)
      return json({ result: { ...result, ...('next' in next ? { next: projectProcedureStepGuidance(next.next, input.includeGuidance) } : next) } })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.changes',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Simulation Changes',
      description: 'Reads a bounded page of committed changes after a known simulation sequence so an Agent can stay current without re-reading the whole World. An AI caller does not read a command that injects a fault, nor its result: withheld counts them.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(readChangesInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(simulationChangesSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = readChangesInputSchema.parse(invocation.input)
      const available = runtime.events({ afterSeq: input.afterSequence })
      const page = available.slice(0, input.limit)
      const { events, withheld } = readableChangeEvents(registry, runtime, invocation, page)
      const currentSequence = runtime.snapshot().seq
      return json({ result: {
        afterSequence: input.afterSequence,
        currentSequence,
        events,
        ...(withheld === 0 ? {} : { withheld }),
        hasMore: available.length > page.length,
        nextSequence: page.at(-1)?.seq ?? input.afterSequence,
      } })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.history-series.list',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'List Simulation History Series',
      description: 'Discovers recorded historian series selected by Scenario Recording Profiles. Filter by runtime, subject, signal, or literal text; every text term must match somewhere in the metadata, so use one signal concept per query and batch separate focused queries for different series. If user vocabulary does not match, resolve the canonical subject or signal through the active Pack instead of dumping an unfiltered catalog. Treat the returned runtimeId and opaque series id as one reference and pass both unchanged to the sample reader. A live signal path is not a historian series id.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(listHistorySeriesInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(simulationHistorySeriesSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = listHistorySeriesInputSchema.parse(invocation.input)
      const denied = deniedInspectionSubjects(runtime, invocation)
      const series = runtime.recordingSeries()
        .filter(item => !denied.has(item.subjectId))
        .filter(item => input.runtimeId === undefined || item.runtimeId === input.runtimeId)
        .filter(item => input.subjectId === undefined || item.subjectId === input.subjectId)
        .filter(item => input.signalId === undefined || item.signalId === input.signalId)
        .filter(item => matchesLiteralSearch(input.text, [item.runtimeId, item.id, item.subjectId, item.signalId, item.title, item.quantity, item.unit]))
        .sort((left, right) => left.runtimeId.localeCompare(right.runtimeId) || left.id.localeCompare(right.id))
      const page = series.slice(input.offset, input.offset + input.limit)
      return json({ result: {
        status: runtime.recordingStatus(),
        total: series.length,
        offset: input.offset,
        returned: page.length,
        hasMore: input.offset + page.length < series.length,
        series: page,
      } })
    },
  },
  {
    descriptor: {
      id: 'world.simulation-run.history-samples.read',
      moduleId: WORLD_MODULE_ID,
      kind: 'query',
      scope: { kind: 'resource', resourceType: 'world.simulation-run' },
      title: 'Read Simulation History',
      description: 'Reads one exact historian series. Default summary returns retained-window counts, quality counts, endpoints and extrema without raw rows; choose raw for sequence-paginated samples. Obtain runtimeId and opaque seriesId together from world.simulation-run.history-series.list. Window summaries cover the whole requested time interval, independently of raw page size and cursor. Averages are sample-weighted, not time-weighted; bad/uncertain samples remain included and identified in qualityCounts. Bounds describe retained sampled evidence; retentionGap indicates requests older than those bounds, not complete capture or proof of pruning. Reads are live queries, not a snapshot across calls. Use current-state reads for a current sitrep; history is useful for change, timing, causes or trends.',
      risk: 'read',
      idempotent: true,
      inputSchema: z.toJSONSchema(readHistorySamplesInputSchema, { io: 'input' }),
      outputSchema: capabilityJsonSchema(simulationHistorySamplesSchema),
    },
    invoke: async (registry, invocation) => {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const input = readHistorySamplesInputSchema.parse(invocation.input)
      const availableSeries = runtime.recordingSeries()
      const series = availableSeries.find(item => item.runtimeId === input.runtimeId && item.id === input.seriesId)
      if (!series) {
        const matchingId = availableSeries.filter(item => item.id === input.seriesId)
        if (matchingId.length > 0) return apiError(422, 'historian_runtime_mismatch', 'Historian series exists under a different Pack runtime', {
          suppliedRuntimeId: input.runtimeId,
          matchingReferences: matchingId.slice(0, 20).map(item => ({
            runtimeId: item.runtimeId,
            id: item.id,
            subjectId: item.subjectId,
            signalId: item.signalId,
            title: item.title,
          })),
          matchingReferenceCount: matchingId.length,
          guidance: 'Use the returned runtimeId and id together as the historian series reference.',
        })
        return apiError(404, 'historian_series_not_found', 'Historian series not found', {
          nextOperation: 'world.simulation-run.history-series.list',
          guidance: 'Discover the exact runtimeId and opaque series id pair by filtering the series catalog; do not use a subject id or live signal path as either field.',
        })
      }
      const page = runtime.recordedSamples(input)
      const compact = ({ runtimeId: _runtimeId, seriesId: _seriesId, ...sample }: import('../model/recording.ts').RecordedSample) => sample
      return json({ result: {
        series,
        ...page,
        ...(page.mode === 'raw' ? { samples: page.samples.map(compact) } : {}),
        windowSummary: {
          ...page.windowSummary,
          firstSample: page.windowSummary.firstSample === null ? null : compact(page.windowSummary.firstSample),
          lastSample: page.windowSummary.lastSample === null ? null : compact(page.windowSummary.lastSample),
        },
      } })
    },
  },
])

/**
 * D13 "hide the script": an AI caller is never given a Scenario's timeline, its scripted cues (a fault a script injects
 * among them). A Run's pinned source is refused; a definition's source and an inspection come without it; an update
 * it sends keeps the timeline people wrote and may not replace one it cannot read. People keep every view.
 */
const scriptRefused: ReadonlySet<string> = new Set(['world.simulation-run.scenario-source'])
const scriptRedacted: ReadonlySet<string> = new Set(['world.scenario.read', 'world.scenario.inspect', 'world.simulation-run.inspect'])
const scriptHidden = (message: string): Response => apiError(403, 'scenario_script_hidden', message)

const withoutTimeline = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value
  const { timeline: _timeline, guide: _guide, ...rest } = value as Record<string, unknown>
  return rest
}
/** A script-bearing result as an AI caller reads it: a source without its timeline; an inspection without its timeline section or the timeline in the source it shows. */
const withoutScript = async (response: Response): Promise<Response> => {
  if (!response.ok) return response
  const body = await response.json() as { readonly result: Record<string, unknown> }
  const sections = body.result.sections as ReadonlyArray<{ readonly id: string; readonly data?: unknown }> | undefined
  const result = sections === undefined ? { ...body.result, source: withoutTimeline(body.result.source) }
    : { ...body.result, sections: sections.filter(section => section.id !== 'timeline' && section.id !== 'guide').map(section => ({ ...section, ...(section.data === undefined ? {} : { data: withoutTimeline(section.data) }) })) }
  return json({ ...body, result }, { status: response.status })
}
/** An AI caller's Scenario update: the stored timeline kept where it sends none; refused where it would replace one. */
const scriptKept = async (registry: SimulationRunRegistry, invocation: ApiInvocation): Promise<ApiInvocation | Response> => {
  const input = createScenarioInputSchema.parse(invocation.input)
  const document = (await registry.currentScenario(requireScenarioDefinitionId(invocation)))?.document
  const stored = document?.timeline
  const guide = document?.guide
  if (stored === undefined && guide === undefined) return invocation
  // One it sends unchanged (a source it wrote whole) it already knows.
  if (input.source.timeline !== undefined && JSON.stringify(input.source.timeline) !== JSON.stringify(stored)) {
    return scriptHidden('This Scenario\'s timeline is hidden from AI callers; an update from one keeps it as people wrote it and may not replace it')
  }
  if (guide !== undefined && input.source.guide !== undefined && JSON.stringify(input.source.guide) !== JSON.stringify(guide)) {
    return scriptHidden('This Scenario\'s guide source is hidden from AI callers; an update keeps it unchanged')
  }
  return { ...invocation, input: { ...input, source: { ...input.source, ...(stored === undefined ? {} : { timeline: stored }), ...(guide === undefined ? {} : { guide }) } } }
}

const invokeCapability = async (
  registry: SimulationRunRegistry,
  capabilityId: string,
  rawInvocation: unknown,
): Promise<Response> => {
  const invocation = moduleCapabilityInvocationSchema.parse(rawInvocation)
  if (invocation.workspaceId !== registry.workspaceId) return apiError(409, 'workspace_scope_mismatch', 'Invocation belongs to another Workspace')
  if (invocation.capabilityId !== capabilityId) return apiError(409, 'capability_scope_mismatch', 'Invocation Capability does not match the route')
  const builtinDescriptor = worldCapabilities.descriptors.find(descriptor => descriptor.id === capabilityId)
  if (invocation.idempotencyKey !== undefined && builtinDescriptor && !builtinDescriptor.acceptsIdempotencyKey) return apiError(400, 'idempotency_not_supported', 'This Capability does not support keyed retries; inspect the Resource after an uncertain result.')

  const release = invocation.resource?.type === 'world.simulation-run' && capabilityId !== 'world.simulation-run.delete'
    ? registry.acquireLease(requireSimulationRunResource(invocation), 'api') : undefined
  try {
    // The Host broker carries no role set. In a role Run it serves people only
    // the open Run controls and serves AI nothing Run-scoped.
    if (invocation.resource?.type === 'world.simulation-run') {
      const ai = invocation.access.actor.kind === 'ai'
      if (ai || !roleRunOpenCapabilityIds.has(capabilityId)) {
        if (await registry.runRoles(requireSimulationRunResource(invocation)) !== null) throw ai ? aiRoleRunRefusal() : roleRequiredRefusal()
      }
    }
    if (invocation.access.actor.kind === 'ai' && invocation.resource?.type === 'world.simulation-run') {
      const runtime = await registry.load(requireSimulationRunResource(invocation))
      const restrictions = runtime.snapshot().scenario?.agentRestrictions
      if (restrictions && capabilityId !== 'world.simulation-run.agent-restrictions.read') {
        if (restrictions.operationIds.includes(capabilityId)) {
          return apiError(403, 'agent_access_restricted', `AI access to operation ${capabilityId} is restricted for this Run`)
        }
        // Historian identity already carries subject provenance. Apply the same
        // exact-subject restriction as live inspection; no Pack-specific parsing.
        let objectId: string | undefined
        if (capabilityId === 'world.simulation-run.read-object') {
          objectId = readObjectInputSchema.parse(invocation.input).objectId
        } else if (capabilityId === 'world.simulation-run.history-series.list') {
          objectId = listHistorySeriesInputSchema.parse(invocation.input).subjectId
        } else if (capabilityId === 'world.simulation-run.history-samples.read') {
          const input = readHistorySamplesInputSchema.parse(invocation.input)
          objectId = runtime.recordingSeries().find(series => series.runtimeId === input.runtimeId && series.id === input.seriesId)?.subjectId
        }
        if (objectId !== undefined) {
          if (restrictions.objects.some(entry => entry.objectId === objectId && entry.deny.includes('inspect'))) {
            return apiError(403, 'agent_access_restricted', `AI inspection access is restricted for: ${objectId}`)
          }
        }
      }
    }

    const ai = invocation.access.actor.kind === 'ai'
    if (ai && scriptRefused.has(capabilityId)) return scriptHidden('A Run\'s pinned Scenario source carries its timeline, which is hidden from AI callers; world.simulation-run.inspect describes the Run without it')
    const granted = ai && capabilityId === 'world.scenario.update' ? await scriptKept(registry, invocation) : invocation
    if (granted instanceof Response) return granted
    const readRuntime = ai && invocation.resource?.type === 'world.simulation-run' && worldCapabilities.descriptors.find(descriptor => descriptor.id === capabilityId)?.kind === 'query' ? await registry.load(requireSimulationRunResource(invocation)) : undefined
    const readRevision = readRuntime?.snapshot().scenario?.agentRestrictions.revision
    const response = await worldCapabilities.invoke(capabilityId, registry, granted)
    if (response && readRuntime && readRuntime.snapshot().scenario?.agentRestrictions.revision !== readRevision) return apiError(409, 'query_policy_superseded', 'AI inspection policy changed while the query ran; acquire a new result')
    if (response) return ai && scriptRedacted.has(capabilityId) ? await withoutScript(response) : response

    const workspaceCapability = registry.workspaceCapabilities.find(capability => capability.id === capabilityId)
    if (workspaceCapability) {
      if (invocation.idempotencyKey !== undefined) return apiError(400, 'idempotency_not_supported', 'This Workspace Capability does not support keyed retries')
      if (invocation.resource || invocation.definition) return apiError(400, 'capability_scope_mismatch', 'This Pack operation requires Workspace scope')
      const result = await workspaceCapability.invoke(workspaceCapability.input.parse(invocation.input))
      return json({ result: workspaceCapability.output.parse(result) })
    }

    const descriptor = runtimeCapabilityDescriptorsFor(registry).find(candidate => candidate.id === capabilityId)
    if (!descriptor) return apiError(404, 'capability_not_found', 'Capability not found')
    const simulationRunId = requireSimulationRunResource(invocation)
    const runtime = await registry.load(simulationRunId)
    if (!runtime.capabilities().capabilities.some(candidate => candidate.id === capabilityId)) {
      return apiError(409, 'capability_not_active', `Capability is not active in this Simulation Run: ${capabilityId}`)
    }
    const actor = buildSimulationRunActorForAccess(invocation.access)
    const transitionRequest = capabilityId === procedureRunTransitionCommandKind ? procedureTransitionInputSchema.parse(invocation.input) : undefined
    const transitionPayload = transitionRequest === undefined ? undefined : (() => {
      const { nextDetail: _nextDetail, ...canonical } = transitionRequest
      return canonical
    })()
    let outcome
    try {
      outcome = await runtime.invokeCapability(actor, {
        capabilityId,
        input: transitionPayload === undefined ? invocation.input : transitionPayload,
        ...(invocation.expectedRevision === undefined ? {} : { expectedRevision: invocation.expectedRevision }),
        ...(invocation.idempotencyKey === undefined ? {} : { idempotencyKey: invocation.idempotencyKey }),
      })
    } catch (error) {
      if (error instanceof Error && (error as Error & { code?: string }).code === 'agent_access_restricted') {
        return apiError(403, 'agent_access_restricted', error.message)
      }
      throw error
    }
    if (outcome.kind === 'command' && !outcome.result.ok) {
      return apiError(409, outcome.result.code ?? 'simulation_command_rejected', outcome.result.reason, outcome.result.details)
    }
    if (outcome.kind === 'command' && capabilityId === procedureRunTransitionCommandKind && invocation.access.actor.kind === 'ai') {
      const { runId } = procedureRunTransitionPayloadSchema.parse(transitionPayload)
      const next = transitionRequest?.nextDetail === 'state'
        ? await nextProcedureState(registry, runtime, invocation, runId, 'The transition was accepted')
        : await nextProcedureStep(registry, runtime, invocation, runId, 'The transition was accepted')
      return json({ result: { ...outcome.result, ...next } })
    }
    if (outcome.kind === 'command' && invocation.access.actor.kind === 'ai') {
      if (capabilityId === procedureRunDriveCommandKind) {
        const input = procedureRunDrivePayloadSchema.parse(invocation.input)
        if (input.action === 'claim') return json({ result: { ...outcome.result,
          ...(await nextProcedureStep(registry, runtime, invocation, input.runId, 'The claim was accepted')) } })
      }
      if (capabilityId === procedureRunRequestInputCommandKind) {
        const { runId } = procedureRunRequestInputPayloadSchema.parse(invocation.input)
        return json({ result: { ...outcome.result, ...(await nextProcedureStep(registry, runtime, invocation, runId, 'The input request was accepted')) } })
      }
    }
    if (outcome.kind === 'command' && capabilityId === procedureRunStartCommandKind) {
      return json({ result: { ...outcome.result, ...(await startedProcedureRun(registry, runtime, invocation)) } })
    }
    return json({
      result: outcome.result,
    })
  } finally { release?.() }
}

export const handleWorldModuleApi = async (
  request: Request,
  url: URL,
  workspaces: WorldWorkspaceRuntimeRegistry,
): Promise<Response | null> => {
  try {
    if (url.pathname === '/.well-known/workspace-module' && request.method === 'GET') {
      return json(worldModuleManifest)
    }

    const workspaceMatch = url.pathname.match(/^\/internal\/workspaces\/([^/]+)$/)
    if (workspaceMatch) {
      const workspaceId = workspaceIdSchema.parse(decodeURIComponent(workspaceMatch[1] ?? ''))
      if (request.method === 'PUT') {
        const input = lifecycleInputSchema.parse(await readJson(request))
        if (input.workspaceId !== workspaceId) return apiError(409, 'workspace_scope_mismatch', 'Lifecycle body and route disagree')
        const provisioned = await workspaces.provision(workspaceId)
        return json({ workspaceId, moduleId: WORLD_MODULE_ID }, { status: provisioned.created ? 201 : 200 })
      }
      if (request.method === 'DELETE') {
        await workspaces.remove(workspaceId)
        return new Response(null, { status: 204 })
      }
    }

    const resourcesMatch = url.pathname.match(/^\/internal\/workspaces\/([^/]+)\/resources$/)
    if (resourcesMatch && request.method === 'GET') {
      const workspaceId = workspaceIdSchema.parse(decodeURIComponent(resourcesMatch[1] ?? ''))
      return await workspaces.withRuntime(workspaceId, async runtime => json(moduleResourceCollectionSchema.parse({ resources: await resourcesFor(runtime.simulationRuns) })))
    }

    const definitionsMatch = url.pathname.match(/^\/internal\/workspaces\/([^/]+)\/definitions$/)
    if (definitionsMatch && request.method === 'GET') {
      const workspaceId = workspaceIdSchema.parse(decodeURIComponent(definitionsMatch[1] ?? ''))
      return await workspaces.withRuntime(workspaceId, async runtime => json(moduleDefinitionCollectionSchema.parse({ definitions: await definitionsFor(runtime.simulationRuns) })))
    }

    const capabilitiesMatch = url.pathname.match(/^\/internal\/workspaces\/([^/]+)\/capabilities$/)
    if (capabilitiesMatch && request.method === 'GET') {
      const workspaceId = workspaceIdSchema.parse(decodeURIComponent(capabilitiesMatch[1] ?? ''))
      return await workspaces.withRuntime(workspaceId, async runtime => json(moduleCapabilityCollectionSchema.parse({
        capabilities: [...worldCapabilities.descriptors, ...workspacePackCapabilityDescriptorsFor(runtime.simulationRuns), ...runtimeCapabilityDescriptorsFor(runtime.simulationRuns)],
      })))
    }

    const invocationMatch = url.pathname.match(/^\/internal\/workspaces\/([^/]+)\/capabilities\/([^/]+)\/invoke$/)
    if (invocationMatch && request.method === 'POST') {
      const workspaceId = workspaceIdSchema.parse(decodeURIComponent(invocationMatch[1] ?? ''))
      const capabilityId = decodeURIComponent(invocationMatch[2] ?? '')
      return await workspaces.withRuntime(workspaceId, async runtime => invokeCapability(runtime.simulationRuns, capabilityId, await readJson(request)))
    }

    return null
  } catch (error) {
    if (isQueryReadRefusal(error)) return apiError(error.status, error.code, error.message)
    if (isGuidanceFailure(error)) return apiError(error.status, error.code, error.message)
    if (isCapabilityRejection(error)) return apiError(error.status, error.code, error.message)
    if (isRoleGateRefusal(error)) return apiError(error.status, error.code, error.message, error.details)
    if (error instanceof Error && 'code' in error && error.code === 'storage_budget_exceeded') return apiError(507, 'storage_budget_exceeded', error.message)
    if (error instanceof Error && 'code' in error && error.code === 'history_unavailable') return apiError(503, 'history_unavailable', error.message)
    if (error instanceof Error && 'code' in error && error.code === 'workspace_closing') return apiError(409, 'workspace_closing', error.message)
    const sharedScreensRefusal = sharedScreensStatus(error)
    if (sharedScreensRefusal !== null && error instanceof Error && 'code' in error && typeof error.code === 'string') return apiError(sharedScreensRefusal, error.code, error.message)
    if (error instanceof Error && 'code' in error && error.code === 'simulation_run_busy') return apiError(409, 'simulation_run_busy', error.message)
    if (error instanceof Error && 'code' in error && error.code === 'simulation_run_failed') return apiError(409, 'simulation_run_failed', error.message)
    if (error instanceof Error && 'code' in error && typeof error.code === 'string'
      && ['simulation_run_commit_uncertain', 'simulation_run_observer_failed', 'simulation_run_recovery_required', 'simulation_run_closed'].includes(error.code)) return apiError(409, error.code, error.message)
    if (error instanceof Error && 'code' in error && error.code === 'fast_forward_unsupported') return apiError(422, 'fast_forward_unsupported', error.message)
    if (error instanceof Error && 'code' in error && error.code === 'workspace_capacity_exceeded') return apiError(503, 'workspace_capacity_exceeded', error.message)
    if (error instanceof Error && 'code' in error && error.code === 'simulation_run_name_changed') {
      return apiError(409, 'simulation_run_name_changed', error.message)
    }
    if (error instanceof SyntaxError) return apiError(400, 'invalid_json', error.message)
    if (error instanceof z.ZodError) return apiError(400, zodErrorCode(error), zodReason(error))
    if (error instanceof CommandIdempotencyConflictError) return apiError(error.status, error.code, error.message)
    if (error instanceof Error && error.message.startsWith('World Module not provisioned:')) {
      return apiError(404, 'workspace_not_found', 'World is not enabled in this Workspace')
    }
    if (error instanceof Error && error.message.startsWith('Simulation Run not found:')) {
      return apiError(404, 'simulation_run_not_found', 'Simulation Run not found')
    }
    throw error
  }
}
