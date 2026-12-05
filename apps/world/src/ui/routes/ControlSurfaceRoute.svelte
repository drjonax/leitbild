<script lang="ts">
  import { packDataChangedSchema } from '../../core/packs/protocol.ts'
  import type { MapFocusTarget, MapView } from '../map-view.ts'
  import type { EmbeddedViewListing } from '@leitbild/contracts'
  import { initialRunViewPreferences, readRunViewPreferences, runViewPreferencesKey, writeRunViewPreferences, type RunViewPreferences } from '../run-view-preferences.ts'
  import RunViewControls from '../RunViewControls.svelte'
  import GuidePanel from '../GuidePanel.svelte'
  import { createGuidanceSession, type GuidanceSession, type GuidanceScreen, type PresentationApplication } from '../guidance-session.ts'
  import type { PresentationRequest } from '@leitbild/contracts'
  import { fitObjectsTarget, runViewButtons, type RunViewActionId } from '../run-view-actions.ts'
  import { alertRows, unacknowledged } from '../../features/displays/alerts/rows.ts'
  import type { Component } from 'svelte'
  import { tick, untrack } from 'svelte'
  import type {
    GeoJsonPoint,
    IsoTimestamp,
    OperationalObject,
    SimulationRunId,
    ObjectId,
    ProcedureDocument,
    ProcedureId,
    ProcedureRunId,
    ProcedureRunScope,
    ProcedureRunState,
    CompiledScenario,
    RunRoles,
    ScenarioExecutionState,
    SimulationClockState,
  } from '../../core/model/index.ts'
  import { deleteObjectCommandKind, idSchema, objectIdSchema, roleClassForRoleSet, runRolesOf, viewerForRoleSet } from '../../core/model/index.ts'
  import { createPackPresentationComposer } from '../../core/packs/presentation-composer.ts'
  import type { PackCreateObjectType, PackMapFeatureQuery, PackObjectPresentation, PackObjectPresentationTier, PackObjectStatusPresentation, PackPresentationContribution, PackProcedureContribution, PackSurfacePanelContribution, PackTargetContext, PackTargetPreview } from '../../core/packs/protocol.ts'
  import type { PackLiveMapLayerBinding } from '../map-runtime/pack-live-layer.ts'
  import type { PhysicalLayoutBinding } from '../physical-layout/sources.ts'
  import { physicalExplorerOperationalCapture } from '../physical-layout/explorer-interaction.ts'
  import type { ActivePackViews } from '../../core/packs/active-views.ts'
  import {
    fetchScenario,
    joinSimulationRun as joinSimulationRunClient,
    joinSimulationRunShared,
    resetSimulationRun,
    invokeSimulationRunCapability,
    querySimulationRunCapability,
    fetchRunExecution,
    fetchRunPresence,
    syncSimulationRunSnapshot as syncSimulationRunSnapshotClient,
    worldApiErrorCode,
    ensureExternalRun,
  } from '../simulation-run-client.ts'
  import { readExternalScreen } from '../external-screen/screen-address.ts'
  import { EXTERNAL_RUN_ID_PATTERN } from '../../core/external-screens.ts'
  import { createScreenGreeting, onUnusedEscape, screenParentOrigin, type ScreenGreeting } from '../external-screen/greeting.ts'
  import { createPageRest } from '../page-rest.ts'
  import { startRefusal, viewRefusal } from '../external-screen/refusal-text.ts'
  import {
    parseControlSurfaceRoute,
  } from '../simulation-run-route.ts'
  import {
    applySimulationRunEventBatchMessage,
    type SimulationRunEventBatchMessage,
  } from '../simulation-run-events.ts'
  import RoleBar from '../roles/RoleBar.svelte'
  import RoleDialog from '../roles/RoleDialog.svelte'
  import { roleSetText, type RoleCommandsDescriber, type RoleSetChange } from '../roles/role-controller.ts'
  import { hiddenOnceHeld, roleDialogChange, seenRoleIdsFor, type RoleDialogResult } from '../roles/role-dialog.ts'
  import { perspectiveKey, storesForPerspective, type RealtimePerspective } from '../roles/perspective.ts'
  import { configureActiveRoleSet, currentActiveRoleSet, hiddenRolesStorageKey, initialRoleSet, readStoredHiddenRoles, roleSetFromSearch, roleSetStorageKey, sameRoleSet, searchWithRoleSet, writeStoredHiddenRoles, writeStoredRoleSet } from '../roles/role-session.ts'
  import { beginAction, completeAction, commandFeedbackText, emptyCommandFeedback, failAction, noteAction, settleCommand, type CommandFeedback } from '../command-feedback.ts'
  import { parseDroneMotionFramesRealtimeMessage, type DroneMotionFrame } from '../../packs/drone/realtime.ts'
  import { createMapFeatureLoader } from '../app/map-feature-loader.ts'
  import { installPlacementGlobalEvents } from '../app/placement-global-events.ts'
  import { createRealtimeConnectionController } from '../app/realtime-connection.ts'
  import { lookForRelease, noteScreenInUse } from '../release/page-release.ts'
  import UpdateNotice from '../release/UpdateNotice.svelte'
  import { browserSharedRunSocketPorts, browserSharesRunSockets, createSharedRunSocket } from '../app/shared-run-socket.ts'
  import { createSharedPoll } from '../app/shared-run-poll.ts'
  import { completeControlSurfaceStartupFromSnapshot } from '../app/control-surface-session.ts'
  import { startupScenarioSource } from '../app/startup-scenario.ts'
  import { loadActivePackViews } from '../pack-loader.ts'
  import { groundClicksWanted, mapAloneClicks, previewObjectTarget, routeGroundClick, routeObjectClick, targetPickingWanted, targetPreviewsWanted, type ClosedMapTargetPanel, type MapClickContext, type MapClickRoute, type MapTargetPanel } from '../map-target-routing.ts'
  import { assertMapCover, assertMapPrompt, assertMapTargeting, assertPanelInteraction, cameraPaddingFor, armedPanelStays, mapCameraInteractionFor, openPanelDeclaring, railStartsCollapsed, startingControllerId, surfacePanelIsOpen, surfacePanelPackId, surfacePanelsOffered, type MapPrompt, type MapTargeting, type SurfacePanelInteraction, type SurfacePanelProps } from '../surface-panel-interaction.ts'
  import type { MapCover } from '../surface-panel-contract.ts'
  import PanelKeyRouter from '../keys/PanelKeyRouter.svelte'
  import type { PanelKey } from '../keys/panel-key.ts'
  import {
    categoryRowsFor,
    placementCursorFor,
    selectedControllerObjectFor,
  } from '../control-surface-selectors.ts'
  import { createPlacementState } from '../placement-state.svelte.ts'
  import { createRailLayoutState } from '../rail-layout-state.svelte.ts'
  import { simulationTimeAt } from '../simulation-clock.ts'
  import { createWorldClockOrder, executionClockReading } from '../world-clock.ts'
  import { runOnMount } from '../svelte-lifecycle.svelte.ts'
  import ControlRail from '../ControlRail.svelte'
  import ScenarioGuidance from '../ScenarioGuidance.svelte'
  import WorldStatusLine from '../WorldStatusLine.svelte'
  import AlertStrip from '../displays/AlertStrip.svelte'
  import AlarmSoundButton from '../alarm-sound/AlarmSoundButton.svelte'
  import type { AlarmSoundView } from '../alarm-sound/alarm-sound.ts'
  import { startPageAlarmSound, type PageAlarmSound } from '../alarm-sound/run-page.ts'
  import StartupModal from '../StartupModal.svelte'
  import { observedAssetsOf, packObserves, type DeckRunJoin, type DisplayWindowRequest, type DisplayWindowTarget } from '../process-display/display-deck.ts'
  import { displayWindowReadyMessage, readDisplayWindowHostMessage } from '../process-display/display-window-messages.ts'
  import { readRunAssistantOffer, requestRunAssistant } from '../run-assistant-messages.ts'
  import { presentSurface, procedureWindowSurface, readSurfaceRoute, requestSurfacePlace, routeForSurface, surfaceRouteQuery, type SurfaceRoute, type TitledSurface } from '../surface-route.ts'
  import { createProcedureSession, type ProcedureSession } from '../procedures/procedure-session.ts'
  import ProcedureInputRequests from '../procedures/ProcedureInputRequests.svelte'
  import { procedureInputViews, readProcedureInputTarget, resolveProcedureInputFocus, type ProcedureInputFocus, type ProcedureInputView } from '../procedures/procedure-input.ts'
  import {
    procedureAiStartedRunIds,
    procedureAiStartsRead,
    procedureWindowsShowingAiStart,
    type ProcedureSystemWindowEntry,
  } from '../procedures/procedure-follow.ts'
  import {
    procedureRunSummariesForScope,
    type ProcedureRunSummary,
    type ProcedureRunSummaryGroup,
  } from '../procedures/procedure-run-selectors.ts'
  import type { StatusTone } from '../components/StatusDot.svelte'
  import {
    categoryRowsForStartingView,
  } from '../starting-view.ts'
  import { applyTheme, getTheme, initialTheme, themeAfterStorageChange, toggleTheme as toggleThemeMode, type ThemeMode } from '../theme.ts'
  import {
    completeStartupStep,
    createStartupSteps,
    failStartupStep,
    resetStartupStepsAfter,
    setStartupStepDetails,
    startupHasFailed,
    startupIsReady,
    startupModalShouldShow,
    startupStepsAwaited,
    startStartupStep,
    type StartupStep,
    type StartupStepId,
  } from '../startup.ts'
  import { runtimeDiagnosticDetails } from '../map-runtime/map-diagnostics.ts'
  import { mapPerformanceDiagnostics } from '../map-runtime/map-performance-diagnostics.ts'
  import type { MapFocusRequest, MapRuntimeDiagnosticsSnapshot } from '../map-runtime/types.ts'
  import {
    browserDiagnostics,
    clearCapabilityQueryDiagnostics,
    createLongTaskDiagnosticsMonitor,
    installInternalDiagnosticsGlobal,
    capabilityQueryDiagnostics,
    resourceDiagnostics,
    routeDiagnostics,
    scenarioDiagnosticsFor,
    type InternalDiagnosticsSnapshot,
    type LongTaskDiagnosticsMonitor,
  } from '../internal-diagnostics.ts'
  import type { CategoryRow, SimulationRunResponse, CreateDraft, RunExecutionState } from '../types.ts'

  const appVersion = __LEITBILD_VERSION__
  const emptyStringArray: ReadonlyArray<string> = []
  const emptyMapLayerGroups: NonNullable<PackPresentationContribution['mapLayerGroups']> = []
  const emptyMapFeatureLayers: NonNullable<PackPresentationContribution['mapFeatureLayers']> = []
  const emptyReferenceStyles: NonNullable<PackPresentationContribution['referenceStyles']> = []
  const emptyMapLegends: NonNullable<PackPresentationContribution['mapLegends']> = []
  const emptyLiveMapLayers: ReadonlyArray<PackLiveMapLayerBinding> = []
  const emptyProcedureRunSummaries: ProcedureRunSummaryGroup = { active: [], inactive: [] }

  interface DroneWindowEntry {
    readonly id: string
    readonly objectId: ObjectId
  }

  type DroneMotionFrameConsumer = (frames: ReadonlyArray<DroneMotionFrame>) => void

  interface DroneWindowModel extends DroneWindowEntry {
    readonly object: OperationalObject
    readonly index: number
  }

  interface ProcedureSystemWindowModel extends ProcedureSystemWindowEntry {
    readonly object: OperationalObject
    readonly plantId: string
    readonly provider: PackProcedureContribution
    readonly index: number
  }
  let activePack = $state<ActivePackViews | null>(null)
  let simulationRunId = $state<SimulationRunId | null>(null)
  let objects = $state<OperationalObject[]>([])
  let scenarioState = $state<ScenarioExecutionState | undefined>(undefined)
  let clock = $state<SimulationClockState | undefined>(undefined)
  // Clocks the Run publishes always apply; an execution read's only if none arrived since it was asked for.
  const clockOrder = createWorldClockOrder()
  let scenarioDefinition = $state<CompiledScenario | null>(null)
  let selectedControllerId = $state<ObjectId | null>(null)
  let status = $state('Starting')
  let mapWarnings = $state('')
  let commandFeedback = $state.raw<CommandFeedback>(emptyCommandFeedback)
  const routeMode = 'simulation-run'
  let seenRevisions = $state(new Map<string, number>())
  let expectedRealtimeScenarioId = $state<string | null>(null)
  let realtimeAttached = $state(false)
  /** Said on the status line from a close the screen did not ask for until the reconnected screen has read the Run again. */
  let liveUpdatesProblem = $state<string | null>(null)
  let routeRevision = $state(0)
  let procedureRevision = $state(0)
  let procedureEvidenceRevision = $state(0)
  let packDataRevisions = $state<Record<string, number>>({})
  let packPanelSelections = $state<Record<string, string | null>>({})
  // Role Runs only: the role set this screen plays, a switch awaiting its fresh
  // snapshot, the connection's perspective epoch, and the picker shown to a
  // screen that holds no role. A Run without roles leaves all of them empty.
  // Until the Run answers a switch the screen shows, and its requests carry,
  // the held set; it issues no command of its own meanwhile.
  let heldRoleIds = $state<ReadonlyArray<string> | null>(null)
  let pendingRoleIds = $state<ReadonlyArray<string> | null>(null)
  let perspectiveEpoch = $state(0)
  let rolePicker = $state<{ readonly runTitle: string; readonly declaration: RunRoles; readonly holders: Readonly<Record<string, number>> } | null>(null)
  // This tab's unseen roles (the role dialog's See boxes), a display filter no
  // server reads, and whether the role bar opened the dialog.
  let hiddenRoleIds = $state<ReadonlyArray<string>>([])
  let roleDialogOpen = $state(false)
  let panelMapView = $state<MapView | null>(null)
  let startupSteps = $state<ReadonlyArray<StartupStep>>(createStartupSteps())
  let mapReady = $state(false)
  let snapshotReady = $state(false)
  let startupDismissed = $state(false)
  let startupStatusModalOpen = $state(false)
  let settingsModalOpen = $state(false)
  let resettingScenario = false
  let executionState = $state<RunExecutionState | null>(null)
  // The types of the components loaded on demand: a type query loads nothing.
  type OperationalMapComponent = typeof import('../OperationalMap.svelte').default
  type CreateObjectModalComponent = typeof import('../CreateObjectModal.svelte').default
  type SettingsModalComponent = typeof import('../SettingsModal.svelte').default
  type DisplayWindowComponent = typeof import('../process-display/DisplayWindow.svelte').default
  type ProcedureSystemModalComponent = typeof import('../procedures/ProcedureSystemModal.svelte').default
  type DroneControlModalComponent = typeof import('../drone/DroneControlModal.svelte').default
  type DroneProfileEditorModalComponent = typeof import('../drone/DroneProfileEditorModal.svelte').default
  let OperationalMap = $state<OperationalMapComponent | null>(null)
  let CreateObjectModal = $state<CreateObjectModalComponent | null>(null)
  let SettingsModal = $state<SettingsModalComponent | null>(null)
  let DisplayWindow = $state<DisplayWindowComponent | null>(null)
  let surfacePanelComponents = $state<Record<string, Component<SurfacePanelProps>>>({})
  let ProcedureSystemModal = $state<ProcedureSystemModalComponent | null>(null)
  let DroneControlModal = $state<DroneControlModalComponent | null>(null)
  let DroneProfileEditorModal = $state<DroneProfileEditorModalComponent | null>(null)
  // The one process display window. The Host relays the conversation's
  // displays and requests to open one; both are kept here from the start, so
  // nothing is lost while the window's code or the Run is still loading. The
  // window needs only the Run named in the address: a display samples its Run
  // itself, so it shows while this page still opens the Run, or after that
  // failed (the window says why its Plant controls are off), and a display of
  // another Run needs nothing from this one.
  let displayWindowRunId = $state<SimulationRunId | null>(null)
  let displayWindowOpen = $state(false)
  // Whether the Host offers the Run's Assistant room on this page (`run-assistant-messages.ts`).
  let runAssistantOffered = $state(false)
  let guidanceSession: GuidanceSession | null = $state.raw(null)
  let guidanceScreen: GuidanceScreen = $state.raw({ recipient: null, guide: null, suggestion: null, cue: null, busy: false, error: null, restored: false, explored: false })
  let viewControls: { revealGuide: (focus?: boolean) => Promise<void>; dismiss: () => void } | null = $state(null)
  let presentationObjectIds: ReadonlyArray<string> = $state([])
  let presentationElement: HTMLElement | null = null
  let presentationOwner: string | null = null
  const presentationMapWaiters = new Map<number, (result: PresentationApplication) => void>()
  const presentationDisplayWaiters = new Map<number, (result: PresentationApplication) => void>()
  let displayWindowRequest = $state.raw<DisplayWindowRequest | null>(null)
  let conversationDisplays = $state.raw<ReadonlyArray<EmbeddedViewListing>>([])
  let displayWindowRequestSequence = 0
  let displayWindowReturnFocus: HTMLElement | null = null
  let droneControlWindows = $state<ReadonlyArray<DroneWindowEntry>>([])
  let droneProfileEditorWindows = $state<ReadonlyArray<DroneWindowEntry>>([])
  let procedureSystemWindows = $state<ReadonlyArray<ProcedureSystemWindowEntry>>([])
  let floatingWindowSequence = 0
  let procedureSession = $state<ProcedureSession | null>(null)
  let procedureRuns = $state<ReadonlyArray<ProcedureRunState>>([])
  let procedureRunDocuments = $state<ReadonlyMap<string, ProcedureDocument>>(new Map())
  /** Runs AI agents started or resumed live, awaiting the Run read that holds them. */
  const aiStartedProcedureRunIds = new Set<ProcedureRunId>()
  let theme = $state<ThemeMode>('light')
  let weatherLayerVisible = $state(true)
  let surfaceLoadGeneration = 0
  let operationalMapLoadPromise: Promise<OperationalMapComponent> | null = null
  let displayWindowLoadPromise: Promise<DisplayWindowComponent> | null = null
  const surfacePanelLoadPromises = new Map<string, Promise<Component<SurfacePanelProps>>>()
  let surfacePanelOpen = $state<Record<string, boolean>>({})
  let guidancePreferences = $state<RunViewPreferences['guidance']>(initialRunViewPreferences().guidance)
  let timedCardRequested = $state(false)
  // A screen's surface (surface-route.ts): one window of this Run fills the pane. The one switch for all a surface page
  // leaves out: the dock, the guidance briefing, the stored view preferences, the focus and planning-guide openings,
  // and placing on another screen.
  // An external screen (external-screen/screen-address.ts): another site frames this page on one of its screens. Its
  // address names an item and view of the curated list; the view names the surface. It is a surface page, and more:
  // its Run is made ready when missing, it greets the site that frames it, and it leaves out what that site has no use
  // for (the Run Assistant, the deck's navigation and zoom until a person operates the screen).
  const externalScreen = readExternalScreen(location)
  const screenView = externalScreen?.kind === 'screen' ? externalScreen : null
  const surfaceRoute: SurfaceRoute = externalScreen === null ? readSurfaceRoute(location.search)
    : routeForSurface(screenView === null ? '' : screenView.view.surface)
  const surfaceMode = surfaceRoute.kind !== 'run'
  let screenGreeting: ScreenGreeting | null = null
  /** A person operates the screen (the framing site said `use`). */
  let screenUsing = $state(false)
  /** The screen is out of sight (the framing site said `rate 0`): displays and the clock poll stop, the page draws nothing and its Run's channel rests. */
  let screenPaused = $state(false)
  const screenChromeless = $derived(externalScreen !== null && !screenUsing)
  // The map surface is the Run's map alone. It leaves out the rail and the Pack panels too, waits for the map at
  // startup, and its clicks order and select nothing (`mapAloneClicks`).
  const mapSurface = surfaceRoute.kind === 'surface' && surfaceRoute.surface.kind === 'map'
  // One exception: on an external screen, while a person operates it, a click on a Pack's map feature (a power line,
  // a generator) opens that feature's panel over the map, and the panels go again when the person stops
  // (`surfacePanelsOffered`). Without it the framing site could show such a feature and never operate it.
  const routeFocus = surfaceMode ? null : objectIdSchema.safeParse(new URLSearchParams(location.search).get('focus')).data ?? null
  const routeElement = idSchema.safeParse(new URLSearchParams(location.search).get('element')).data ?? null
  let focusedMapObjectId = $state<ObjectId | null>(null)
  let mapFocusRequested = false
  let planningGuideOpened = false
  const planningDemoHref = $derived.by(() => {
    const definition = guidanceScreen.guide?.planningDefinitionId
    if (!definition || !simulationRunId) return null
    const params = new URLSearchParams({ planning: 'demo', definition, run: simulationRunId })
    const current = new URLSearchParams(location.search)
    for (const key of ['agents', 'option']) {
      const value = idSchema.safeParse(current.get(key)).data
      if (value !== undefined) params.set(key, value)
    }
    return `/workspaces/${encodeURIComponent(activeWorkspaceId())}?${params}`
  })
  const structuredGuideVisible = $derived(Boolean(guidanceScreen.guide && !guidanceScreen.explored && (!guidanceScreen.guide.attemptId || guidanceScreen.guide.status === 'active')))
  const guidanceOverlayVisible = $derived(Boolean(scenarioState?.guidance && guidancePreferences.mode === 'running' && guidancePreferences.dismissedId !== scenarioState.guidance.id && (!structuredGuideVisible || timedCardRequested)))
  const guidanceUnread = $derived(Boolean(scenarioState?.guidance && guidancePreferences.presentedId !== scenarioState.guidance.id))
  const guideBadge = $derived.by((): 'Start' | 'Resume' | 'Suggestion' | undefined => {
    if (guidanceScreen.suggestion) return 'Suggestion'
    const guide = guidanceScreen.guide
    if (guide?.status === 'paused' || guide?.status === 'active' && guidanceScreen.restored) return 'Resume'
    if (guide && !guide.attemptId && !guidanceScreen.explored) return 'Start'
  })
  let alarmStripVisible = $state(false)
  let layoutControlsVisible = $state(false)
  // The physical layouts' Plan or 3D, as the map's 3D switch last reported it; a reload brings a remembered 3D back.
  let layoutMode = $state<RunViewPreferences['layoutMode']>('2d')
  let viewPreferencesKey = $state<string | null>(null)
  let appliedSurfacePanelKey = ''
  let procedureSystemModalLoadPromise: Promise<ProcedureSystemModalComponent> | null = null
  let droneControlModalLoadPromise: Promise<DroneControlModalComponent> | null = null
  let droneProfileEditorModalLoadPromise: Promise<DroneProfileEditorModalComponent> | null = null
  let postReadyPreloadStarted = false
  let startupDebugGeneration = 0
  let startupDebugReported = false
  let startupDebugMarks: Array<{ readonly label: string; readonly atMs: number; readonly deltaMs: number }> = []
  let latestMapRuntimeDiagnostics = $state<MapRuntimeDiagnosticsSnapshot | null>(null)
  let mapFocusRequest = $state<MapFocusRequest | null>(null)
  let mapFocusRevision = 0
  let cancelledMapFocusRevision = $state<number | null>(null)
  let longTaskMonitor: LongTaskDiagnosticsMonitor | null = null
  let latestDroneMotionFrames: ReadonlyArray<DroneMotionFrame> = []
  const droneMotionFrameConsumers = new Set<DroneMotionFrameConsumer>()
  // The screens of one Run that another site frames share one live connection (app/shared-run-socket.ts); an item that
  // names roles keeps a socket of its own per screen, since a role switch and steering need one.
  const sharesRunConnection = screenView !== null && screenView.item.roles === undefined && browserSharesRunSockets()
  const realtimeConnection = createRealtimeConnectionController(sharesRunConnection
    ? { openSocket: url => createSharedRunSocket(url, browserSharedRunSocketPorts()) }
    : {})
  const railLayout = createRailLayoutState()
  $effect(() => { if (physicalOperationalCapture && railLayout.drawer) railLayout.collapse() })
  let surfaceShell = $state<HTMLElement | null>(null)
  $effect(() => {
    const element = surfaceShell
    if (element === null) return
    const measure = (): void => railLayout.setPaneWidth(element.getBoundingClientRect().width)
    const observer = new ResizeObserver(measure)
    observer.observe(element); measure()
    return () => observer.disconnect()
  })
  const placement = createPlacementState({
    packId: 'leitbild-control',
    defaultName: (type) => defaultName(type),
  })
  const placementMode = $derived(placement.mode)
  const placementPoints = $derived(placement.points)
  const createDraft = $derived(placement.draft)
  // Targeting acts as the screen's role view, from the role set its connection holds.
  const targetContextFor = (list: ReadonlyArray<OperationalObject>): PackTargetContext => {
    const declaration = scenarioDefinition ? runRolesOf(scenarioDefinition) : null
    return declaration !== null && heldRoleIds !== null ? { objects: list, viewer: viewerForRoleSet(declaration, heldRoleIds) } : { objects: list }
  }
  const targetContext = $derived(targetContextFor(objects))
  // A panel lending its handlers may change which objects its Pack makes controllers, so the selected controller follows them.
  const selectedControllerObject = $derived.by(() => {
    void panelInteractions
    return activePack ? selectedControllerObjectFor(objects, selectedControllerId, activePack, targetContext) : null
  })
  const allCategoryRows = $derived<ReadonlyArray<CategoryRow>>(activePack ? categoryRowsFor(objects, activePack) : [])
  const startingView = $derived(scenarioDefinition?.view ?? null)
  const railConfig = $derived(startingView?.rail ?? null)
  const mapConfig = $derived(startingView?.map ?? null)
  const effectiveMapConfig = $derived(mapConfig === null
    ? null
    : {
        ...mapConfig,
        layers: weatherLayerVisible
          ? mapConfig.layers
          : mapConfig.layers.filter(layer => layer !== 'weather'),
      })
  const mapVisible = $derived(mapConfig !== null)
  /** A press on an object's map icon or rail row that orders nothing opens its display where its Pack asks so (`map-target-routing.ts`). */
  const opensDisplay = (object: OperationalObject): boolean => activePack?.packForObject(object).ui?.displayOnPress === true
  const railVisible = $derived(railConfig !== null && !mapSurface)
  const footerVisible = true
  // The briefing card's bottom edge, as it last measured itself: the alarm strip starts below it while it shows.
  let guidanceBottom = $state(0)
  // Only the eyes this tab switched, restored with the Run view record; every reader shows a category absent here.
  let categoryMapVisibility = $state<Record<string, boolean>>({})
  const surfacePanels = $derived(surfacePanelsOffered(activePack?.surfacePanels ?? [], { mapAlone: mapSurface, operatedScreen: screenView !== null && screenUsing }))
  const surfacePanelLaunchers = $derived(surfacePanels.map(panel => ({ id: panel.id, label: panel.label, open: surfacePanelIsOpen(panel, surfacePanelOpen) })))
  // Handlers the mounted panels lend the surface; only panels whose contribution declares a hook connect one.
  let panelInteractions = $state.raw<Readonly<Record<string, SurfacePanelInteraction>>>({})
  let panelKeysActive = $state(true)
  // How far each panel last reported reaching over the map; only open panels' reports pad the camera.
  let panelMapCovers = $state.raw<Readonly<Record<string, MapCover>>>({})
  const isSurfacePanelOpen = (panel: PackSurfacePanelContribution): boolean => surfacePanelIsOpen(panel, surfacePanelOpen)
  const mapTargetPanelContribution = $derived(openPanelDeclaring(surfacePanels, isSurfacePanelOpen, 'mapTargets'))
  const mapTargetPanel = $derived<MapTargetPanel | null>(mapTargetPanelContribution && activePack
    ? {
        label: mapTargetPanelContribution.label,
        packId: surfacePanelPackId(activePack.packs, mapTargetPanelContribution),
        onMapTarget: panelInteractions[mapTargetPanelContribution.id]?.onMapTarget ?? null,
        previewMapTarget: panelInteractions[mapTargetPanelContribution.id]?.previewMapTarget ?? null,
      }
    : null)
  // A click on an object of a Pack whose map-target panel is closed opens that panel (`map-target-routing.ts`).
  const closedMapTargetPanels = $derived.by<ReadonlyArray<ClosedMapTargetPanel>>(() => {
    const packs = activePack?.packs ?? []
    return surfacePanels.filter(panel => panel.mapTargets === true && !isSurfacePanelOpen(panel)).map(panel => ({ panelId: panel.id, packId: surfacePanelPackId(packs, panel) }))
  })
  const keymapPanel = $derived(openPanelDeclaring(surfacePanels, isSurfacePanelOpen, 'keymap'))
  const mapCameraPadding = $derived(cameraPaddingFor(surfacePanels.filter(isSurfacePanelOpen).flatMap(panel => panelMapCovers[panel.id] ?? [])))
  // Each panel's latest map prompt; only the open map-target panel's is drawn.
  let panelMapPrompts = $state.raw<Readonly<Record<string, MapPrompt | null>>>({})
  const mapPrompt = $derived(mapTargetPanelContribution ? panelMapPrompts[mapTargetPanelContribution.id] ?? null : null)
  // The operator dismissed the drawn prompt: it goes, and its panel is told. One the panel already replaced is past news.
  const dismissMapPrompt = (prompt: MapPrompt): void => {
    const panel = mapTargetPanelContribution
    if (panel === null || panelMapPrompts[panel.id] !== prompt) return
    panelMapPrompts = { ...panelMapPrompts, [panel.id]: null }
    prompt.onDismiss()
  }
  // Each panel's latest armed order; only the open map-target panel's is drawn.
  let panelMapTargetings = $state.raw<Readonly<Record<string, MapTargeting | null>>>({})
  const mapTargeting = $derived(mapTargetPanelContribution ? panelMapTargetings[mapTargetPanelContribution.id] ?? null : null)
  // A panel lending its handlers may change which objects its Pack lets this screen order, so the muted set follows them.
  const mapMutedObjectIds = $derived.by(() => {
    void panelInteractions
    const mutedOnMap = activePack?.targeting?.mutedOnMap
    return mutedOnMap ? objects.filter(object => mutedOnMap(object, targetContext)).map(object => object.id) : emptyStringArray
  })
  const mapCameraInteraction = $derived(mapCameraInteractionFor(activePack?.packs ?? []))
  const mapClickContext = $derived<MapClickContext>(mapSurface
    ? mapAloneClicks({ context: targetContext, opensDisplay })
    : { controller: selectedControllerObject, selectedObjectId: selectedControllerId, targeting: activePack?.targeting, context: targetContext, panel: mapTargetPanel, closedMapTargetPanels, opensDisplay })
  // The controller a screen starts with selected, at join and after a role switch; the map alone starts with none.
  const startingSelection = (list: ReadonlyArray<OperationalObject>, context: PackTargetContext): ObjectId | null =>
    mapSurface || !activePack ? null : startingControllerId(list, activePack, context, isSurfacePanelOpen)
  const physicalOperationalCapture = $derived(physicalExplorerOperationalCapture({ placement: placementMode !== null, targetPicking: targetPickingWanted(mapClickContext), controllerSelected: selectedControllerId !== null }))
  const mapStartupFailed = $derived(startupSteps.find(step => step.id === 'map')?.status === 'failed')
  const displayRunJoin = $derived.by<DeckRunJoin>(() => {
    if (simulationRunId !== null) return { state: 'joined' }
    const step = startupSteps.find(candidate => candidate.id === 'simulation-run')
    return step?.status === 'failed' ? { state: 'failed', reason: step.error ?? `${step.label} failed` } : { state: 'joining' }
  })
  const richOperationalUiReady = $derived(!mapVisible || mapReady || mapStartupFailed)
  const debugMapInput = $derived(new URLSearchParams(location.search).get('debugMapInput') === '1')
  const debugStartup = new URLSearchParams(location.search).get('debugStartup') === '1'
  const categoryRows = $derived<ReadonlyArray<CategoryRow>>(categoryRowsForStartingView(allCategoryRows, railConfig))
  const objectById = $derived(new Map(objects.map(object => [object.id, object])))
  const focusedMapObject = $derived(focusedMapObjectId === null ? undefined : objectById.get(focusedMapObjectId))
  const focusedMapObjectLabel = $derived(focusedMapObject?.label ?? null)
  const mapHighlightedObjectIds = $derived([...new Set([
    ...(scenarioState?.highlightedObjectIds ?? emptyStringArray), ...presentationObjectIds,
    ...(focusedMapObject ? [focusedMapObject.id] : []),
  ])])
  const hiddenObjectCategoryIds = $derived(
    Object.entries(categoryMapVisibility).flatMap(([categoryId, visible]) => visible ? [] : [categoryId]),
  )
  const placementCursor = $derived(activePack ? placementCursorFor(placementMode, activePack) : null)
  const systemStatusTone = $derived<StatusTone>(
    startupHasFailed(startupSteps) ? 'error' : startupIsReady(startupSteps) ? 'ready' : 'working',
  )
  // A surface that fills the pane with a window needs nothing from the base map: its startup neither waits for the
  // map nor fails with it. The map still starts underneath and reports where it always does. The map surface shows
  // the map, so it waits for it as the Run page does.
  const startupAwaitsMap = $derived(mapVisible && (!surfaceMode || mapSurface))
  const awaitedStartupSteps = $derived(startupStepsAwaited(startupSteps, { map: !surfaceMode || mapSurface }))
  const startupModalVisible = $derived(rolePicker === null && (startupModalShouldShow({
    routeMode,
    dismissed: startupDismissed,
    steps: awaitedStartupSteps,
  }) || startupStatusModalOpen))
  const runRoles = $derived(scenarioDefinition ? runRolesOf(scenarioDefinition) : null)
  // A surface panel plays the screen's role set; a role switch remounts it.
  const panelRoleSet = $derived(runRoles !== null && heldRoleIds !== null ? { declaration: runRoles, roleIds: heldRoleIds } : null)
  const describeRoleCommands = $derived.by<RoleCommandsDescriber | undefined>(() => {
    const scenario = scenarioDefinition
    const views = activePack?.packs.flatMap(view => view.roles ? [{ packId: view.descriptor.id, roles: view.roles }] : []) ?? []
    if (!scenario || views.length === 0) return undefined
    return roleId => views.flatMap(({ packId, roles }) => roles.commandsLine(roleId, scenario.packConfigs[packId]) ?? []).join(' · ') || null
  })
  // The roles this screen shows Packs: every declared role but the unseen ones, and always the held ones.
  const seenRoleIds = $derived(runRoles !== null && heldRoleIds !== null ? seenRoleIdsFor(runRoles, heldRoleIds, hiddenRoleIds) : null)
  // Reset, signal and delete are controller acts in a role Run; open mode offers them to everyone.
  const controllerControls = $derived(runRoles === null || (heldRoleIds !== null && roleClassForRoleSet(runRoles, heldRoleIds) === 'controller'))
  // Pack map features belong to one perspective, like every Run store, and are drawn for the roles this tab sees.
  // The map presents objects again when the roles the screen sees change; constant in open mode.
  const mapPresentationKey = $derived(JSON.stringify(seenRoleIds))
  const mapFeatureDataKey = $derived(JSON.stringify([perspectiveEpoch, packDataRevisions, seenRoleIds]))
  // Only while an active Pack draws the selected object differently does a selection change redraw Pack map features.
  const mapFeaturesFollowSelection = $derived(activePack?.presentation.mapFeaturesFollowSelection === true)
  const mapFeatureRevisionKey = $derived(mapFeaturesFollowSelection ? JSON.stringify([mapFeatureDataKey, selectedControllerId]) : mapFeatureDataKey)

  // The theme this page's address names: an external screen's. A choice made on such a screen is the screens' own (theme.ts).
  const addressTheme = screenView?.theme ?? null
  const toggleTheme = (): void => {
    theme = toggleThemeMode(addressTheme)
  }
  // The choice changed in another frame or tab of this browser (another screen of the same room, say): follow it at once.
  const followStoredTheme = (event: StorageEvent): void => {
    const next = themeAfterStorageChange(event, addressTheme)
    if (next === null) return
    theme = next
    applyTheme(next)
  }

  const setCategoryMapVisibility = (categoryId: string, visible: boolean): void => {
    if ((categoryMapVisibility[categoryId] ?? true) === visible) return
    categoryMapVisibility = {
      ...categoryMapVisibility,
      [categoryId]: visible,
    }
  }

  const toggleCategoryMapVisibility = (categoryId: string): void => {
    setCategoryMapVisibility(categoryId, !(categoryMapVisibility[categoryId] ?? true))
  }

  const setSurfacePanelOpen = (panelId: string, open: boolean): void => {
    surfacePanelOpen = { ...surfacePanelOpen, [panelId]: open }
  }

  const toggleSurfacePanel = (panelId: string): void => {
    const panel = surfacePanels.find(candidate => candidate.id === panelId)
    if (!panel) return
    if (armedPanelStays(panelId, mapTargetPanelContribution, panelMapTargetings)) { status = 'Finish or cancel the armed order before hiding this panel'; return }
    setSurfacePanelOpen(panelId, !surfacePanelIsOpen(panel, surfacePanelOpen))
  }

  const focusMapTarget = (target: MapFocusTarget): void => {
    mapFocusRevision += 1
    mapFocusRequest = { revision: mapFocusRevision, target }
  }

  const focusOnMapObject = (position: GeoJsonPoint['coordinates'], zoom?: number): void => {
    focusMapTarget({ kind: 'view', center: [position[0], position[1]], zoom: zoom ?? Math.max(9, panelMapView?.zoom ?? 9), bearing: panelMapView?.bearing ?? 0 })
  }

  $effect(() => {
    if (routeFocus === null || mapFocusRequested || !startupDismissed || !mapReady || !mapVisible || !activePack) return
    const object = objectById.get(routeFocus)
    mapFocusRequested = true
    untrack(() => {
      if (!object?.spatial.position) {
        commandFeedback = noteAction(commandFeedback, 'The requested object is unavailable on this map.')
        return
      }
      setCategoryMapVisibility(presentationFor(object).categoryId, true)
      focusedMapObjectId = object.id
      focusOnMapObject(object.spatial.position.point.coordinates)
      if (routeElement !== null) {
        if (!observedAssetObjects.some(asset => asset.id === object.id)) {
          commandFeedback = noteAction(commandFeedback, 'The requested object has no available equipment display.')
          return
        }
        // An element may be absent from the whole asset's overview. Ask the
        // owner to resolve its default detail and local topology instead of
        // trying to select it on a drawing that does not contain it.
        if (simulationRunId === null) throw new Error('Equipment focus requires a joined Simulation Run')
        requestDisplayWindow({ kind: 'subject', runId: simulationRunId, subject: `${object.id}#${routeElement}` }, false)
      }
    })
  })

  $effect(() => {
    if (surfaceMode || routeFocus !== null || planningGuideOpened || !planningDemoHref || !viewControls || !startupDismissed || foregroundProcedure) return
    planningGuideOpened = true
    void viewControls.revealGuide(false)
  })

  // Pack-rail layer-group visibility. Active pack contributes mapLayerGroups
  // (e.g. electric grid: lines, cables, substations); the rail renders
  // toggles and writes here; OperationalMap re-applies on change.
  const activeMapLayerGroups = $derived(activePack?.presentation.mapLayerGroups ?? emptyMapLayerGroups)
  const activePackFeatureLayers = $derived(activePack?.presentation.mapFeatureLayers ?? emptyMapFeatureLayers)
  const activePackFeatureSourcePackIds = $derived(activePack?.mapFeatureSourcePackIds ?? emptyStringArray)
  const activeReferenceDatasetIds = $derived(activePack?.referenceDatasetIds?.map(String) ?? emptyStringArray)
  const activeReferenceStyles = $derived(activePack?.referenceStyles ?? emptyReferenceStyles)
  const activeMapLegends = $derived(activePack?.presentation.mapLegends ?? emptyMapLegends)
  const activeLiveMapLayers = $derived(activePack
    ? activePack.packs.flatMap(pack => (pack.presentation.liveMapLayers ?? []).map(layer => ({ packId: pack.descriptor.id, layer })))
    : emptyLiveMapLayers)
  const activePhysicalLayoutBindings = $derived<ReadonlyArray<PhysicalLayoutBinding>>(activePack?.packs.flatMap(pack => pack.physicalScenes === undefined ? [] : [{ packId: pack.descriptor.id, contribution: pack.physicalScenes }]) ?? [])
  let alarmStripBottom = $state(0)
  const setAlarmStripBounds = (box: { readonly bottom: number } | null): void => { alarmStripBottom = box?.bottom ?? 0 }
  const queryLiveMapLayer = async (request: PackMapFeatureQuery, signal: AbortSignal): Promise<unknown> => {
    const runId = simulationRunId
    if (!runId) throw new Error('live map layers query a Simulation Run, and none is joined')
    return await querySimulationRunCapability(runId, request.capabilityId, request.input, { signal })
  }
  // Only the choices this tab made, restored with the Run view record; every reader gives a group absent here its `defaultVisible`.
  let mapLayerGroupVisibility = $state<Record<string, boolean>>({})
  const toggleMapLayerGroup = (groupId: string): void => {
    mapLayerGroupVisibility = {
      ...mapLayerGroupVisibility,
      [groupId]: !(mapLayerGroupVisibility[groupId] ?? activeMapLayerGroups.find(g => g.id === groupId)?.defaultVisible ?? true),
    }
  }

  const currentPackTime = (): IsoTimestamp | undefined =>
    simulationTimeAt(clock)

  const requireActivePack = (): ActivePackViews => {
    if (!activePack) throw new Error('scenario packs are not loaded')
    return activePack
  }

  const presentationComposer = createPackPresentationComposer({
    getContext: () => {
      const currentTime = currentPackTime()
      return {
        pack: activePack,
        objects,
        ...(currentTime === undefined ? {} : { currentTime }),
        ...(seenRoleIds === null ? {} : { seenRoleIds }),
      }
    },
  })

  const presentationFor = (
    object: OperationalObject,
    options: { readonly tier?: PackObjectPresentationTier } = {},
  ): PackObjectPresentation => {
    return presentationComposer.present(object, options)
  }

  const fitSelectedTarget = $derived(fitObjectsTarget(selectedControllerId === null ? [] : objects.filter(object => object.id === selectedControllerId)))
  // The map's view group (`camera-control.ts`): the switch between light and dark mode and, with a selection on the map, Fit selection.
  const selectionOnMap = $derived(fitSelectedTarget !== null)
  const cameraButtons = $derived(runViewButtons({ theme, selectionOnMap }))
  const viewAlarmCount = $derived(alertRows(objects, object => ({ label: object.label, categoryId: presentationFor(object).categoryId })).filter(row => row.priority !== 'none' && unacknowledged(row)).length)
  // The Run's alarm sound (alarm-sound/run-page.ts), from the alerts of the Packs that annunciate audibly. Its toggle
  // stands in the map's lower-right control stack where the map's corner is in sight, else alone in the screen's
  // lower-right corner: on a display, dashboard or procedure screen, and under a display window that fills the page.
  let alarmSoundView = $state.raw<AlarmSoundView>({ kind: 'quiet' })
  let pageAlarmSound = $state.raw<PageAlarmSound | null>(null)
  let displayWindowFills = $state(false)
  const audibleObjects = $derived(objects.filter(object => activePack?.packForObject(object).ui?.audibleAlarms === true))
  const audibleAlertRows = $derived(alertRows(audibleObjects, object => ({ label: object.label, categoryId: presentationFor(object).categoryId })))
  $effect(() => { pageAlarmSound?.update(audibleAlertRows, audibleObjects.length > 0) })
  $effect(() => { pageAlarmSound?.rest(screenPaused) })
  const alarmSoundOnMap = $derived(mapVisible && (!surfaceMode || mapSurface) && !(displayWindowOpen && displayWindowFills))
  const pressAlarmSound = (): void => pageAlarmSound?.press()
  $effect(() => {
    const key = viewPreferencesKey
    if (key === null) return
    try { writeRunViewPreferences(sessionStorage, key, { guidance: guidancePreferences, alarms: alarmStripVisible, layout: layoutControlsVisible, panels: surfacePanelOpen, layers: mapLayerGroupVisibility, weather: weatherLayerVisible, categories: categoryMapVisibility, layoutMode }) } catch { /* A denied storage getter must not prevent local presentation. */ }
  })
  const actOnCamera = (id: RunViewActionId): void => {
    if (id === 'theme') { toggleTheme(); return }
    const target = fitSelectedTarget
    if (!target) throw new Error(`Camera action is unavailable: ${id}`)
    guidanceSession?.manualCamera()
    focusMapTarget(target)
  }
  const setGuidanceMode = (mode: RunViewPreferences['guidance']['mode']): void => {
    guidancePreferences = { ...guidancePreferences, mode, ...(mode === 'running' ? { dismissedId: null } : {}) }
  }
  const markGuidancePresented = (id: string): void => {
    if (scenarioState?.guidance?.id === id && guidancePreferences.presentedId !== id) guidancePreferences = { ...guidancePreferences, presentedId: id }
  }

  const clearPresentation = (request: PresentationRequest): void => {
    if (presentationOwner !== request.id) return
    presentationObjectIds = []
    presentationElement?.classList.remove('world-presentation-target')
    presentationElement = null
    presentationOwner = null
  }
  const markPresentation = (request: PresentationRequest, element: HTMLElement): void => {
    presentationElement?.classList.remove('world-presentation-target')
    presentationElement = element
    presentationOwner = request.id
    element.classList.add('world-presentation-target')
  }
  const waitForPresentation = (request: PresentationRequest, signal: AbortSignal, waiters: Map<number, (result: PresentationApplication) => void>, sequence: number): Promise<PresentationApplication> => new Promise(resolve => {
    const finish = (result: PresentationApplication): void => { clearTimeout(timer); signal.removeEventListener('abort', aborted); waiters.delete(sequence); resolve(result) }
    const aborted = (): void => { if (waiters === presentationMapWaiters) cancelledMapFocusRevision = sequence; finish({ status: signal.reason === 'manual-camera' ? 'superseded' : signal.reason === 'expired' ? 'expired' : 'cancelled', reason: 'The owning presentation cue was interrupted' }) }
    const timer = setTimeout(() => finish({ status: 'unavailable', reason: 'The target did not confirm presentation before the request expired' }), Math.max(0, Date.parse(request.expiresAt) - Date.now()))
    waiters.set(sequence, finish)
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
  })
  const applyPresentation = async (request: PresentationRequest, signal: AbortSignal, cameraAllowed: boolean): Promise<PresentationApplication> => {
    const current = (): void => {
      signal.throwIfAborted()
      if (Date.parse(request.expiresAt) <= Date.now()) throw new Error('This presentation request expired before the target became ready')
      const recipient = guidanceScreen.recipient
      const exactSubject = (subject: PresentationRequest['target']['subject']): boolean => subject.workspaceId === request.recipient.subject.workspaceId && subject.moduleId === request.recipient.subject.moduleId && subject.type === request.recipient.subject.type && subject.id === request.recipient.subject.id
      if (!exactSubject(request.target.subject) || !recipient || !exactSubject(recipient.subject) || recipient.leaseId !== request.recipient.leaseId || recipient.documentId !== request.recipient.documentId) throw new Error('This presentation request no longer owns the current World document')
    }
    current()
    const requireWorldControls = (): void => {
      if (foregroundProcedure) throw new Error('Close Procedures to use World controls')
    }
    const target = request.target, action = request.action
    const bounds = surfaceShell?.getBoundingClientRect()
    if (document.hidden || !bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error('The World surface is not visible; reopen it and request Show again')
    if (action.kind === 'explain') {
      requireWorldControls()
      await viewControls?.revealGuide(false)
      await tick()
      current()
      requireWorldControls()
      const cue = document.querySelector<HTMLElement>('[aria-label="Current presentation cue"]')
      if (!cue) throw new Error('The explanation card did not mount')
      cue.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      return { status: 'applied' }
    }
    if (target.type === 'world.control') {
      if (target.id === 'assistant') throw new Error('Use a composer draft to open the exact Run Assistant with acknowledged delivery; this control cannot confirm opening')
      if (target.id === 'dashboard') {
        if (action.kind !== 'reveal') throw new Error('The dashboard control supports reveal; highlight an exact displayed object or element')
        requestDisplayWindow({ kind: 'dashboard' }, false)
        return waitForPresentation(request, signal, presentationDisplayWaiters, displayWindowRequestSequence)
      }
      if (target.id !== 'guide' && target.id !== 'alarms') throw new Error('This World control is unavailable')
      requireWorldControls()
      if (action.kind === 'reveal') {
        if (target.id === 'alarms') alarmStripVisible = true
        else await viewControls?.revealGuide(false)
        current()
      }
      if (action.kind !== 'reveal' && action.kind !== 'highlight') throw new Error('This control supports reveal or highlight')
      await tick()
      current()
      requireWorldControls()
      const controlId = action.kind === 'highlight' ? `run-${target.id}-trigger`
        : target.id === 'guide' ? 'run-guide-options' : 'run-alert-strip'
      const element = document.getElementById(controlId)
      if (!element) throw new Error('The World control is not mounted')
      if (action.kind === 'highlight') markPresentation(request, element)
      return { status: 'applied' }
    }
    if (target.type === 'world.panel') {
      const panel = surfacePanels.find(panel => panel.id === target.id)
      if (!panel || !richOperationalUiReady) throw new Error('This declared Pack panel is unavailable')
      if (action.kind !== 'reveal' && action.kind !== 'highlight') throw new Error('This panel supports reveal or highlight')
      await loadSurfacePanel(panel.id)
      current()
      setSurfacePanelOpen(panel.id, true)
      await tick()
      current()
      const element = document.getElementById(`world-panel-${panel.id}`)?.firstElementChild
      if (!(element instanceof HTMLElement)) throw new Error('The Pack panel did not mount')
      if (action.kind === 'highlight') markPresentation(request, element)
      return { status: 'applied' }
    }
    if (target.type !== 'world.object') throw new Error('This World target is unsupported')
    const object = objects.find(object => object.id === target.id)
    if (!object) throw new Error('The target is not available in this inspection picture')
    if (action.kind === 'reveal' && observedAssetObjects.some(asset => asset.id === object.id) || target.part !== undefined && (action.kind === 'highlight' || action.kind === 'reveal')) {
      if (!observedAssetObjects.some(asset => asset.id === object.id)) throw new Error('This object has no default display in the current Run')
      // The display itself confirms mounting and exact element selection, independently of admission.
      requestDisplayWindow({ kind: 'asset', objectId: object.id, ...(target.part === undefined ? {} : { select: target.part }) }, false)
      return waitForPresentation(request, signal, presentationDisplayWaiters, displayWindowRequestSequence)
    }
    if (target.part !== undefined) throw new Error('An equipment element supports display reveal or highlight; its geometry is owned by the display')
    if (!mapReady || !mapVisible || !object.spatial.position || hiddenObjectCategoryIds.includes(presentationFor(object).categoryId)) throw new Error('The object has no currently visible map position')
    if (action.kind === 'highlight') { presentationOwner = request.id; presentationObjectIds = [object.id]; await tick(); current(); return { status: 'applied' } }
    if (action.kind === 'focus' || action.kind === 'reveal') {
      if (!cameraAllowed) return { status: 'superseded', reason: 'Your map gesture took priority; use Show to request another camera move' }
      if (mapTargeting !== null) throw new Error('Finish or cancel the armed order before a guided camera move')
      if (action.kind === 'reveal') { presentationOwner = request.id; presentationObjectIds = [object.id] }
      const position = object.spatial.position.point.coordinates
      focusOnMapObject(position, action.kind === 'focus' ? action.zoom : undefined)
      return waitForPresentation(request, signal, presentationMapWaiters, mapFocusRevision)
    }
    throw new Error('This object action is unsupported')
  }
  $effect(() => {
    const runId = simulationRunId, epoch = perspectiveEpoch, roles = JSON.stringify([...(heldRoleIds ?? [])].sort()), ready = richOperationalUiReady && activePack !== null && scenarioDefinition !== null
    void epoch
    // An external screen has no Leitbild Host above it: no guidance session registers, polls or posts to its parent.
    if (!runId || !ready || externalScreen !== null) return
    const session = untrack(() => createGuidanceSession({
      runId, perspective: roles,
      apply: applyPresentation, clear: clearPresentation,
      changed: screen => { guidanceScreen = screen },
      post: message => window.parent.postMessage(message, location.origin),
      storage: { getItem: key => sessionStorage.getItem(key), setItem: (key, value) => sessionStorage.setItem(key, value), removeItem: key => sessionStorage.removeItem(key) },
    }))
    guidanceSession = session
    return () => {
      session.stop()
      for (const settle of presentationMapWaiters.values()) settle({ status: 'unavailable', reason: 'The Run or perspective changed' })
      for (const settle of presentationDisplayWaiters.values()) settle({ status: 'unavailable', reason: 'The Run or perspective changed' })
      guidanceSession = null
      guidanceScreen = { recipient: null, guide: null, suggestion: null, cue: null, busy: false, error: null, restored: false, explored: false }
    }
  })

  let previousPresentationFilter: string | null = null
  $effect(() => {
    const key = JSON.stringify(seenRoleIds)
    if (previousPresentationFilter !== null && previousPresentationFilter !== key) untrack(() => guidanceSession?.invalidateSurface())
    previousPresentationFilter = key
  })

  const detailPresentationFor = async (object: OperationalObject): Promise<PackObjectPresentation> => {
    const presentation = presentationFor(object, { tier: 'detail' })
    const runId = simulationRunId
    if (!runId) return presentation
    const requests = activePack?.presentation.contextualFieldQueries?.(object) ?? []
    const fields = await Promise.all(requests.map(async request => {
      const result = await invokeSimulationRunCapability(runId, { capabilityId: request.capabilityId, input: request.input })
      return request.toFields(result.result)
    }))
    return { ...presentation, fields: [...presentation.fields, ...fields.flat()] }
  }

  const mapPresentationFor = (object: OperationalObject): PackObjectPresentation =>
    presentationFor(object, { tier: 'map' })

  const statusPresentationFor = (object: OperationalObject): PackObjectStatusPresentation =>
    presentationFor(object).status ?? {
      tone: 'idle',
      label: object.operational.status,
      indicator: { shape: 'dot' },
    }

  const mapFeaturesFor = createMapFeatureLoader({
    pack: () => activePack,
    objects: () => objects,
    simulationRunId: () => simulationRunId,
    currentTime: currentPackTime,
    seenRoleIds: () => seenRoleIds,
    selectedObjectId: () => selectedControllerId,
    dataRevision: () => mapFeatureDataKey,
    onWarnings: messages => { mapWarnings = messages.join(' · ') },
  })

  const hasNewInfo = (object: OperationalObject): boolean => {
    if (!activePack) return false
    const presentation = presentationFor(object)
    if (presentation.noteworthyUpdates !== true) return false
    return (seenRevisions.get(object.id) ?? object.revision) < object.revision
  }

  const markSeen = (object: OperationalObject): void => {
    if ((seenRevisions.get(object.id) ?? -1) >= object.revision) return
    seenRevisions = new Map([...seenRevisions, [object.id, object.revision]])
  }

  const markStartup = (label: string): void => {
    if (!debugStartup) return
    const atMs = performance.now()
    const first = startupDebugMarks[0]?.atMs ?? atMs
    startupDebugMarks = [...startupDebugMarks, { label, atMs, deltaMs: atMs - first }]
    performance.mark(`leitbild-startup:${startupDebugGeneration}:${label}`)
  }

  const resetStartupDebug = (): void => {
    startupDebugGeneration += 1
    startupDebugReported = false
    startupDebugMarks = []
    markStartup('begin')
  }

  const reportStartupDebug = (): void => {
    if (!debugStartup || startupDebugReported) return
    startupDebugReported = true
    console.table(startupDebugMarks.map(mark => ({
      step: mark.label,
      elapsedMs: Number(mark.deltaMs.toFixed(1)),
    })))
  }

  const currentInternalDiagnostics = (): InternalDiagnosticsSnapshot => {
    const currentMapConfig = mapConfig
    const center = currentMapConfig?.center.coordinates
    return {
      capturedAt: new Date().toISOString(),
      appVersion,
      route: routeDiagnostics(),
      browser: browserDiagnostics(),
      startup: {
        status,
        commandStatus: placement.placementText() || commandFeedbackText(commandFeedback.line),
        dismissed: startupDismissed,
        statusModalOpen: startupStatusModalOpen,
        steps: startupSteps,
        marks: startupDebugMarks,
      },
      simulationRun: {
        id: simulationRunId,
        expectedScenarioId: expectedRealtimeScenarioId,
        snapshotReady,
        realtimeAttached,
        mapReady,
        selectedControllerId,
      },
      scenario: scenarioDiagnosticsFor(scenarioDefinition, objects),
      presentation: presentationComposer.diagnostics(),
      map: {
        visible: mapVisible,
        ready: mapReady,
        config: {
          center: center ? [center[0], center[1]] : null,
          zoom: currentMapConfig?.zoom ?? null,
          layers: currentMapConfig?.layers ?? [],
        },
        layerGroups: activeMapLayerGroups.map(group => ({
          id: group.id,
          visible: mapLayerGroupVisibility[group.id] ?? group.defaultVisible,
        })),
        referenceDatasetIds: activeReferenceDatasetIds,
        runtime: latestMapRuntimeDiagnostics,
      },
      performance: {
        map: mapPerformanceDiagnostics.snapshot(),
        longTasks: longTaskMonitor?.snapshot() ?? {
          supported: false,
          sampleCount: 0,
          worst: null,
          recent: [],
        },
        resources: resourceDiagnostics(),
        capabilityQueries: capabilityQueryDiagnostics(),
      },
    }
  }

  const clearInternalDiagnostics = (): void => {
    mapPerformanceDiagnostics.clear()
    presentationComposer.reset()
    longTaskMonitor?.clear()
    clearCapabilityQueryDiagnostics()
    performance.clearResourceTimings()
  }

  const runWhenIdle = (task: () => void): void => {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(task, { timeout: 2_000 })
      return
    }
    setTimeout(task, 250)
  }

  const preloadOptionalUiAfterReady = (): void => {
    if (postReadyPreloadStarted) return
    if (mapVisible && !mapReady) return
    const scenario = scenarioDefinition
    if (!scenario?.packs.includes('process-plant')) return
    postReadyPreloadStarted = true
    runWhenIdle(() => {
      void (async (): Promise<void> => {
        try {
          markStartup('process-display-preload:start')
          await loadDisplayWindow()
          markStartup('process-display-preload:done')
        } catch (err) {
          if (debugStartup) console.warn(err)
        }
      })()
    })
  }

  const loadOperationalMap = async (): Promise<OperationalMapComponent> => {
    if (OperationalMap) return OperationalMap
    operationalMapLoadPromise ??= (async (): Promise<OperationalMapComponent> => {
      const module = await import('../OperationalMap.svelte')
      return module.default
    })()
    try {
      const component = await operationalMapLoadPromise
      OperationalMap = component
      return component
    } catch (err) {
      operationalMapLoadPromise = null
      throw err
    }
  }

  // A surface other than the map never loads the map: no WebGL context and no map bundle under a display or procedures.
  const surfaceWantsMap = !surfaceMode || mapSurface

  const preloadOperationalMapModule = (): void => {
    if (!surfaceWantsMap || OperationalMap || operationalMapLoadPromise) return
    markStartup('map-module:preload:start')
    void (async (): Promise<void> => {
      try {
        await loadOperationalMap()
        markStartup('map-module:preload:done')
      } catch (err) {
        if (debugStartup) console.warn('Operational map preload failed:', err)
      }
    })()
  }

  // A display or procedures surface opens its window as soon as the Run is joined: its code loads while the page joins.
  const preloadSurfaceWindow = (): void => {
    if (surfaceRoute.kind !== 'surface') return
    const kind = surfaceRoute.surface.kind
    const load = kind === 'display' || kind === 'dashboard' ? loadDisplayWindow : kind === 'procedures' ? loadProcedureSystemModal : null
    if (load === null) return
    markStartup('surface-window-preload:start')
    load().then(() => markStartup('surface-window-preload:done'), (err: unknown) => { if (debugStartup) console.warn('Surface window preload failed:', err) })
  }

  const loadCreateObjectModal = async (): Promise<void> => {
    if (CreateObjectModal) return
    const module = await import('../CreateObjectModal.svelte')
    CreateObjectModal = module.default
  }

  const loadSettingsModal = async (): Promise<void> => {
    if (SettingsModal) return
    const module = await import('../SettingsModal.svelte')
    SettingsModal = module.default
  }

  const loadDisplayWindow = async (): Promise<void> => {
    if (DisplayWindow) return
    displayWindowLoadPromise ??= (async (): Promise<DisplayWindowComponent> => {
      const module = await import('../process-display/DisplayWindow.svelte')
      return module.default
    })()
    try {
      DisplayWindow = await displayWindowLoadPromise
    } catch (err) {
      displayWindowLoadPromise = null
      throw err
    }
  }

  const loadSurfacePanel = async (panelId: string): Promise<void> => {
    if (surfacePanelComponents[panelId]) return
    const panel = surfacePanels.find(candidate => candidate.id === panelId)
    if (!panel) throw new Error(`unknown Pack surface panel: ${panelId}`)
    let loading = surfacePanelLoadPromises.get(panelId)
    if (!loading) {
      loading = panel.load().then(module => module.default)
      surfacePanelLoadPromises.set(panelId, loading)
    }
    try {
      const component = await loading
      surfacePanelComponents = { ...surfacePanelComponents, [panelId]: component }
    } catch (error) {
      surfacePanelLoadPromises.delete(panelId)
      throw error
    }
  }

  const loadProcedureSystemModal = async (): Promise<void> => {
    if (ProcedureSystemModal) return
    procedureSystemModalLoadPromise ??= (async (): Promise<ProcedureSystemModalComponent> => {
      const module = await import('../procedures/ProcedureSystemModal.svelte')
      return module.default
    })()
    try {
      ProcedureSystemModal = await procedureSystemModalLoadPromise
    } catch (err) {
      procedureSystemModalLoadPromise = null
      throw err
    }
  }

  const loadDroneControlModal = async (): Promise<void> => {
    if (DroneControlModal) return
    droneControlModalLoadPromise ??= (async (): Promise<DroneControlModalComponent> => {
      const module = await import('../drone/DroneControlModal.svelte')
      return module.default
    })()
    try {
      DroneControlModal = await droneControlModalLoadPromise
    } catch (err) {
      droneControlModalLoadPromise = null
      throw err
    }
  }

  const loadDroneProfileEditorModal = async (): Promise<void> => {
    if (DroneProfileEditorModal) return
    droneProfileEditorModalLoadPromise ??= (async (): Promise<DroneProfileEditorModalComponent> => {
      const module = await import('../drone/DroneProfileEditorModal.svelte')
      return module.default
    })()
    try {
      DroneProfileEditorModal = await droneProfileEditorModalLoadPromise
    } catch (err) {
      droneProfileEditorModalLoadPromise = null
      throw err
    }
  }

  const startStep = (id: StartupStepId): void => {
    markStartup(`${id}:start`)
    startupSteps = startStartupStep(startupSteps, id)
  }

  const completeStep = (id: StartupStepId): void => {
    if (startupSteps.find(step => step.id === id)?.status === 'done') return
    markStartup(`${id}:done`)
    startupSteps = completeStartupStep(startupSteps, id)
  }

  const failStep = (id: StartupStepId, err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err)
    markStartup(`${id}:failed`)
    startupSteps = failStartupStep(startupSteps, id, message)
    status = message
  }

  const mapRuntimeDetails = (snapshot: MapRuntimeDiagnosticsSnapshot) => {
    const phases = snapshot.phases.map(phase => ({
      label: phase.phase,
      value: phase.completedAtMs
        ? `${phase.status} · ${((phase.completedAtMs - phase.startedAtMs) / 1000).toFixed(1)}s`
        : phase.status,
    }))
    const details = runtimeDiagnosticDetails(snapshot).slice(0, 12)
    const performanceDetails = snapshot.performance?.summaryDetails.slice(0, 7).map(detail => ({
      label: `Perf ${detail.label}`,
      value: detail.value,
    })) ?? []
    return [
      ...phases,
      ...performanceDetails,
      ...details,
      ...(snapshot.latestError
        ? [{ label: 'Latest error', value: snapshot.latestError.message }]
        : []),
    ]
  }

  const handleMapDiagnostic = (snapshot: MapRuntimeDiagnosticsSnapshot): void => {
    latestMapRuntimeDiagnostics = snapshot
    startupSteps = setStartupStepDetails(startupSteps, 'map', mapRuntimeDetails(snapshot))
  }

  const completeReadyWhenReady = (): void => {
    if (!snapshotReady || !realtimeAttached) return
    if (startupAwaitsMap && !mapReady) return
    if (startupSteps.find(step => step.id === 'objects')?.status !== 'done' || startupHasFailed(awaitedStartupSteps)) return
    completeStep('ready')
    startupDismissed = true
    reportStartupDebug()
    preloadOptionalUiAfterReady()
  }

  const completeObjectsWhenReady = async (): Promise<void> => {
    if (!snapshotReady) return
    if (startupAwaitsMap && !mapReady) return
    const generation = surfaceLoadGeneration
    startStep('objects')
    await tick()
    if (generation !== surfaceLoadGeneration || !snapshotReady || (startupAwaitsMap && !mapReady)) return
    completeStep('objects')
    completeReadyWhenReady()
  }

  const loadSurfaceForScenario = async (scenarioId: string): Promise<void> => {
    const generation = ++surfaceLoadGeneration
    const scenario = scenarioDefinition?.id === scenarioId
      ? scenarioDefinition
      : await loadScenarioDefinitionAndPack(scenarioId)
    if (scenario.view.map && surfaceWantsMap) {
      mapReady = false
      startStep('map')
      markStartup('map-module:start')
      void (async (): Promise<void> => {
        try {
          await loadOperationalMap()
          if (generation !== surfaceLoadGeneration) return
          markStartup('map-module:done')
        } catch (err) {
          if (generation !== surfaceLoadGeneration) return
          failStep('map', err)
        }
      })()
      return
    }
    OperationalMap = null
    mapReady = false
    completeStep('map')
  }

  const closeStartupModal = (): void => {
    startupDismissed = true
    startupStatusModalOpen = false
  }

  const openStatusModal = (): void => {
    startupStatusModalOpen = true
  }

  const openSettings = (): void => {
    settingsModalOpen = true
    void loadSettingsModal()
  }

  const refreshExecution = async (): Promise<void> => {
    if (!simulationRunId) return
    try {
      const ticket = clockOrder.readAsked()
      applyExecution(await fetchRunExecution(simulationRunId), ticket)
    } catch (err) {
      status = err instanceof Error ? err.message : String(err)
    }
  }
  /** An execution read: this page's own, or one another screen of the Run asked for (a read counts from its arrival). */
  const applyExecution = (state: RunExecutionState, ticket: ReturnType<typeof clockOrder.readAsked> = clockOrder.readAsked()): void => {
    executionState = state
    const reading = executionClockReading(state)
    if (reading && clockOrder.readApplies(ticket)) clock = reading
  }

  const goToStartPage = (): void => {
    window.location.assign('/')
  }

  const nextFloatingWindowId = (prefix: string, objectId: ObjectId): string => {
    floatingWindowSequence += 1
    return `${prefix}:${objectId}:${floatingWindowSequence}`
  }

  const closeDisplayWindow = (): void => {
    for (const settle of presentationDisplayWaiters.values()) settle({ status: 'unavailable', reason: 'You closed the display before it confirmed presentation' })
    displayWindowOpen = false
    displayWindowRequest = null
    const returnFocus = displayWindowReturnFocus
    displayWindowReturnFocus = null
    if (returnFocus?.isConnected) returnFocus.focus()
  }

  // Opened (or jumped) from the rail, the window takes focus and gives it back
  // on close; opened from chat, it leaves focus with the conversation.
  const requestDisplayWindow = (target: DisplayWindowTarget, focus: boolean): void => {
    if (focus) {
      const active = document.activeElement
      displayWindowReturnFocus = active instanceof HTMLElement ? active : null
    } else if (!displayWindowOpen) {
      displayWindowReturnFocus = null
    }
    displayWindowRequestSequence += 1
    displayWindowRequest = { sequence: displayWindowRequestSequence, target, focus }
    displayWindowOpen = true
    const requestedSequence = displayWindowRequestSequence, requestedEpoch = perspectiveEpoch
    void (async (): Promise<void> => {
      try {
        await loadDisplayWindow()
      } catch (err) {
        if (requestedEpoch !== perspectiveEpoch || displayWindowRequest?.sequence !== requestedSequence) return
        closeDisplayWindow()
        status = `Could not open the process display window: ${err instanceof Error ? err.message : String(err)}`
      }
    })()
  }

  const openProcessDisplay = (object: OperationalObject): void => {
    if (!observedAssetObjects.some(asset => asset.id === object.id)) return
    requestDisplayWindow({ kind: 'asset', objectId: object.id }, true)
  }

  // The Run's Assistant room, which the display window's Pack tools offer where the Host offers it on this page.
  const openRunAssistant = (): void => {
    if (simulationRunId === null) throw new Error('the Run\'s Assistant was offered before the Run was joined')
    requestRunAssistant({ workspaceId: activeWorkspaceId(), simulationRunId }, { parent: window.parent, origin: location.origin })
  }

  /** An alarm strip group's unit display, its first-out selected (W2.8); undefined where the object has none. */
  const openStripDisplay = (objectId: string): ((elementId: string | undefined) => void) | undefined =>
    observedAssetObjects.some(asset => asset.id === objectId)
      ? elementId => requestDisplayWindow({ kind: 'asset', objectId, ...(elementId === undefined ? {} : { select: elementId }) }, true)
      : undefined

  const openDroneControl = (object: OperationalObject): void => {
    if (object.packId !== 'drone') return
    droneControlWindows = [
      ...droneControlWindows,
      {
        id: nextFloatingWindowId('drone-control', object.id),
        objectId: object.id,
      },
    ]
    void loadDroneControlModal()
  }

  const closeDroneControl = (windowId: string): void => {
    droneControlWindows = droneControlWindows.filter(entry => entry.id !== windowId)
  }

  const openDroneProfileEditor = (object: OperationalObject): void => {
    if (object.packId !== 'drone') return
    droneProfileEditorWindows = [
      ...droneProfileEditorWindows,
      {
        id: nextFloatingWindowId('drone-profile', object.id),
        objectId: object.id,
      },
    ]
    void loadDroneProfileEditorModal()
  }

  const closeDroneProfileEditor = (windowId: string): void => {
    droneProfileEditorWindows = droneProfileEditorWindows.filter(entry => entry.id !== windowId)
  }

  const procedureUnitContexts = $derived(objects.flatMap(object => {
    const provider = activePack?.packForObject(object).procedures
    const plantId = provider?.scopeIdForObject(object) ?? null
    return provider === undefined || plantId === null
      ? []
      : [{
          plantId,
          provider,
          targetObjectId: object.id,
          label: object.label,
          status: statusPresentationFor(object),
        }]
  }))

  // The window steps through the defaults of the assets the Run observes (their Pack declares observations), in
  // rail order; those the rail does not list follow.
  const observedAssetObjects = $derived.by<ReadonlyArray<OperationalObject>>(() => {
    const pack = activePack
    if (pack === null) return []
    return observedAssetsOf(categoryRows.flatMap(row => row.objects), objects, object => packObserves(pack.packForObject(object).descriptor))
  })

  // The rail's categories holding several observed assets: the Run's dashboard offers to compare each side by side (R4 B4).
  const dashboardCollections = $derived(categoryRows.flatMap(row => {
    const count = row.objects.filter(object => observedAssetObjects.includes(object)).length
    return count >= 2 ? [{ category: row.category.id, label: row.category.label, count }] : []
  }))

  const droneControlWindowModels = $derived<ReadonlyArray<DroneWindowModel>>(
    droneControlWindows.flatMap((entry, index) => {
      const object = objectById.get(entry.objectId)
      return object === undefined ? [] : [{ ...entry, object, index }]
    }),
  )

  const droneProfileEditorWindowModels = $derived<ReadonlyArray<DroneWindowModel>>(
    droneProfileEditorWindows.flatMap((entry, index) => {
      const object = objectById.get(entry.objectId)
      return object === undefined ? [] : [{ ...entry, object, index }]
    }),
  )

  const procedureSystemWindowModels = $derived<ReadonlyArray<ProcedureSystemWindowModel>>(
    procedureSystemWindows.flatMap((entry, index) => {
      const object = objectById.get(entry.objectId)
      if (object === undefined) return []
      const provider = activePack?.packForObject(object).procedures
      const plantId = provider?.scopeIdForObject(object) ?? null
      return plantId === null || provider === undefined ? [] : [{ ...entry, object, plantId, provider, index }]
    }),
  )
  const foregroundProcedure = $derived(Boolean(ProcedureSystemModal && simulationRunId && procedureSession && procedureSystemWindowModels.length))
  const mapGuidanceVisible = $derived(!surfaceMode && guidanceOverlayVisible && !displayWindowOpen && !foregroundProcedure)
  const visibleGuidanceBottom = $derived(mapGuidanceVisible ? guidanceBottom : 0)
  const timelineOutcome = $derived(scenarioState?.timeline?.executions?.filter(cue => cue.status !== 'complete')
    .map(cue => `${cue.cueId}: ${cue.status}; ${cue.actions.filter(action => action === 'accepted').length}/${cue.actions.length} accepted`).join(' · ') ?? '')
  let dismissedTimelineOutcome = $state('')
  const dismissGuidance = (): void => {
    const guidance = scenarioState?.guidance
    if (!guidance) return
    guidancePreferences = { ...guidancePreferences, dismissedId: guidance.id }
    if (document.activeElement?.closest('.scenario-guidance')) document.getElementById('run-guide-trigger')?.focus({ preventScroll: true })
  }
  const dismissMapNotice = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || foregroundProcedure || displayWindowOpen) return
    if (event.target instanceof Element && event.target.closest('[role="dialog"], dialog, input, textarea, select, [contenteditable="true"]')) return
    if (mapGuidanceVisible) dismissGuidance()
    else if (timelineOutcome && dismissedTimelineOutcome !== timelineOutcome) dismissedTimelineOutcome = timelineOutcome
    else return
    event.preventDefault()
  }

  $effect(() => {
    const liveObjectIds = new Set(objects.map(object => object.id))
    untrack(() => {
      const nextDroneControlWindows = droneControlWindows.filter(entry => liveObjectIds.has(entry.objectId))
      if (nextDroneControlWindows.length !== droneControlWindows.length) {
        droneControlWindows = nextDroneControlWindows
      }
      const nextDroneProfileEditorWindows = droneProfileEditorWindows.filter(entry => liveObjectIds.has(entry.objectId))
      if (nextDroneProfileEditorWindows.length !== droneProfileEditorWindows.length) {
        droneProfileEditorWindows = nextDroneProfileEditorWindows
      }
      const nextProcedureSystemWindows = procedureSystemWindows.filter(entry => liveObjectIds.has(entry.objectId))
      if (nextProcedureSystemWindows.length !== procedureSystemWindows.length) {
        procedureSystemWindows = nextProcedureSystemWindows
      }
    })
  })

  const procedureScopeForObject = (object: OperationalObject): ProcedureRunScope | null => {
    const plantId = activePack?.packForObject(object).procedures?.scopeIdForObject(object) ?? null
    return plantId === null
      ? null
      : { plantId, targetObjectId: object.id, label: object.label }
  }

  const procedureSummariesForObject = (object: OperationalObject): ProcedureRunSummaryGroup => {
    const scope = procedureScopeForObject(object)
    return scope
      ? procedureRunSummariesForScope(procedureRuns, scope, procedureRunDocuments)
      : emptyProcedureRunSummaries
  }

  const openProcedureWindowAt = (object: OperationalObject, procedureId?: ProcedureId, inputFocus?: ProcedureInputFocus): void => {
    if (procedureScopeForObject(object) === null) return
    // One procedure window per unit: opening it again raises and focuses the open one.
    const open = procedureSystemWindows.find(entry => entry.objectId === object.id)
    if (open) {
      procedureSystemWindows = [...procedureSystemWindows.filter(entry => entry.id !== open.id), {
        ...open,
        ...(procedureId === undefined ? {} : { initialProcedureId: procedureId }),
        inputFocus,
        focusRequest: (open.focusRequest ?? 0) + 1,
      }]
      return
    }
    procedureSystemWindows = [
      ...procedureSystemWindows,
      {
        id: nextFloatingWindowId('procedure-system', object.id),
        objectId: object.id,
        inputFocus,
        ...(procedureId === undefined ? {} : { initialProcedureId: procedureId }),
      },
    ]
    void loadProcedureSystemModal()
  }

  // The surface's window opens once the Run is joined, and again after a reset or a role change closed it; a surface
  // this Run cannot show is said in the pane instead (surface-route.ts decides which).
  const surfacePresentation = $derived(surfaceRoute.kind === 'run' || !startupDismissed || !snapshotReady || activePack === null || simulationRunId === null
    ? null
    : presentSurface(surfaceRoute, objectId => {
        const object = objectById.get(objectId)
        return object === undefined ? null : { label: object.label, hasOverview: observedAssetObjects.some(asset => asset.id === object.id), runsProcedures: procedureScopeForObject(object) !== null }
      }, mapVisible))
  const surfaceRefusal = $derived(externalScreen?.kind === 'refused' ? externalScreen.reason : surfacePresentation?.kind === 'refused' ? surfacePresentation.reason : null)
  const surfaceOpens = $derived(surfacePresentation !== null && surfacePresentation.kind !== 'refused')
  let surfaceProcedureWindowId = $state<string | null>(null)
  $effect(() => {
    void perspectiveEpoch
    if (!surfaceOpens) return
    untrack(() => {
      const presentation = surfacePresentation
      // The map surface opens no window: the map is already there.
      if (presentation === null || presentation.kind === 'refused' || presentation.kind === 'map') return
      if (presentation.kind === 'display') {
        requestDisplayWindow(presentation.target, false)
        return
      }
      // The unit shown may have been changed inside the window: it stays the surface's window while it is open.
      if (procedureSystemWindows.some(entry => entry.id === surfaceProcedureWindowId)) return
      const object = objectById.get(presentation.objectId)
      if (object === undefined) throw new Error('A procedures surface was presented for an object the Run does not hold')
      openProcedureWindowAt(object)
      surfaceProcedureWindowId = procedureSystemWindows.find(entry => entry.objectId === object.id)?.id ?? null
    })
  })

  // What an external screen tells the site that frames it (external-screen/greeting.ts): starting until the surface
  // first shows, live, waiting while the live updates reconnect, refused with the sentence the pane shows instead.
  let screenLive = false
  const screenShown = (): void => {
    screenLive = true
    screenGreeting?.status('live')
  }
  const showingOnScreen = (showing: { readonly kind: 'connecting' } | { readonly kind: 'shown' } | { readonly kind: 'problem'; readonly text: string }): void => {
    if (showing.kind === 'shown') screenShown()
    else if (showing.kind === 'problem') screenGreeting?.status('refused', viewRefusal('display'))
  }
  $effect(() => {
    // The site hears a plain sentence: the address's own refusal, or that the view is not in this simulation.
    if (surfaceRefusal !== null) untrack(() => screenGreeting?.status('refused', externalScreen?.kind === 'refused' ? externalScreen.reason : viewRefusal('surface')))
  })
  $effect(() => {
    // The map surface shows once the map is ready, a procedures surface once its window is open. Out of sight
    // (rate 0) nothing draws, so the joined Run with its surface ready to open is live already: the site cuts the
    // screen's hole on live and only then shows the screen, which draws once it is in sight again.
    if (surfaceOpens && (screenPaused || (mapSurface && mapReady) || (surfacePresentation?.kind === 'procedures' && surfaceProcedureWindowId !== null))) untrack(screenShown)
  })
  $effect(() => {
    const failed = startupSteps.find(step => step.status === 'failed')
    if (failed === undefined) return
    untrack(() => {
      // Lost live updates reconnect by themselves; anything else that stops the start is said as it is.
      if (screenLive || failed.id === 'realtime') screenGreeting?.status('waiting')
      else screenGreeting?.status('refused', startRefusal(failed.id, failed.error))
    })
  })

  const placeOnScreen = (placed: TitledSurface): void => {
    if (displayWindowRunId === null) throw new Error('A surface was placed before the page knew its Run')
    requestSurfacePlace({ workspaceId: activeWorkspaceId(), simulationRunId: displayWindowRunId }, placed, { parent: window.parent, origin: location.origin })
  }

  const procedureInputRequests = $derived(simulationRunId === null ? [] : procedureInputViews(
    simulationRunId, procedureRuns, procedureRunDocuments,
    procedureUnitContexts.map(unit => ({ objectId: unit.targetObjectId, label: unit.label, scope: { plantId: unit.plantId, targetObjectId: unit.targetObjectId } })),
  ))

  const openProcedureInputRequest = async (request: ProcedureInputView): Promise<boolean> => {
    const id = simulationRunId, epoch = perspectiveEpoch, session = procedureSession, object = objectById.get(request.objectId)
    const scope = object ? procedureScopeForObject(object) : null
    if (!id || !session || !object || !scope) { status = 'The unit for this procedure request is no longer available.'; return false }
    const current = () => {
      const unit = objectById.get(request.objectId), latestScope = unit ? procedureScopeForObject(unit) : null
      return simulationRunId === id && perspectiveEpoch === epoch && procedureSession === session && latestScope ? resolveProcedureInputFocus(session.snapshot().runs, request.focus, latestScope, id) : null
    }
    const unavailable = (): false => { status = 'This procedure input request is no longer current. No step was opened.'; return false }
    if (!current()) return unavailable()
    try {
      const run = await readProcedureInputTarget(session, request.focus, scope, id)
      if (!run || !current()) return unavailable()
      await loadProcedureSystemModal()
      if (!current()) return unavailable()
      openProcedureWindowAt(object, run.procedureId, request.focus)
      return true
    } catch (error) {
      if (perspectiveEpoch === epoch) status = `Could not open the requested procedure step: ${error instanceof Error ? error.message : String(error)}`
      return false
    }
  }

  const openProcedureSystemAt = (object: OperationalObject, summary?: ProcedureRunSummary): void =>
    openProcedureWindowAt(object, summary?.procedureId)

  const openProcedureSystem = (object: OperationalObject): void => {
    openProcedureSystemAt(object)
  }

  const closeProcedureSystem = (windowId: string): void => {
    procedureSystemWindows = procedureSystemWindows.filter(entry => entry.id !== windowId)
  }

  // An AI agent's Run shows in its unit's procedure window, opened if need be, never focused.
  const showAiProcedureRun = (run: ProcedureRunState): void => {
    const object = objects.find(candidate => procedureScopeForObject(candidate)?.plantId === run.scope.plantId)
    if (object === undefined) return
    procedureSystemWindows = procedureWindowsShowingAiStart(procedureSystemWindows, {
      objectId: object.id,
      run,
      newWindowId: () => nextFloatingWindowId('procedure-system', object.id),
    })
    void loadProcedureSystemModal()
  }

  const retargetProcedureSystem = (windowId: string, objectId: ObjectId): void => {
    procedureSystemWindows = procedureSystemWindows.map(entry => entry.id === windowId
      ? { ...entry, objectId }
      : entry)
  }

  const closeSettings = (): void => {
    settingsModalOpen = false
  }

  const prepareRunStartup = (nextStatus: 'Starting' | 'Resetting'): void => {
    realtimeConnection.disconnect()
    realtimeAttached = false
    liveUpdatesProblem = null
    resetStartupDebug()
    surfaceLoadGeneration += 1
    postReadyPreloadStarted = false
    startupDismissed = false
    latestMapRuntimeDiagnostics = null
    latestDroneMotionFrames = []
    startupSteps = resetStartupStepsAfter(startupSteps, 'simulation-run')
    snapshotReady = false
    mapReady = false
    scenarioDefinition = null
    activePack = null
    status = nextStatus
    startStep('simulation-run')
  }

  const activeRoute = () => parseControlSurfaceRoute(location.pathname)

  const activeWorkspaceId = () => {
    const route = activeRoute()
    return route.workspaceId
  }

  const loadScenarioDefinitionAndPack = async (scenarioId: string): Promise<CompiledScenario> => {
    markStartup('scenario-fetch:start')
    const body = await fetchScenario(scenarioId)
    markStartup('scenario-fetch:done')
    return await loadScenarioDefinitionAndPackFromDefinition(body.scenario)
  }

  // A Pack's start-state layout hint applies once per set of active Packs. The key outlives a Run
  // reset, which reinstalls the same Packs, so the operator's own rail choice stays.
  let appliedSurfaceLayoutKey = ''
  const applySurfaceLayoutHint = (pack: ActivePackViews): void => {
    const key = pack.packs.map(view => view.descriptor.id).join('|')
    if (key === appliedSurfaceLayoutKey) return
    appliedSurfaceLayoutKey = key
    if (railStartsCollapsed(pack.packs)) railLayout.collapse()
  }

  const loadScenarioDefinitionAndPackFromDefinition = async (scenario: CompiledScenario): Promise<CompiledScenario> => {
    markStartup('pack-load:start')
    const nextPack = await loadActivePackViews(scenario.packs)
    markStartup('pack-load:done')
    scenarioDefinition = scenario
    activePack = nextPack
    applySurfaceLayoutHint(nextPack)
    return scenario
  }

  const defaultName = (type: PackCreateObjectType): string => {
    const creation = requireActivePack().creation
    if (!creation) throw new Error(`no active Pack can create ${type.id}`)
    return creation.defaultObjectLabel(type.id, { objects })
  }

  const syncSimulationRunSnapshot = async (): Promise<void> => {
    if (!simulationRunId) return
    const askedAs = perspectiveKey(currentActiveRoleSet())
    const body = await syncSimulationRunSnapshotClient(simulationRunId)
    if (perspectiveKey(currentActiveRoleSet()) !== askedAs) return
    objects = [...body.snapshot.objects]
    scenarioState = body.snapshot.scenario
    clock = clockOrder.published(body.snapshot.clock)
  }

  /** A reconnected channel without a perspective missed what happened while it was down: read the Run again, as joining did. */
  const resyncAfterReconnect = async (): Promise<void> => {
    try {
      await syncSimulationRunSnapshot()
    } catch (err) {
      if (realtimeAttached) liveUpdatesProblem = `Live updates are back, but the Run could not be read again: ${err instanceof Error ? err.message : String(err)}`
      return
    }
    routeRevision += 1
    procedureRevision += 1
    if (realtimeAttached) liveUpdatesProblem = null
    await refreshExecution()
  }

  const switchUnderWay = (): boolean => {
    if (pendingRoleIds === null) return false
    commandFeedback = noteAction(commandFeedback, 'Switching roles; issue this again once the switch completes')
    return true
  }

  const sendCommand = async (capabilityId: string, input: unknown, subject: string): Promise<void> => {
    if (!simulationRunId) return
    if (switchUnderWay()) return
    const issued = beginAction(commandFeedback, subject)
    commandFeedback = issued.feedback
    let body
    try {
      body = await invokeSimulationRunCapability(simulationRunId, { capabilityId, input })
    } catch (err) {
      commandFeedback = failAction(commandFeedback, issued.actionId, err instanceof Error ? err.message : String(err))
      return
    }
    if (body.kind !== 'command') {
      commandFeedback = failAction(commandFeedback, issued.actionId, `Capability ${capabilityId} is not a command`)
      return
    }
    commandFeedback = settleCommand(commandFeedback, issued.actionId, body.result)
    if (body.result.ok) await syncSimulationRunSnapshot()
  }

  const sendRealtimeInput = (input: Parameters<typeof realtimeConnection.sendRuntimeInput>[1]): void => {
    if (!simulationRunId) throw new Error('simulation run is not ready')
    realtimeConnection.sendRuntimeInput(simulationRunId, input)
  }

  const subscribeDroneMotionFrames = (consumer: DroneMotionFrameConsumer): (() => void) => {
    droneMotionFrameConsumers.add(consumer)
    if (latestDroneMotionFrames.length > 0) consumer(latestDroneMotionFrames)
    return () => {
      droneMotionFrameConsumers.delete(consumer)
    }
  }

  const publishDroneMotionFrames = (frames: ReadonlyArray<DroneMotionFrame>): void => {
    if (frames.length === 0) return
    latestDroneMotionFrames = frames
    for (const consumer of droneMotionFrameConsumers) consumer(frames)
  }

  const deleteObject = async (object: OperationalObject): Promise<void> => {
    await sendCommand(deleteObjectCommandKind, { objectId: object.id }, `Deleting ${object.label}`)
  }

  const createObject = async (draft: CreateDraft): Promise<void> => {
    placement.clearDraft()
    const pack = requireActivePack()
    if (!pack.creation) throw new Error('active Packs do not support object creation')
    const command = pack.creation.buildCreateObjectCommand(
      draft.objectType.id,
      draft.label.trim() || defaultName(draft.objectType),
      draft.geometry,
      draft.parameters,
    )
    await sendCommand(command.kind, command.payload, `Creating ${draft.objectType.label}`)
  }

  /** One path for map clicks: a map-target panel takes every target click; otherwise the Pack's targeting sends. */
  const followMapClick = (route: MapClickRoute): void => {
    if (route.kind === 'display') {
      // A placement takes the map over; a unit chosen or an open map-target panel never routes a display.
      if (placementMode === null) openDisplayFromPress(route.objectId)
      return
    }
    if (route.kind === 'none') return
    if (route.kind === 'select') {
      selectedControllerId = route.objectId
      if (route.note !== null) commandFeedback = noteAction(commandFeedback, route.note)
      return
    }
    if (route.kind === 'note') {
      commandFeedback = noteAction(commandFeedback, route.text)
      return
    }
    if (route.kind === 'openPanel') {
      setSurfacePanelOpen(route.panelId, true)
      selectObjectById(route.objectId)
      return
    }
    if (route.kind === 'deselect') {
      selectedControllerId = null
      return
    }
    if (route.kind === 'panel') {
      const onMapTarget = mapTargetPanel?.onMapTarget
      if (!onMapTarget) throw new Error('a map target was routed to a panel that has not connected onMapTarget')
      onMapTarget(route.controllerId, route.target)
      return
    }
    void sendCommand(route.command.kind, route.command.payload, route.subject)
  }

  // A press opens the object's display; on close the window gives focus back to where the press came from: the rail
  // row, else the map.
  const openDisplayFromPress = (objectId: ObjectId): void => {
    const object = objectById.get(objectId)
    if (object === undefined) return
    const active = document.activeElement
    if (!(active instanceof HTMLElement && active.closest('.control-rail') !== null)) {
      document.querySelector<HTMLElement>('.surface-main .maplibregl-canvas')?.focus({ preventScroll: true })
    }
    openProcessDisplay(object)
  }

  const selectObject = (object: OperationalObject): void => {
    focusedMapObjectId = null
    markSeen(object)
    requireActivePack()
    followMapClick(routeObjectClick(object, mapClickContext))
  }

  const selectGround = (point: GeoJsonPoint): void => {
    followMapClick(routeGroundClick(point, mapClickContext))
  }

  const previewTarget = (object: OperationalObject): PackTargetPreview | null =>
    previewObjectTarget(object, mapClickContext)

  /** A panel's selection, shared with the map; null clears it. */
  const selectObjectById = (objectId: ObjectId | null): void => {
    if (objectId === null) {
      selectedControllerId = null
      return
    }
    const object = objectById.get(objectId)
    if (!object) throw new Error(`a surface panel selected ${objectId}, which this screen does not hold`)
    markSeen(object)
    selectedControllerId = object.id
  }

  const connectPanelInteraction = (panel: PackSurfacePanelContribution, interaction: SurfacePanelInteraction): (() => void) => {
    assertPanelInteraction(panel, interaction)
    panelInteractions = { ...panelInteractions, [panel.id]: interaction }
    return () => {
      if (panelInteractions[panel.id] !== interaction) return
      const { [panel.id]: _released, ...rest } = panelInteractions
      panelInteractions = rest
    }
  }

  const deliverPanelKey = (key: PanelKey): boolean => {
    const panel = keymapPanel
    if (!panel) return false
    return panelInteractions[panel.id]?.onKey?.(key) ?? false
  }

  const connectWebSocket = (id: SimulationRunId): void => {
    startStep('realtime')
    realtimeAttached = false
    status = 'Connecting realtime updates'
    latestDroneMotionFrames = []
    realtimeConnection.connect(id, {
      onOpen: () => {
        status = 'Realtime channel open'
      },
      onClose: (retry) => {
        realtimeAttached = false
        liveUpdatesProblem = `Live updates lost · reconnecting${retry.attempt > 1 ? ` (attempt ${retry.attempt})` : ''}`
        if (startupSteps.find(step => step.id === 'realtime')?.status !== 'failed') failStep('realtime', 'Realtime channel disconnected')
        if (pendingRoleIds !== null) failRoleSwitch(pendingRoleIds, 'The realtime channel closed before the Run answered; this screen keeps its roles')
      },
      onError: (message) => {
        status = message
        failStep('realtime', message)
      },
      onInvalidMessage: (message) => {
        status = message
      },
      onReady: (parsed, resumed) => {
        // The connection came back: World may have restarted for a release, so the page reads what its address serves.
        if (resumed) lookForRelease()
        const refuse = (message: string): void => {
          failStep('realtime', message)
          if (resumed) liveUpdatesProblem = message
        }
        if (parsed.simulationRunId !== id) {
          refuse(`Realtime attached to ${parsed.simulationRunId}, expected ${id}`)
          return
        }
        if (expectedRealtimeScenarioId !== null && parsed.scenarioId !== expectedRealtimeScenarioId) {
          refuse(`Realtime attached to scenario ${parsed.scenarioId ?? 'none'}, expected ${expectedRealtimeScenarioId}`)
          return
        }
        realtimeAttached = true
        // Batches held out of sight belong to the connection before; a ready that resumes reads the Run afresh.
        heldBatches = []
        heldOverflowed = false
        if (screenLive) screenGreeting?.status('live')
        procedureEvidenceRevision += 1
        if (parsed.clock) clock = clockOrder.published(parsed.clock)
        if (parsed.perspective) adoptPerspective(parsed.perspective)
        status = 'Connected'
        completeStep('realtime')
        completeReadyWhenReady()
        // A role Run's ready carries the perspective's snapshot, and adoptPerspective has already read it in.
        if (resumed) {
          if (parsed.perspective) liveUpdatesProblem = null
          else void resyncAfterReconnect()
        }
      },
      onEvent: (parsed) => {
        if (parsed.simulationRunId !== id) return
        if (expectedRealtimeScenarioId !== null && parsed.scenarioId !== expectedRealtimeScenarioId) return
        if (!realtimeAttached) return
        // Out of sight the page changes nothing: the batches wait, in order, and apply at once when it is in sight.
        if (screenPaused) { holdWhilePaused(parsed); return }
        applyRunEvents(parsed)
      },
      onRoleRefused: (parsed) => {
        if (pendingRoleIds !== null) failRoleSwitch(pendingRoleIds, parsed.message)
      },
      onRuntimeRealtime: (parsed) => {
        if (parsed.simulationRunId !== id) return
        if (expectedRealtimeScenarioId !== null && parsed.scenarioId !== expectedRealtimeScenarioId) return
        if (!realtimeAttached) return
        for (const message of parsed.messages) if (message.type === 'pack.data.changed') {
          const payload = packDataChangedSchema.safeParse(message.payload)
          if (payload.success) packDataRevisions = { ...packDataRevisions, [payload.data.packId]: payload.data.revision }
        }
        // Motion frames are for the eye: out of sight they are passed over.
        if (screenPaused) return
        const frames = parsed.messages.flatMap(message => {
          try {
            return parseDroneMotionFramesRealtimeMessage(message)?.payload.frames ?? []
          } catch (err) {
            status = err instanceof Error ? err.message : String(err)
            return []
          }
        })
        publishDroneMotionFrames(frames)
      },
    }, currentActiveRoleSet())
  }

  // The event batches an out-of-sight external screen holds; past HELD_BATCHES_MAX it reads the Run afresh instead.
  const HELD_BATCHES_MAX = 600
  let heldBatches: SimulationRunEventBatchMessage[] = []
  let heldOverflowed = false
  const holdWhilePaused = (batch: SimulationRunEventBatchMessage): void => {
    if (heldOverflowed) return
    if (heldBatches.length >= HELD_BATCHES_MAX) { heldBatches = []; heldOverflowed = true; return }
    heldBatches.push(batch)
  }
  $effect(() => {
    if (screenPaused) return
    untrack(() => {
      const batches = heldBatches, overflowed = heldOverflowed
      heldBatches = []
      heldOverflowed = false
      if (overflowed) void resyncAfterReconnect()
      else for (const batch of batches) applyRunEvents(batch)
    })
  })

  const applyRunEvents = (parsed: SimulationRunEventBatchMessage): void => {
    const applied = applySimulationRunEventBatchMessage({ objects, selectedControllerId, scenarioState }, parsed)
    if (applied.objectUpdate) {
      objects = [...applied.objectUpdate.objects]
      selectedControllerId = applied.objectUpdate.selectedControllerId
    }
    if (applied.scenarioUpdate) {
      scenarioState = applied.scenarioUpdate
    }
    if (applied.clockUpdate) {
      clock = clockOrder.published(applied.clockUpdate)
    }
    if (applied.routesChanged) {
      routeRevision += 1
    }
    // Some commands update a Pack's I&C state while paused without
    // upserting its object or moving the simulation clock.
    if (parsed.events.some(event => event.type === 'command.result' && event.result?.ok === true)) procedureEvidenceRevision += 1
    if (parsed.events.some(event => event.type.startsWith('procedure.') || event.type === 'object.deleted')) {
      // Only a live batch opens a window: the snapshot and Run reads never do.
      for (const runId of procedureAiStartedRunIds(parsed.events)) aiStartedProcedureRunIds.add(runId)
      procedureRevision += 1
    }
  }

  /** A fresh snapshot of a new perspective replaces every Run-scoped store; the map view and panel sizes stay. */
  const adoptPerspective = (perspective: RealtimePerspective): void => {
    if (heldRoleIds !== null && !sameRoleSet(heldRoleIds, perspective.roleIds)) {
      guidanceSession?.forgetAttemptReference()
      // A same-id public object does not make an earlier role's rich inspection safe to retain.
      displayWindowReturnFocus = null
      closeDisplayWindow()
      conversationDisplays = []
      droneControlWindows = []
      droneProfileEditorWindows = []
      procedureSystemWindows = []
      procedureSession?.dispose()
      procedureRuns = []
      procedureRunDocuments = new Map()
      aiStartedProcedureRunIds.clear()
      status = 'The exercise role changed. Private windows were closed.'
    }
    const declaration = runRolesOf(perspective.compiledScenario)
    const perspectiveContext: PackTargetContext = declaration !== null
      ? { objects: perspective.snapshot.objects, viewer: viewerForRoleSet(declaration, perspective.roleIds) }
      : { objects: perspective.snapshot.objects }
    const startingId = startingSelection(perspective.snapshot.objects, perspectiveContext)
    const stores = storesForPerspective(
      perspective,
      { epoch: perspectiveEpoch, roleIds: heldRoleIds, feedback: commandFeedback },
      object => object.id === startingId,
    )
    // A join or reset still installing the Run's scenario and Packs installs
    // this same perspective's Compiled Scenario itself: no switch can be asked
    // for (or under way) while it runs.
    if (scenarioDefinition !== null) scenarioDefinition = stores.compiledScenario
    objects = [...stores.objects]
    scenarioState = stores.scenarioState
    clock = clockOrder.published(stores.clock)
    selectedControllerId = stores.selectedControllerId
    seenRevisions = new Map(stores.seenRevisions)
    packDataRevisions = { ...stores.packDataRevisions }
    packPanelSelections = { ...stores.packPanelSelections }
    commandFeedback = stores.commandFeedback
    placement.cancel()
    latestDroneMotionFrames = []
    routeRevision += 1
    procedureRevision += 1
    // One switch is outstanding at a time, so a new epoch is its answer.
    if (perspective.epoch !== perspectiveEpoch) pendingRoleIds = null
    perspectiveEpoch = perspective.epoch
    heldRoleIds = perspective.roleIds
    configureActiveRoleSet(perspective.roleIds)
    keepRoleSet(perspective.roleIds)
    // A held role is seen, so holding it, however gained, ticks its See box for good.
    keepHiddenRoles(hiddenOnceHeld(hiddenRoleIds, perspective.roleIds))
  }

  const failRoleSwitch = (roleIds: ReadonlyArray<string>, reason: string): void => {
    pendingRoleIds = null
    const subject = runRoles ? `Switching to ${roleSetText(runRoles, roleIds)}` : 'Switching roles'
    const issued = beginAction(commandFeedback, subject)
    commandFeedback = failAction(issued.feedback, issued.actionId, reason)
  }

  const roleSetKey = (): string => {
    const route = activeRoute()
    return roleSetStorageKey(route.workspaceId, route.mode === 'simulation-run' ? route.simulationRunId : '')
  }

  /** This tab's role set lives in the World frame URL and sessionStorage, never in a cookie. */
  const keepRoleSet = (roleIds: ReadonlyArray<string> | null): void => {
    writeStoredRoleSet(sessionStorage, roleSetKey(), roleIds)
    history.replaceState(history.state, '', `${location.pathname}${searchWithRoleSet(location.search, roleIds)}`)
  }

  const hiddenRolesKey = (): string => {
    const route = activeRoute()
    return hiddenRolesStorageKey(route.workspaceId, route.mode === 'simulation-run' ? route.simulationRunId : '')
  }

  /** This tab's unseen roles live in sessionStorage only: a display filter, never sent to the Run. */
  const keepHiddenRoles = (roleIds: ReadonlyArray<string>): void => {
    const changed = roleIds.length !== hiddenRoleIds.length || roleIds.some(roleId => !hiddenRoleIds.includes(roleId))
    hiddenRoleIds = roleIds
    writeStoredHiddenRoles(sessionStorage, hiddenRolesKey(), roleIds)
    // The map projects its objects again, so what this tab no longer sees leaves it, and what it sees again returns.
    if (changed) routeRevision += 1
  }

  /** The role bar's dialog: keep what this tab sees, and ask the Run for the role set when it changed. */
  const applyRoleDialog = (result: RoleDialogResult): void => {
    if (!heldRoleIds) throw new Error('The role dialog applies to a screen that holds roles')
    roleDialogOpen = false
    keepHiddenRoles(result.hidden)
    requestRoleChange(roleDialogChange(heldRoleIds, result))
  }

  const requestRoleChange = (change: RoleSetChange): void => {
    if (change.kind === 'unchanged') return
    if (resettingScenario) return
    if (change.kind === 'refused') {
      commandFeedback = noteAction(commandFeedback, change.reason)
      return
    }
    if (!simulationRunId || !runRoles) throw new Error('A role change needs a joined Run that declares roles')
    if (pendingRoleIds !== null) {
      commandFeedback = noteAction(commandFeedback, 'A role switch is already under way')
      return
    }
    try {
      realtimeConnection.setRoles(simulationRunId, change.roleIds)
    } catch (err) {
      failRoleSwitch(change.roleIds, err instanceof Error ? err.message : String(err))
      return
    }
    pendingRoleIds = change.roleIds
    commandFeedback = beginAction(commandFeedback, `Switching to ${roleSetText(runRoles, change.roleIds)}`).feedback
  }

  /** A role Run refused this screen's role set: show the picker from the public presence. */
  const openRolePicker = async (id: SimulationRunId): Promise<void> => {
    const presence = await fetchRunPresence(id)
    if (!presence.roles) {
      // The Run declares no roles; the URL named some. Play it in open mode.
      keepRoleSet(null)
      configureActiveRoleSet(null)
      commandFeedback = noteAction(commandFeedback, 'This Run declares no roles')
      await joinSimulationRun()
      return
    }
    keepRoleSet(null)
    rolePicker = { runTitle: presence.title, declaration: presence.roles, holders: presence.roles.holders }
  }

  const loadRoleHolders = async (): Promise<Readonly<Record<string, number>>> => {
    const route = activeRoute()
    if (route.mode !== 'simulation-run') throw new Error('simulation run route expected')
    const presence = await fetchRunPresence(route.simulationRunId)
    if (!presence.roles) throw new Error('This Run no longer declares roles')
    return presence.roles.holders
  }

  const joinWithRoles = (result: RoleDialogResult): void => {
    keepRoleSet(result.roleIds)
    keepHiddenRoles(result.hidden)
    rolePicker = null
    void joinSimulationRun()
  }

  const simulationRunIdFromPath = (): SimulationRunId => {
    const route = activeRoute()
    if (route.mode !== 'simulation-run') throw new Error('simulation run route expected')
    if (location.pathname !== route.canonicalPath) {
      const search = new URLSearchParams({ ...(routeFocus === null ? {} : { focus: routeFocus }), ...surfaceRouteQuery(surfaceRoute) }).toString()
      history.replaceState(null, '', `${route.canonicalPath}${searchWithRoleSet(search, roleSetFromSearch(location.search))}`)
    }
    return route.simulationRunId
  }

  const completeStartupFromResponse = async (
    response: SimulationRunResponse,
    config: {
      readonly setActiveStartupStep: (id: StartupStepId) => void
    },
  ): Promise<void> => {
    const source = startupScenarioSource(response, scenarioDefinition, currentActiveRoleSet() !== null)
    const scenarioId = source.kind === 'scenario-fetch' ? source.scenarioId : source.scenario.id
    const packScenario = source.kind === 'installed'
      ? source.scenario
      : source.kind === 'run-read'
        ? await loadScenarioDefinitionAndPackFromDefinition(source.scenario)
        : await loadScenarioDefinitionAndPack(source.scenarioId)
    if (packScenario.id !== scenarioId || !activePack) throw new Error(`scenario packs failed to load for ${scenarioId}`)
    await completeControlSurfaceStartupFromSnapshot({
      response,
      startStep,
      completeStep,
      setActiveStartupStep: config.setActiveStartupStep,
      setSimulationRunId: id => {
        simulationRunId = id
      },
      setObjects: nextObjects => {
        objects = nextObjects
      },
      setScenarioState: nextState => {
        scenarioState = nextState
      },
      setClock: nextClock => {
        clock = clockOrder.published(nextClock)
      },
      setExpectedRealtimeScenarioId: scenarioId => {
        expectedRealtimeScenarioId = scenarioId
      },
      setSelectedControllerId: id => {
        selectedControllerId = id
      },
      startingControllerId: list => startingSelection(list, targetContextFor(list)),
      setSeenRevisions: nextSeen => {
        seenRevisions = nextSeen
      },
      setSnapshotReady: ready => {
        snapshotReady = ready
      },
      loadSurfaceForScenario,
      completeObjectsWhenReady,
      connectRealtime: connectWebSocket,
    })
  }

  const joinSimulationRun = async (): Promise<void> => {
    if (resettingScenario) return
    prepareRunStartup('Starting')
    let activeStartupStep: StartupStepId = 'simulation-run'
    try {
      const id = simulationRunIdFromPath()
      const route = activeRoute()
      if (route.mode !== 'simulation-run') throw new Error('simulation run route expected')
      let requestedRoleIds: ReadonlyArray<string> | null
      try {
        requestedRoleIds = initialRoleSet({ search: location.search, storage: sessionStorage, key: roleSetKey() })
      } catch (err) {
        keepRoleSet(null)
        commandFeedback = noteAction(commandFeedback, `Stored roles were unreadable and were cleared: ${err instanceof Error ? err.message : String(err)}`)
        requestedRoleIds = null
      }
      // An external screen plays the role set its item names, and no other.
      if (screenView !== null) requestedRoleIds = screenView.item.roles ?? null
      configureActiveRoleSet(requestedRoleIds)
      heldRoleIds = requestedRoleIds
      try {
        hiddenRoleIds = readStoredHiddenRoles(sessionStorage, hiddenRolesKey())
      } catch (err) {
        keepHiddenRoles([])
        commandFeedback = noteAction(commandFeedback, `Stored See choices were unreadable and were cleared: ${err instanceof Error ? err.message : String(err)}`)
      }
      pendingRoleIds = null
      perspectiveEpoch = 0
      markStartup('join-request:start')
      let body
      // An external screen's Run is made ready first (loaded, or made fresh under its own name), then joined, so a
      // new Run costs no failed join.
      if (screenView !== null) await ensureExternalRun(id, screenView.item.item)
      try {
        // The screens of one Run that a site frames start together and take one read of it.
        body = await (sharesRunConnection ? joinSimulationRunShared(id, browserSharedRunSocketPorts()) : joinSimulationRunClient(id))
      } catch (err) {
        const code = worldApiErrorCode(err)
        // An external screen never shows the role picker: its item names its roles.
        if (externalScreen !== null) throw err
        if (code !== 'role_required' && code !== 'unknown_role') throw err
        await openRolePicker(id)
        return
      }
      markStartup('join-request:done')
      if (heldRoleIds !== null) keepRoleSet(heldRoleIds)
      await completeStartupFromResponse(body, {
        setActiveStartupStep: id => {
          activeStartupStep = id
        },
      })
      void refreshExecution()
    } catch (err) {
      failStep(activeStartupStep, err)
    }
  }

  const resetScenario = async (): Promise<void> => {
    if (!simulationRunId || resettingScenario || switchUnderWay()) return
    resettingScenario = true
    closeSettings()
    const reset = beginAction(commandFeedback, 'Resetting scenario')
    commandFeedback = reset.feedback
    let activeStartupStep: StartupStepId | null = null
    try {
      const body = await resetSimulationRun(simulationRunId)
      activeStartupStep = 'simulation-run'
      prepareRunStartup('Resetting')
      await completeStartupFromResponse(body, {
        setActiveStartupStep: id => {
          activeStartupStep = id
        },
      })
      commandFeedback = completeAction(commandFeedback, reset.actionId)
    } catch (err) {
      if (activeStartupStep !== null) failStep(activeStartupStep, err)
      commandFeedback = failAction(commandFeedback, reset.actionId, err instanceof Error ? err.message : String(err))
    } finally {
      resettingScenario = false
    }
  }

  const handleMapReady = (): void => {
    mapReady = true
    markStartup('map:ready')
    if (startupSteps.find(step => step.id === 'map')?.status !== 'done') completeStep('map')
    void completeObjectsWhenReady()
  }

  const handleMapError = (message: string): void => {
    if (!mapReady) {
      failStep('map', message)
      return
    }
    status = message
  }

  runOnMount(() => {
    longTaskMonitor = createLongTaskDiagnosticsMonitor()
    const cleanupInternalDiagnosticsGlobal = installInternalDiagnosticsGlobal({
      snapshot: currentInternalDiagnostics,
      clear: clearInternalDiagnostics,
    })
    // An external screen's address names its theme; it is applied, never stored as the reader's choice. A choice made
    // on a screen with the map's switch wins over the address (theme.ts).
    const nextTheme = initialTheme(addressTheme)
    theme = nextTheme
    if (getTheme() !== nextTheme) applyTheme(nextTheme)
    railLayout.initialize()
    const removePlacementGlobalEvents = installPlacementGlobalEvents({
      placementMode: () => placementMode,
      cancel: placement.cancel,
      finishPolygon: placement.finishPolygon,
    })
    let route
    try {
      route = activeRoute()
      if (route.mode !== 'simulation-run') throw new Error('control surface route expected')
    } catch (err) {
      failStep('route', err)
      return () => {
        cleanupInternalDiagnosticsGlobal()
        longTaskMonitor?.stop()
        longTaskMonitor = null
        removePlacementGlobalEvents()
        railLayout.stopResize()
      }
    }
    if (window.self === window.top) {
      const search = new URLSearchParams({ world: route.simulationRunId })
      if (routeFocus !== null) search.set('focus', routeFocus)
      if (externalScreen === null || screenView !== null) for (const [name, value] of Object.entries(surfaceRouteQuery(surfaceRoute))) search.set(name, value)
      const target = `/workspaces/${encodeURIComponent(route.workspaceId)}?${search}`
      // An external screen opened on its own makes its Run ready first, so the Host's page opens a Run that exists.
      if (screenView === null) window.location.replace(target)
      else void ensureExternalRun(route.simulationRunId, screenView.item.item).then(
        () => window.location.replace(target),
        (err: unknown) => failStep('route', err),
      )
      return () => {
        cleanupInternalDiagnosticsGlobal()
        longTaskMonitor?.stop()
        longTaskMonitor = null
        removePlacementGlobalEvents()
        railLayout.stopResize()
      }
    }
    // Before any awaited startup: the Host may relay displays as soon as this page listens.
    displayWindowRunId = route.simulationRunId
    const workspaceId = route.workspaceId
    // A surface page neither reads nor writes them: a window opened from another starts with a copy of its opener's session storage.
    const key = surfaceMode ? null : runViewPreferencesKey(workspaceId, route.simulationRunId)
    let preferences = initialRunViewPreferences()
    if (key !== null) try { preferences = readRunViewPreferences(sessionStorage, key) } catch { /* Storage can be denied. */ }
    guidancePreferences = preferences.guidance
    alarmStripVisible = preferences.alarms
    layoutControlsVisible = preferences.layout
    surfacePanelOpen = { ...preferences.panels }
    mapLayerGroupVisibility = { ...preferences.layers }
    weatherLayerVisible = preferences.weather
    categoryMapVisibility = { ...preferences.categories }
    layoutMode = preferences.layoutMode
    dismissedTimelineOutcome = ''
    viewPreferencesKey = key
    const receiveDisplayWindowMessage = (event: MessageEvent): void => {
      const message = readDisplayWindowHostMessage(event, { origin: location.origin, parent: window.parent, workspaceId })
      if (message === null) return
      if (message.kind === 'rejected') {
        status = `Process display window: ${message.reason}`
        return
      }
      if (message.kind === 'views') {
        conversationDisplays = message.views
        // Each refused listing is left out on its own and said; the rest of the list is shown.
        if (message.refused.length > 0) status = `Process display window: ${message.refused.map(refused => refused.reason).join('; ')}`
        return
      }
      if (message.kind === 'subject-open') {
        requestDisplayWindow({ kind: 'subject', runId: message.runId, subject: message.subject, title: message.title }, false)
        return
      }
      requestDisplayWindow({ kind: 'listing', listing: message.view }, false)
    }
    // The Host answers the ready message below with whether the Run offers its Assistant room.
    const receiveRunAssistantOffer = (event: MessageEvent): void => {
      const offer = readRunAssistantOffer(event, { origin: location.origin, parent: window.parent })
      if (offer === null) return
      if (offer.kind === 'rejected') {
        status = `Run Assistant: ${offer.reason}`
        return
      }
      runAssistantOffered = offer.available
    }
    const receivePresentationMessage = (event: MessageEvent): void => guidanceSession?.receive(event)
    window.addEventListener('message', receivePresentationMessage)
    window.addEventListener('message', receiveDisplayWindowMessage)
    window.addEventListener('message', receiveRunAssistantOffer)
    window.addEventListener('storage', followStoredTheme)
    // Only Leitbild's own shell hears it: framed by another site, a message for Leitbild's origin would only be refused.
    if (externalScreen === null) window.parent.postMessage(displayWindowReadyMessage(), location.origin)
    // An external screen greets the site that frames it, when that site is one the server lets frame it.
    const parentOrigin = externalScreen === null ? null : screenParentOrigin({ framed: window.parent !== window, ownOrigin: location.origin, ancestorOrigins: location.ancestorOrigins, referrer: document.referrer })
    let stopLeaving = (): void => {}
    if (parentOrigin !== null) {
      const viewId = new URLSearchParams(location.search).get('view')
      // Out of sight the page draws nothing: no animation frames, its animations stand (page-rest.ts).
      const pageRest = createPageRest(window)
      const greeting = createScreenGreeting({
        ports: {
          parent: window.parent,
          parentOrigin,
          listen: receive => {
            const listener = (event: MessageEvent): void => receive(event)
            window.addEventListener('message', listener)
            return () => window.removeEventListener('message', listener)
          },
        },
        run: route.simulationRunId,
        view: screenView?.view.id ?? (viewId !== null && /^[A-Za-z0-9._:-]{1,64}$/.test(viewId) ? viewId : null),
        onRate: fps => {
          screenPaused = fps === 0
          if (screenPaused) pageRest.rest()
          else pageRest.wake()
          // The Run sends this screen nothing while it is out of sight, and what it missed when it is in sight again.
          realtimeConnection.rest(screenPaused)
        },
        onUse: active => { screenUsing = active; noteScreenInUse(active) },
      })
      screenGreeting = greeting
      greeting.start()
      stopLeaving = onUnusedEscape(window, () => greeting.leave())
    } else if (externalScreen !== null || (route.mode === 'simulation-run' && EXTERNAL_RUN_ID_PATTERN.test(route.simulationRunId))) {
      // No site tells this page a rate: a screen no listed site frames, or a shared-screens Run shown in Leitbild's own
      // page, where a screen opened on its own lands. It is out of sight while its tab is hidden; then it asks the Run
      // nothing, and a shared-screens Run whose every page is so holds its clock (registry `watching`). A visible one
      // counts as watched however long nobody touches it: a wall screen shows the demo to a room with no input.
      const followTab = (): void => {
        if (externalScreen !== null) screenPaused = document.hidden
        realtimeConnection.rest(document.hidden)
      }
      followTab()
      document.addEventListener('visibilitychange', followTab)
      stopLeaving = () => document.removeEventListener('visibilitychange', followTab)
    }
    completeStep('route')
    completeStep('interface')
    if (externalScreen?.kind === 'refused') {
      // An address that names nothing of the list is said in the pane and to the site; there is no Run to join.
      startupDismissed = true
      screenGreeting?.status('refused', externalScreen.reason)
      return () => {
        viewPreferencesKey = null
        stopLeaving()
        screenGreeting?.stop()
        window.removeEventListener('message', receivePresentationMessage)
        window.removeEventListener('message', receiveDisplayWindowMessage)
        window.removeEventListener('message', receiveRunAssistantOffer)
        cleanupInternalDiagnosticsGlobal()
        longTaskMonitor?.stop()
        longTaskMonitor = null
        removePlacementGlobalEvents()
        railLayout.stopResize()
      }
    }
    preloadOperationalMapModule()
    preloadSurfaceWindow()
    void joinSimulationRun()
    // Out of sight, an external screen asks the Run nothing. The screens of one Run share one read a second.
    const executionPoll = sharesRunConnection
      ? createSharedPoll({
          name: `${route.workspaceId}:${route.simulationRunId}:execution`,
          everyMs: 1_000,
          read: () => fetchRunExecution(route.simulationRunId),
          apply: applyExecution,
          wanted: () => !screenPaused && simulationRunId !== null,
          ports: browserSharedRunSocketPorts(),
        })
      : (() => { const id = window.setInterval(() => { if (!screenPaused) void refreshExecution() }, 1_000); return { stop: () => window.clearInterval(id) } })()
    const alarmSound = startPageAlarmSound({ workspaceId: route.workspaceId, runId: route.simulationRunId, onView: view => { alarmSoundView = view } })
    pageAlarmSound = alarmSound
    return () => {
      viewPreferencesKey = null
      stopLeaving()
      screenGreeting?.stop()
      window.removeEventListener('message', receivePresentationMessage)
      window.removeEventListener('message', receiveDisplayWindowMessage)
      window.removeEventListener('message', receiveRunAssistantOffer)
      window.removeEventListener('storage', followStoredTheme)
      cleanupInternalDiagnosticsGlobal()
      longTaskMonitor?.stop()
      longTaskMonitor = null
      removePlacementGlobalEvents()
      railLayout.stopResize()
      realtimeConnection.disconnect()
      executionPoll.stop()
      alarmSound.stop()
      pageAlarmSound = null
    }
  })

  $effect(() => {
    if (createDraft) void loadCreateObjectModal()
  })

  $effect(() => {
    const panels = surfacePanels
    const key = panels.map(panel => panel.id).join('|')
    if (key === appliedSurfacePanelKey) return
    untrack(() => {
      // Keep only the choices this tab made for panels that still exist; an untouched panel follows its defaultOpen.
      const ids = new Set(panels.map(panel => panel.id))
      surfacePanelOpen = Object.fromEntries(Object.entries(surfacePanelOpen).filter(([id]) => ids.has(id)))
      appliedSurfacePanelKey = key
    })
  })

  $effect(() => {
    if (!richOperationalUiReady) return
    for (const panel of surfacePanels) {
      if (surfacePanelIsOpen(panel, surfacePanelOpen)) void loadSurfacePanel(panel.id)
    }
  })

  $effect(() => {
    const id = simulationRunId
    void perspectiveEpoch
    if (!id) return
    const next = createProcedureSession({
      simulationRunId: id,
      onError: error => { console.warn('Background procedure document load failed; selecting it will retry.', error) },
    })
    untrack(() => {
      aiStartedProcedureRunIds.clear()
      procedureSession = next
      next.subscribe(state => { procedureRuns = state.runs; procedureRunDocuments = state.documents })
    })
    return () => { next.dispose() }
  })

  // An AI agent's live start shows once its Run is read: once per start, so a
  // window the person closes stays closed until an AI agent starts again.
  $effect(() => {
    const runs = procedureRuns
    untrack(() => {
      if (aiStartedProcedureRunIds.size === 0) return
      const read = procedureAiStartsRead(runs, aiStartedProcedureRunIds)
      for (const runId of read.settled) aiStartedProcedureRunIds.delete(runId)
      for (const run of read.show) showAiProcedureRun(run)
    })
  })

  $effect(() => {
    const session = procedureSession
    const revision = procedureRevision
    const hasProcessPlant = scenarioDefinition?.packs.includes('process-plant') === true
    if (!session || !hasProcessPlant) return
    let active = true
    untrack(() => {
      void session.refreshRuns().catch(error => {
        if (active) status = error instanceof Error ? error.message : String(error)
      })
    })
    return () => { active = false }
  })

</script>

<svelte:window onkeydown={dismissMapNotice} />

{#if !startingView}
  <div class="boot-shell"></div>
{:else}
  <div
    bind:this={surfaceShell}
    class:rail-collapsed={railLayout.collapsed}
    class:rail-drawer={railLayout.drawer}
    class:no-rail={!railVisible}
    class="app-shell"
    style={`--rail-width: ${railVisible ? railLayout.width : 0}px`}
    style:--drawer-width={`${railLayout.panelWidth}px`}
  >
    {#if railVisible && railConfig}
      {#if railLayout.drawer}
        {#if !railLayout.collapsed}<button class="rail-drawer-shade" type="button" aria-label="Close menu drawer" onclick={railLayout.collapse}></button>{/if}
        <button class="rail-drawer-toggle" type="button" aria-expanded={!railLayout.collapsed} onclick={railLayout.toggleDrawer}>{railLayout.collapsed ? 'Menu' : 'Close menu'}</button>
      {/if}
      <ControlRail
        status={mapWarnings || status}
        {systemStatusTone}
        {appVersion}
        {footerVisible}
        collapsed={railLayout.collapsed}
        {categoryRows}
        {railConfig}
        {placementMode}
        {selectedControllerId}
        {categoryMapVisibility}
        deferObjectRows={!richOperationalUiReady}
        {presentationFor}
        {detailPresentationFor}
        {hasNewInfo}
        {markSeen}
        {selectObject}
        deleteObject={controllerControls ? deleteObject : undefined}
        {openProcessDisplay}
        {openProcedureSystem}
        {openProcedureSystemAt}
        {openDroneControl}
        {openDroneProfileEditor}
        {procedureSummariesForObject}
        beginPlacement={placement.begin}
        cancelPlacement={placement.cancel}
        {openStatusModal}
        {openSettings}
        {toggleCategoryMapVisibility}
        mapLayerGroups={activeMapLayerGroups}
        mapLegends={activeMapLegends}
        {mapLayerGroupVisibility}
        onMapLayerGroupToggle={toggleMapLayerGroup}
        weatherLayerVisible={mapConfig?.layers.includes('weather') ? weatherLayerVisible : undefined}
        onWeatherLayerToggle={visible => { weatherLayerVisible = visible }}
        surfacePanels={surfacePanelLaunchers}
        {toggleSurfacePanel}
        layoutControlsOpen={activePhysicalLayoutBindings.length > 0 ? layoutControlsVisible : undefined}
        toggleLayoutControls={() => { layoutControlsVisible = !layoutControlsVisible }}
      />
      <button
        class="rail-resize-handle"
        class:collapsed={railLayout.collapsed}
        type="button"
        aria-label={railLayout.collapsed ? 'Show control rail' : 'Resize control rail'}
        title={railLayout.collapsed ? 'Show control rail' : 'Drag to resize control rail'}
        onpointerdown={railLayout.startResize}
      ></button>
    {/if}

    <main class="surface-main" class:map-region={mapVisible}>
      {#if effectiveMapConfig && OperationalMap}
        <OperationalMap
          {objects}
          {selectedControllerId}
          controllerHighlighted={selectedControllerObject !== null}
          isController={object => mapClickContext.targeting?.isController(object, targetContext) === true}
          {placementMode}
          {placementCursor}
          {placementPoints}
          {theme}
          mapConfig={effectiveMapConfig}
          {clock}
          {routeRevision}
          {debugMapInput}
          hoverCardTakesEscape={externalScreen === null}
          highlightedObjectIds={mapHighlightedObjectIds}
          mutedObjectIds={mapMutedObjectIds}
          prompt={mapPrompt}
          onPromptDismissed={dismissMapPrompt}
          targeting={mapTargeting}
          {hiddenObjectCategoryIds}
          {hasNewInfo}
          presentationFor={mapPresentationFor}
          presentationKey={mapPresentationKey}
          {mapFeaturesFor}
          onObjectSelected={selectObject}
          onPlacementPoint={placement.placePoint}
          onObjectSeen={markSeen}
          onMapReady={handleMapReady}
          onMapView={view => panelMapView = view}
          onFocusResult={(revision, status) => presentationMapWaiters.get(revision)?.({ status, ...(status === 'superseded' ? { reason: 'Your camera interaction took priority' } : {}) })}
          onCameraGesture={() => { focusedMapObjectId = null; guidanceSession?.manualCamera() }}
          onMapError={handleMapError}
          onMapDiagnostic={handleMapDiagnostic}
          {simulationRunId}
          packDataRevisionKey={mapFeatureRevisionKey}
          paused={screenPaused}
          {perspectiveEpoch}
          onPackFeatureSelected={selection => { if (surfacePanels.some(panel => panel.id === selection.panelId)) { packPanelSelections = { ...packPanelSelections, [selection.panelId]: selection.itemId }; setSurfacePanelOpen(selection.panelId, true) } }}
          mapLayerGroups={activeMapLayerGroups}
          {mapLayerGroupVisibility}
          referenceStyles={activeReferenceStyles}
          liveMapLayers={activeLiveMapLayers}
          physicalLayoutBindings={activePhysicalLayoutBindings}
          bind:physicalLayoutControlsOpen={layoutControlsVisible}
          physicalLayoutMode={layoutMode}
          onPhysicalLayoutMode={mode => { layoutMode = mode }}
          layoutClearTop={Math.max(alarmStripVisible ? alarmStripBottom : 0, visibleGuidanceBottom)}
          onPhysicalDisplay={listing => requestDisplayWindow({ kind: 'listing', listing }, true)}
          physicalLayoutSuspended={physicalOperationalCapture}
          {queryLiveMapLayer}
          packSelections={packPanelSelections}
          packFeatureLayers={activePackFeatureLayers}
          packFeatureSourcePackIds={activePackFeatureSourcePackIds}
          focusRequest={mapFocusRequest}
          cancelFocusRevision={cancelledMapFocusRevision}
          cameraInteraction={mapCameraInteraction}
          cameraPadding={mapCameraPadding}
          {cameraButtons}
          onCameraAction={actOnCamera}
          alarmSound={alarmSoundOnMap ? { view: alarmSoundView, press: pressAlarmSound } : undefined}
          targetPicking={targetPickingWanted(mapClickContext)}
          onGroundSelected={groundClicksWanted(mapClickContext) ? selectGround : undefined}
          targetPreviewFor={targetPreviewsWanted(mapClickContext) ? previewTarget : undefined}
          takesDiskClicks={object => opensDisplay(object) || closedMapTargetPanels.some(panel => panel.packId === object.packId)}
        />
      {:else if mapVisible}
        <div class="map-loading">Starting map...</div>
      {:else}
        <div class="surface-empty"></div>
      {/if}
      {#if activePack && alarmStripVisible && !foregroundProcedure}
        <AlertStrip onClose={() => { alarmStripVisible = false; document.getElementById('run-alarms-trigger')?.focus({ preventScroll: true }) }} {objects} categoryOf={object => presentationFor(object).categoryId} openDisplay={openStripDisplay} {theme} raised={displayWindowOpen} onBounds={setAlarmStripBounds} belowRoles={Boolean(runRoles && heldRoleIds)} railWidth={railVisible ? railLayout.width : 0} clear={{ left: mapCameraPadding.left, right: mapCameraPadding.right, top: visibleGuidanceBottom }} />
      {/if}
      {#if !surfaceMode}
      <RunViewControls bind:this={viewControls} alarms={viewAlarmCount} alarmsVisible={alarmStripVisible} showAlarms={visible => alarmStripVisible = visible}
        guidance={{ available: Boolean(scenarioState?.guidance), visible: mapGuidanceVisible, unread: guidanceUnread, instruction: scenarioState?.guidance ?? null }} setGuidance={mode => { timedCardRequested = mode === 'running'; setGuidanceMode(mode) }}
        clear={mapCameraPadding} ready={mapReady} raised={displayWindowOpen} onReadUpdate={markGuidancePresented}
        hasGuide={Boolean(guidanceScreen.guide)} {guideBadge} {foregroundProcedure}>
        {#snippet guideContent()}
          <GuidePanel screen={guidanceScreen} session={guidanceSession} {planningDemoHref} explore={() => { guidanceSession?.explore(); viewControls?.dismiss() }} />
        {/snippet}
      </RunViewControls>
      {/if}
      {#if timelineOutcome && dismissedTimelineOutcome !== timelineOutcome && !foregroundProcedure && !displayWindowOpen}
        <div class="timeline-outcome">
          <span role="status">Scenario cue actions are incomplete or uncertain. {timelineOutcome}</span>
          <button type="button" aria-label="Dismiss scenario cue notice" onclick={() => { dismissedTimelineOutcome = timelineOutcome }}>×</button>
        </div>
      {/if}
      <WorldStatusLine {clock} paused={screenPaused} execution={executionState} feedback={commandFeedback.line} placementHint={placement.placementText()} connectionProblem={liveUpdatesProblem} mapFocusLabel={focusedMapObjectLabel} planningDemoHref={routeFocus === null || displayWindowOpen ? null : planningDemoHref} />
      {#if runRoles && heldRoleIds}
        <RoleBar declaration={runRoles} held={heldRoleIds} switchingTo={pendingRoleIds} request={requestRoleChange} openDialog={() => { roleDialogOpen = true }} />
      {/if}
      {#if keymapPanel}
        <!-- RoleBar listens in the capture phase, so a key it consumes (P, then a digit) arrives here defaultPrevented and never reaches the panel. -->
        <PanelKeyRouter placementActive={() => placementMode !== null} deliver={deliverPanelKey} onActiveChange={(active: boolean) => { panelKeysActive = active }} />
      {/if}
      {#if richOperationalUiReady && simulationRunId}
        <!-- A panel's own Run stores belong to one perspective: a role switch remounts it. -->
        {#key perspectiveEpoch}
        {#each surfacePanels as panel (panel.id)}
          {@const Panel = surfacePanelComponents[panel.id]}
          {#if surfacePanelIsOpen(panel, surfacePanelOpen) && Panel}
            <div id={`world-panel-${panel.id}`} class="presentation-panel-host"><Panel {simulationRunId} {objects} {seenRoleIds} mapView={panelMapView} dataRevision={packDataRevisions[panel.id.split('.')[0]! ] ?? 0} selectedItemId={packPanelSelections[panel.id] ?? null} onSelectItem={(itemId: string | null) => { packPanelSelections = { ...packPanelSelections, [panel.id]: itemId } }} onClose={() => setSurfacePanelOpen(panel.id, false)} onFocusMap={focusMapTarget} currentTime={currentPackTime} selectedObjectId={selectedControllerId} onSelectObject={selectObjectById} connectInteraction={(interaction: SurfacePanelInteraction) => connectPanelInteraction(panel, interaction)} keysActive={panelKeysActive} roleSet={panelRoleSet} onMapCover={(cover: MapCover) => { panelMapCovers = { ...panelMapCovers, [panel.id]: assertMapCover(panel.id, cover) } }} onMapPrompt={(prompt: MapPrompt | null) => { panelMapPrompts = { ...panelMapPrompts, [panel.id]: prompt === null ? null : assertMapPrompt(panel.id, prompt) } }} onMapTargeting={(targeting: MapTargeting | null) => { panelMapTargetings = { ...panelMapTargetings, [panel.id]: targeting === null ? null : assertMapTargeting(panel.id, targeting) } }} /></div>
          {/if}
        {/each}
        {/key}
      {/if}
    </main>

    {#if mapGuidanceVisible && scenarioState?.guidance}
    {#key scenarioState.guidance.id}
    <ScenarioGuidance
      bind:bottom={guidanceBottom}
      guidance={scenarioState.guidance}
      presented={markGuidancePresented}
      close={dismissGuidance}
    />
    {/key}
    {/if}
  </div>
{/if}

{#if surfaceRefusal !== null}
  <div class="surface-refusal" role="alert"><p>{surfaceRefusal}</p></div>
{/if}

{#if DroneControlModal && simulationRunId}
  {#each droneControlWindowModels as windowEntry (windowEntry.id)}
    <DroneControlModal
      {simulationRunId}
      object={windowEntry.object}
      {objects}
      steeringConnected={realtimeAttached}
      {sendRealtimeInput}
      subscribeMotionFrames={subscribeDroneMotionFrames}
      windowOffsetIndex={windowEntry.index}
      close={() => closeDroneControl(windowEntry.id)}
    />
  {/each}
{/if}

{#if DroneProfileEditorModal && simulationRunId}
  {#each droneProfileEditorWindowModels as windowEntry (windowEntry.id)}
    <DroneProfileEditorModal
      {simulationRunId}
      object={windowEntry.object}
      windowOffsetIndex={windowEntry.index}
      close={() => closeDroneProfileEditor(windowEntry.id)}
    />
  {/each}
{/if}

{#if DisplayWindow && displayWindowRunId && displayWindowOpen && displayWindowRequest}
  <DisplayWindow
    simulationRunId={displayWindowRunId}
    runJoin={displayRunJoin}
    assetObjects={observedAssetObjects}
    collections={dashboardCollections}
    statusOf={statusPresentationFor}
    listings={conversationDisplays}
    request={displayWindowRequest}
    onPresentation={(sequence, applied, reason) => presentationDisplayWaiters.get(sequence)?.({ status: applied ? 'applied' : 'unavailable', ...(reason ? { reason } : {}) })}
    runsProcedures={object => procedureScopeForObject(object) !== null}
    procedureSummariesFor={procedureSummariesForObject}
    {openProcedureWindowAt}
    controller={controllerControls}
    openAssistant={runAssistantOffered && simulationRunId !== null && externalScreen === null ? openRunAssistant : null}
    focusMap={focusMapTarget}
    close={closeDisplayWindow}
    planningDemoHref={routeFocus === null ? null : planningDemoHref}
    asSurface={surfaceRoute.kind === 'surface' && (surfaceRoute.surface.kind === 'display' || surfaceRoute.surface.kind === 'dashboard')}
    placeOnScreen={surfaceMode ? null : placeOnScreen}
    chromeless={screenChromeless}
    paused={screenPaused}
    onEscape={() => screenGreeting?.leave()}
    onShowing={showingOnScreen}
    onFills={fills => { displayWindowFills = fills }}
  />
{/if}

{#if !alarmSoundOnMap}
  <AlarmSoundButton view={alarmSoundView} onPress={pressAlarmSound} />
  <!-- Where windows fill the pane the status line is under them: the update notice stands beside this toggle. -->
  <UpdateNotice placement="corner" />
{/if}

<ProcedureInputRequests
  clearBelow={alarmSoundView.kind !== 'quiet'}
  requests={procedureInputRequests}
  open={openProcedureInputRequest}
  openChat={runAssistantOffered && simulationRunId !== null && externalScreen === null ? openRunAssistant : undefined}
/>

{#if ProcedureSystemModal && simulationRunId && procedureSession}
  {#each procedureSystemWindowModels as windowEntry (windowEntry.id)}
    <ProcedureSystemModal
      {simulationRunId}
      plantId={windowEntry.plantId}
      provider={windowEntry.provider}
      unitName={windowEntry.object.label}
      unitStatus={statusPresentationFor(windowEntry.object)}
      unitContexts={procedureUnitContexts}
      session={procedureSession}
      {clock}
      {realtimeAttached}
      checkPerspective={perspectiveEpoch}
      checkEvidenceRevision={`${procedureEvidenceRevision}:${packDataRevisions[windowEntry.object.packId] ?? 0}`}
      checkEvidenceObject={windowEntry.object}
      initialProcedureId={windowEntry.initialProcedureId}
      windowOffsetIndex={windowEntry.index}
      focusRequest={windowEntry.focusRequest ?? 0}
      aiStart={windowEntry.aiStart}
      inputFocus={windowEntry.inputFocus}
      selectUnit={(objectId: ObjectId) => retargetProcedureSystem(windowEntry.id, objectId)}
      openDisplay={(listing) => requestDisplayWindow({ kind: 'listing', listing }, true)}
      asSurface={windowEntry.id === surfaceProcedureWindowId}
      placeOnScreen={surfaceMode ? undefined : () => placeOnScreen(procedureWindowSurface({ objectId: windowEntry.object.id, label: windowEntry.object.label }))}
      paused={screenPaused}
      close={() => closeProcedureSystem(windowEntry.id)}
    />
  {/each}
{/if}

{#if rolePicker}
  <RoleDialog
    mode="join"
    runTitle={rolePicker.runTitle}
    declaration={rolePicker.declaration}
    held={[]}
    hidden={hiddenRoleIds}
    initialHolders={rolePicker.holders}
    loadHolders={loadRoleHolders}
    describeCommands={undefined}
    apply={joinWithRoles}
    cancel={undefined}
  />
{/if}

{#if roleDialogOpen && runRoles && heldRoleIds}
  <RoleDialog
    mode="switch"
    runTitle={scenarioDefinition?.title ?? ''}
    declaration={runRoles}
    held={heldRoleIds}
    hidden={hiddenRoleIds}
    initialHolders={null}
    loadHolders={loadRoleHolders}
    describeCommands={describeRoleCommands}
    apply={applyRoleDialog}
    cancel={() => { roleDialogOpen = false }}
  />
{/if}

{#if startupModalVisible}
  <StartupModal
    steps={startupSteps}
    tone={systemStatusTone}
    retry={joinSimulationRun}
    close={closeStartupModal}
    closeWhenReadyOnly={!startupStatusModalOpen}
  />
{/if}

{#if createDraft && CreateObjectModal}
  <CreateObjectModal {createDraft} {createObject} cancelCreate={placement.cancel} />
{/if}

{#if settingsModalOpen && SettingsModal}
  <SettingsModal
    {theme}
    close={closeSettings}
    {goToStartPage}
    {toggleTheme}
    resetScenario={controllerControls ? resetScenario : null}
  />
{/if}

<style>
  .timeline-outcome { position: absolute; inset: 8px 12px auto auto; z-index: 21; display: flex; align-items: start; gap: 8px; max-width: min(440px, 80%); padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--panel); font-size: 12px; pointer-events: none; }
  .timeline-outcome button { pointer-events: auto; }
  /* Pack panels measure their immediate surface. Keep its real geometry while lending pointer input only to the panel. */
  .presentation-panel-host { position: absolute; inset: 0; pointer-events: none; }
  :global(:where(.presentation-panel-host) > :where(*)) { pointer-events: auto; }
  :global(.world-presentation-target) { outline: 3px solid var(--accent) !important; outline-offset: 3px; }
  /* A surface this Run cannot show, said over the whole pane: above the map and its chrome, below the dialogs and windows. */
  .surface-refusal { position: fixed; inset: 0; z-index: 39; display: grid; place-items: center; padding: 24px; background: var(--panel); color: var(--text); }
  .surface-refusal p { max-width: 56ch; margin: 0; font-size: 18px; line-height: 1.45; text-align: center; overflow-wrap: anywhere; }

</style>
