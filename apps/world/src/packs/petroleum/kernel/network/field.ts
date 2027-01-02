// The field (NUM; owner decision 1, owner Q3): platform subnetworks plus connection edges compiled into one system
// under one integrator, with one field time. In S1 no port is crossed (Silvia's own-entry port is fed by the boundary
// stream), so the edge list is empty; S2 adds the interfield line as edges and inventories, not a new mechanism.
import type { AlarmTransition } from '../logic/alarms.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import { inVolume, notShown, sameEdge, ValidityEvent, withWarnings, type ValidityReasonId, type ValidityWarning } from '../properties/validity.ts'
import type { AdvanceReport, Integrator, IntegratorState, KernelSystem } from './integrator.ts'
import type { PlatformSubsystem, ProcessValues, SubsystemCheckpoint, SubsystemTruth } from './subsystem.ts'
import type { F0Boundary, InventoryFlow } from '../inventory/f2-types.ts'
import { collectPresenceMismatches, createDroppedCount, createPresenceLog, createStateLog, type FlashState, type LoggedState, type LoggedStateEntry, type PresenceMismatch } from '../properties/uv.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import { op01Ce } from '../../blocks/op01-ce.ts'
import { op01CeCross } from '../../blocks/op01-ce-cross.ts'
import { op01CeS2 } from '../../blocks/op01-ce-s2.ts'
import { op01CeS5 } from '../../blocks/op01-ce-s5.ts'
import { op01CgPower } from '../../blocks/op01-cg-power.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01LoopsWells } from '../../blocks/op01-loops-wells.ts'
import { op01FireAndGas } from '../../blocks/op01-fire-and-gas.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SEsdSegments } from '../../blocks/op01-s-esd-segments.ts'
import { op01SEsdSegmentsS5 } from '../../blocks/op01-s-esd-segments-s5.ts'
import type { LoadJump } from './silvia/part.ts'
import type { F2AdvanceReport, F2Integrator, JacobianPattern, SavedIteration } from './integrator-f2.ts'
import { loadTraces, saveTraces } from '../properties/traces.ts'
import { initF2, type DampedNewtonSettings, type F2Start, type SteadySystem } from './init-f2.ts'
import type { F2Connection } from './subsystem-f2-line.ts'
import { standingOf } from './calm-f2.ts'
import { fieldStream, type F2Platform, type F2Steady, type HandValve, type PatternBlock, type ProducerStep, type SegmentBalance } from './subsystem-f2.ts'

export interface PortConnection {
  readonly from: { readonly plantId: string; readonly portId: string }
  readonly to: { readonly plantId: string; readonly portId: string }
}
/** The property table and K model a field evaluates with (SE-27); a checkpoint restores only under the same. */
export interface FieldProperties { readonly tableId: string; readonly tableSha256: string; readonly kset: 'table-per-state' }
export interface FieldCheckpoint {
  readonly kind: 'petroleum.field-checkpoint'
  readonly version: 2
  readonly fidelity: 'F0' | 'F1'
  readonly time_s: number
  readonly properties: FieldProperties
  readonly integrator: IntegratorState
  readonly subsystems: Readonly<Record<string, SubsystemCheckpoint>>
}
/** An alarm transition of a platform at a scan instant, or a validity event that stopped the field at `t_s`, the
 * instant whose evaluation raised it (IC-13); `plantId` names the platform whose evaluation raised it. */
export type FieldEvent =
  | { readonly kind: 'alarm'; readonly plantId: string; readonly transition: AlarmTransition }
  | { readonly kind: 'validity'; readonly t_s: number; readonly reasonId: ValidityReasonId; readonly message: string; readonly volumeId?: string; readonly plantId?: string }
export interface Field {
  readonly subsystems: ReadonlyArray<PlatformSubsystem>
  readonly fidelity: 'F0' | 'F1'
  readonly scanPeriod_s: number
  readonly properties: FieldProperties
  readonly time_s: () => number
  /** On a validity event the field stays at its last completed scan (state and time), publishes the event and
   * throws it; every later advance throws it again until a new field is built from a checkpoint. */
  readonly advance: (to_s: number) => AdvanceReport
  readonly get: (plantId: string) => PlatformSubsystem
  readonly truth: (plantId: string) => SubsystemTruth & { readonly time_s: number }
  readonly checkpoint: () => FieldCheckpoint
  /** Every event goes to every subscriber at its scan; nothing is drained. Returns the unsubscribe. */
  readonly subscribe: (handler: (event: FieldEvent) => void) => () => void
}
/** The subnetworks' differential states laid end to end, in subnetwork order. */
const slices = (parts: ReadonlyArray<PlatformSubsystem>, y: Float64Array) => {
  let at = 0
  return parts.map(part => y.subarray(at, (at += part.size)))
}
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createField = (
  subnetworks: ReadonlyArray<PlatformSubsystem>,
  edges: ReadonlyArray<PortConnection>,
  options: { readonly integrator: Integrator; readonly properties: FieldProperties; readonly start?: FieldCheckpoint | undefined },
): Field => {
  const { integrator, properties, start } = options
  const hasPort = (end: PortConnection['from']) => subnetworks.some(item => item.plantId === end.plantId && item.ports.some(port => port.portId === end.portId))
  for (const edge of edges) if (!hasPort(edge.from) || !hasPort(edge.to)) throw new Error(`edge ${edge.from.plantId}/${edge.from.portId} → ${edge.to.plantId}/${edge.to.portId} names a port no subnetwork has`)
  if (edges.length > 0) throw new Error('unsupported in S1: no connection item crosses a template port')
  if (start !== undefined) {
    if (start.fidelity !== integrator.fidelity) throw new Error(`unsupported: a ${start.fidelity} checkpoint cannot start a ${integrator.fidelity} field`)
    const saved = (start as { properties?: FieldProperties }).properties // a v1 checkpoint has none
    const names = (of?: FieldProperties) => `property table ${of?.tableId} (${of?.tableSha256}, K ${of?.kset})`
    if (names(saved) !== names(properties)) throw new Error(`unsupported: the checkpoint was written under ${names(saved)}, not this field's ${names(properties)}`)
    integrator.restore(start.integrator)
    const plants = Object.keys(start.subsystems).sort().join(', ')
    if (plants !== subnetworks.map(part => part.plantId).sort().join(', ')) throw new Error(`unsupported: the checkpoint holds platforms ${plants || 'none'}, not this field's`)
  }
  let time_s = start?.time_s ?? 0
  // The last completed scan (time and differential state), the instant being evaluated, and the event that stopped the field.
  let completed: { t_s: number; y: Float64Array } = { t_s: time_s, y: new Float64Array(0) }
  let at: { t_s: number; plantId?: string } = { t_s: time_s }
  let stopped: ValidityEvent | undefined
  const handlers = new Set<(event: FieldEvent) => void>()
  const publish = (event: FieldEvent) => { for (const handler of handlers) handler(event) }
  const size = subnetworks.reduce((sum, part) => sum + part.size, 0)
  const system: KernelSystem = {
    size,
    state: () => {
      const y = new Float64Array(size)
      slices(subnetworks, y).forEach((slice, j) => slice.set(subnetworks[j]!.state()))
      return y
    },
    setState: y => slices(subnetworks, y).forEach((slice, j) => subnetworks[j]!.setState(slice)),
    derivative: (t_s, y, dy) => {
      const dys = slices(subnetworks, dy)
      slices(subnetworks, y).forEach((slice, j) => subnetworks[j]!.derivative(t_s, slice, dys[j]!))
    },
    evaluate: (t_s, y) => slices(subnetworks, y).forEach((slice, j) => {
      at = { t_s, plantId: subnetworks[j]!.plantId }
      subnetworks[j]!.evaluate(t_s, slice)
    }),
    scan: t_s => {
      for (const part of subnetworks) part.scan(t_s, transition => publish({ kind: 'alarm', plantId: part.plantId, transition }))
      completed = { t_s, y: system.state() }
    },
  }
  const get = (plantId: string) => {
    const found = subnetworks.find(item => item.plantId === plantId)
    if (found === undefined) throw new Error(`no platform ${plantId} in this field`)
    return found
  }
  return {
    subsystems: subnetworks, fidelity: integrator.fidelity, scanPeriod_s: integrator.scanPeriod_s, get, properties,
    time_s: () => time_s,
    advance: to_s => {
      if (stopped !== undefined) throw stopped
      completed = { t_s: time_s, y: system.state() }
      try {
        const report = integrator.advance(system, time_s, to_s)
        time_s = Math.max(time_s, to_s)
        return report
      } catch (error) {
        if (!(error instanceof ValidityEvent)) throw error
        system.setState(completed.y)
        time_s = completed.t_s
        stopped = error
        const { reasonId, message, volumeId } = error
        publish({ kind: 'validity', t_s: at.t_s, reasonId, message, ...(at.plantId === undefined ? {} : { plantId: at.plantId }), ...(volumeId === undefined ? {} : { volumeId }) })
        throw error
      }
    },
    truth: plantId => ({ time_s, ...get(plantId).truth() }),
    checkpoint: () => ({
      kind: 'petroleum.field-checkpoint', version: 2, fidelity: integrator.fidelity, time_s, properties,
      integrator: integrator.checkpoint(),
      subsystems: Object.fromEntries(subnetworks.map(part => [part.plantId, part.checkpoint()])),
    }),
    subscribe: handler => {
      handlers.add(handler)
      return () => { handlers.delete(handler) }
    },
  }
}

// ---- S2 (F2) types: the line as the connection subsystem (SE, xbuild 2026-12-12-s2; body in case-RC-47) ----------
// The field's system is the platforms' slices, then the connections' slices. Per right-hand side: every platform
// `evaluate`s at its slice (UV solves); each connection reads its two port volumes (`portVolume`), writes its own dy
// and returns the end-link flows; each platform then takes its derivative with those flows. Nothing crosses a platform
// edge as a pressure or a rate: a flow at either edge comes from the pressures on both sides of the link.

/** A platform's state behind a connected port at the current evaluation: never a set point. */
/** `portValve` (interfaces-rc53): the platform's on/off valve at the port (13XV0010 at Carl-Gustaf's outlet, 20XV5003 at
 * Silvia's inlet), owned by the platform; the connection's end link reads it (closed: zero flow at any Δp, no law
 * evaluated). `lineValve`: one of the platform's that sits inside the connection (20XV5004). */
export interface PortVolumeState { readonly plantId: string; readonly portId: string; readonly volumeId: string; readonly state: FlashState; readonly portValve?: PortValve | undefined; readonly lineValve?: PortValve | undefined }
/** An on/off valve as a connection reads it: travel and C f(h) at the last scan. */
export interface PortValve { readonly valveTag: string; readonly open: boolean; readonly travel_fraction?: number | undefined; readonly coefficient_m2?: number | undefined }

/** An F2 platform subsystem: a `PlatformSubsystem` whose ports expose live volumes and take link flows. */
export interface ConnectedPlatform extends PlatformSubsystem {
  readonly portVolume: (portId: string) => PortVolumeState
  /** dy of the slice with the link flows into its port volumes (signed, into the platform). */
  readonly portDerivative: (t_s: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => void
  /** Silvia at F2: the F0 boundary at 20VA002 (D2-08); absent on Carl-Gustaf. */
  readonly f0Boundary?: F0Boundary | undefined
}

/** A connection item with physics in S2, compiled as its own subsystem (the multiphase line). */
export interface ConnectionSubsystem {
  readonly itemId: string
  readonly connectionKind: 'multiphase-pipeline'
  readonly from: PortConnection['from']
  readonly to: PortConnection['to']
  readonly size: number
  readonly state: () => Float64Array
  readonly setState: (y: Float64Array) => void
  /** Its own dy, and the end-link flows into the `from` and `to` port volumes (signed, into each platform). */
  readonly derivative: (t_s: number, y: Float64Array, ends: { readonly from: PortVolumeState; readonly to: PortVolumeState }, dy: Float64Array) => { readonly from: InventoryFlow; readonly to: InventoryFlow }
  readonly evaluate: (t_s: number, y: Float64Array) => void
  /** Cell pressures, temperatures, gas fractions and face flows at the last evaluation; E-12 counts are the integrator's. */
  readonly truth: () => { readonly cells: ReadonlyArray<{ readonly cellId: string; readonly pressure_Pa: number; readonly temperature_K: number; readonly gasVolumeFraction: number }>; readonly faces: ReadonlyArray<{ readonly faceId: string; readonly massFlow_kg_per_s: number }> }
  /** interfaces-rc53: `pressure.<itemId>` at the line's first cell from its `from` end (13PT0011's binding, Q-PLAN14-2 (a)). */
  readonly read?: ((variableId: string) => number) | undefined
}

/** An F2 field's events: `FieldEvent`, plus a stop on a not-built refusal met mid-run (SE-01: published with its unit,
 * rethrown on every later advance, like a validity event). */
export type F2FieldEvent = FieldEvent | ({ readonly kind: 'warning' } & FieldWarning) | { readonly kind: 'unsupported'; readonly t_s: number; readonly unit: string; readonly message: string }

/** An edge the run went on over (validity.ts, `warnedReasons`): when it was first met at an accepted state, and last. */
export interface FieldWarning extends Omit<ValidityWarning, 'detail'> { readonly t_s: number; readonly last_s: number; readonly message: string; readonly notShown: string; /** False once the edge hasn't been met for a minute. */ readonly standing: boolean }

/** The F2 field: `Field` with the F2 integrator, its start, and the connections' truth. Checkpoint parked (RC-40).
 * NUM additions (case-RC-47): the steady system, each part's F2 hooks, and the segment balance at (y, openings). */
export interface ConnectedField extends Omit<Field, 'fidelity' | 'advance' | 'subscribe'> {
  readonly fidelity: 'F2'
  /** SE-01: a validity event or an `unsupported` mid-run stops the field at its last completed scan (state and time),
   * publishes once at the instant whose evaluation raised it, and is rethrown on every later advance. */
  readonly advance: (to_s: number) => F2AdvanceReport
  readonly subscribe: (handler: (event: F2FieldEvent) => void) => () => void
  /** D2-30 (NUM-02): the presence mismatches of the accepted states since the field was built (the converged start,
   * each accepted step of `advance`, each converged steady solve on `system`), one entry per distinct state. The start
   * integration's steps are not logged (D2-31: a numerical device). */
  readonly presenceMismatches: () => ReadonlyArray<PresenceMismatch>
  /** D2-39: the states the gate re-flashes, from the same accepted evaluations as `presenceMismatches` (createStateLog). */
  readonly loggedStates: () => ReadonlyArray<LoggedStateEntry>
  /** Run validity (CDR): each phase, with its volume, that the split gave at an accepted state and the balance lacked.
   * Its length is the count; above 0 no gate key may be read from the run. */
  readonly droppedPhases: () => ReadonlyArray<string>
  /** E-14 `layer-absent`, logged: a vessel's liquid layer absent at the start or gone at an accepted step. A layer whose
   * outlet still drew is E-6 instead, raised before the step is accepted. */
  readonly absentLayers: () => ReadonlyArray<AbsentLayer>
  /** The warnings of a run that goes on over edges, one entry for each edge and stretch; empty in a run that stops there.
   * An edge is a reason, a volume, the valve if it is in a throat, and the phase, compartment or cell. The same edge met
   * again within a minute is the same stretch; any other edge is its own entry at once. */
  readonly warnings: () => ReadonlyArray<FieldWarning>
  /** Where the last restore's parts, of another version than the saved, found another pressure or level from the same mass. */
  readonly loadJumps: () => ReadonlyArray<LoadJump>
  /** Q-LOGSCOPE interim (a): every state of the last accepted evaluation kept in `loggedStates`, marked `sampledAt_s`. */
  readonly sampleLoggedStates: (t_s: number) => void
  /** A read of the running field (a query): `read` runs, then every part's held state, warm-start guesses included,
   * and the field's own are put back bit for bit, so no read changes a later step (CDR: steps independent of pace and
   * of reads; RC-45). Nothing is logged meanwhile. */
  readonly preserve: <T>(read: () => T) => T
  readonly start: F2Start
  readonly connection: (itemId: string) => ReturnType<ConnectionSubsystem['truth']>
  readonly system: SteadySystem
  readonly parts: ReadonlyArray<{ readonly id: string; readonly steady: F2Steady }>
  /** The segment flows and heats at (y, openings), F0 solved inside f (the steady residual's evaluation). */
  readonly balance: (y: Float64Array, openings: Float64Array) => SegmentBalance
  /** RC-52 (D2-42, REL plan-rc52): a step at the current scan instant (t = 0⁺ after the start): the part that takes it
   * changes its local state and flags, the field is evaluated there, and `integrator`, a fresh one (BDF1 first, a new
   * Jacobian), runs from here on. That is the restart rule's restart and refresh, with no event code. */
  readonly restart: (step: ProducerStep, integrator: F2Integrator) => void
  /** Observers of the run (RC-52's window and alarms): each accepted step's (t, y) after its hooks, and each scan's
   * instant after the logic (truth at the scan). Not called in init's start integration or a steady solve. An observer
   * only reads (views, `phaseState`, its own state); anything that evaluates the field goes inside `preserve` (SR-11). */
  readonly watch: (observer: RunObserver) => () => void
  /** interfaces-rc53: arm the safety nodes at the current scan instant (t = 0⁺, before the first advance; refused after
   * it): each part takes the nodes, failures and commands on its template, with truth from itself and the connections. */
  readonly arm: (arming: SafetyArming) => void
  /** The Run's save and restore (RC-45): the state at the last completed scan with what the field was built and armed as.
   * `restore` puts a freshly built field at it, arming it first where the saved one was armed; the run then goes on as if
   * it had never stopped. It refuses a field built otherwise. The logs of states (`presence`, `loggedStates`) start anew. */
  readonly restorePoint: () => F2RestorePoint
  readonly restore: (point: F2RestorePoint) => void
  /** Its state alone, as the reference cases save it; the field it is loaded into is already armed alike. The parts'
   * references are live: the caller serialises at once. */
  readonly saveState: () => SavedField
  readonly loadState: (saved: SavedField) => void
}
export interface SavedField { readonly kind: 'petroleum.f2-test-state'; readonly pointId: string; readonly tableSha256: string; readonly time_s: number; readonly y: Float64Array; readonly parts: Readonly<Record<string, unknown>>; readonly traces: ReadonlyArray<Uint8Array | undefined>; readonly iteration: SavedIteration | undefined }
/** `inputs`: the block versions the logic was built from; a state saved under others isn't continued. */
export interface F2RestorePoint { readonly kind: 'petroleum.f2-restore-point'; readonly version: 1; readonly inputs: string; readonly alarmIds: ReadonlyArray<string>; readonly arming: SafetyArming | undefined; readonly state: SavedField }
const logicInputs = (): string => [op01Ce, op01CeS2, op01CeS5, op01CeCross, op01CgPower, op01FireAndGas, op01SEsdSegments, op01SEsdSegmentsS5, op01SCompression, op01LoopsHubInlet, op01LoopsSeparation, op01LoopsWells, op01DesignBasisS2].map(block => block.meta.blockSha256.slice(0, 16)).join(' ') // xbuild:literal a short form of each hash
export interface AbsentLayer { readonly event: 'layer-absent'; readonly t_s: number; readonly volumeId: string; readonly phase: 'oil' | 'aqueous'; readonly reason: 'initialisation' | 'zero volume at the closed stop' }
export interface RunObserver { readonly accepted?: ((t_s: number, y: Float64Array) => void) | undefined; readonly scan?: ((t_s: number) => void) | undefined; /** TRIAL (`trialLongStep`): the step last accepted ends here already. */ readonly cut?: ((t_s: number, y: Float64Array) => void) | undefined }

const refuse = (what: string): never => unsupported('no case (templates/parameters-and-ports.md#what-crossing-a-port-means)', what)
/** Column-compressed pattern of rectangles. */
const patternOf = (size: number, blocks: ReadonlyArray<PatternBlock>): JacobianPattern => {
  const rows = Array.from({ length: size }, () => new Set<number>())
  for (const [r0, r1, c0, c1] of blocks) for (let c = c0; c < c1; c++) for (let r = r0; r < r1; r++) rows[c]!.add(r)
  const columnStart = new Int32Array(size + 1), flat: number[] = []
  rows.forEach((set, c) => { flat.push(...[...set].sort((a, b) => a - b)); columnStart[c + 1] = flat.length })
  return { size, columnStart, rows: Int32Array.from(flat) }
}

/** Platforms and connections under one F2 integrator, started at `pointId` by init-f2. Refused (construction,
 * `unsupported`): a connection whose end names no port of its platform, a port with two connections, a fed port (a
 * boundary feed) a connection uses, and any bare `PortConnection` (a pressure-or-rate exchange at a platform edge).
 * NUM additions: `start` (the damped-Newton settings) and `edges`; each part carries its F2 hooks (`steady`). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/computational-design-review.md#field-coupling-and-integrator
export const createConnectedField = (
  platforms: ReadonlyArray<F2Platform>,
  connections: ReadonlyArray<F2Connection>,
  options: { readonly integrator: F2Integrator; readonly properties: FieldProperties; readonly pointId: string; readonly start: DampedNewtonSettings; readonly edges?: ReadonlyArray<PortConnection> | undefined; readonly goOnWithWarnings?: boolean | undefined },
): ConnectedField => {
  const used = new Set<string>()
  const endOf = (end: PortConnection['from'], itemId: string) => {
    const platform = platforms.find(p => p.plantId === end.plantId), port = platform?.ports.find(p => p.portId === end.portId)
    if (platform === undefined || port === undefined) return refuse(`connection ${itemId} names ${end.plantId}/${end.portId}, no port of a platform in this field`)
    const key = `${end.plantId}/${end.portId}`
    if (used.has(key)) return refuse(`a second connection (${itemId}) on port ${key}`)
    if (port.at !== undefined) return refuse(`a pressure-or-rate exchange at a platform edge: port ${key} of ${itemId} is fed (a boundary feed into ${port.at.id})`)
    used.add(key)
    return platform
  }
  const joined = connections.map(c => ({ c, from: endOf(c.from, c.itemId), to: endOf(c.to, c.itemId) }))
  if ((options.edges ?? []).length > 0) refuse(`a pressure-or-rate exchange at a platform edge: ${options.edges!.length} bare port connections in an F2 field (only connection subsystems cross a port)`)
  const parts = [...platforms.map(p => ({ id: p.plantId, size: p.size, steady: p.steady })), ...connections.map(c => ({ id: c.itemId, size: c.size, steady: c.steady }))]
  const offsets: number[] = []
  const size = parts.reduce((at, part) => (offsets.push(at), at + part.size), 0)
  const openingAt: number[] = []
  const openings = parts.flatMap((part, k) => (openingAt.push(parts.slice(0, k).reduce((n, q) => n + q.steady.openings.length, 0)), part.steady.openings))
  const slice = (y: Float64Array, k: number) => y.subarray(offsets[k]!, offsets[k]! + parts[k]!.size)
  const each = <T>(v: Float64Array, k: number, n: (part: typeof parts[number]) => number, at: number[]) => v.subarray(at[k]!, at[k]! + n(parts[k]!))
  let y: Float64Array = new Float64Array(size)
  // The last right-hand side's instant, state and presence mismatches (logged only once the state is accepted, NUM-02).
  const handlers = new Set<(event: F2FieldEvent) => void>()
  let last: { t_s: number; y?: Float64Array; mismatches: ReadonlyArray<PresenceMismatch>; states: ReadonlyArray<LoggedState>; warned?: ReadonlyArray<ValidityWarning> } = { t_s: 0, mismatches: [], states: [] }
  let starting = false, reading = false
  const observers = new Set<RunObserver>()
  const presence = createPresenceLog(), stateLog = createStateLog(), dropped = createDroppedCount()
  const vessels = new Set(parts.flatMap(part => (part.steady.inventories ?? []).flatMap(inv => (inv.kind === 'vessel' || inv.kind === 'weir-vessel' ? [inv.volumeId] : []))))
  const absent: AbsentLayer[] = [], layersOf = new Map<string, ReadonlyArray<string>>()
  const logAbsent = (t_s: number, met: ReadonlyArray<ValidityWarning>) => {
    const drawn = (volumeId: string, phase: 'oil' | 'aqueous') => met.some(w => w.reasonId === 'layer-lost' && w.volumeId === volumeId && (w.subject === phase || (phase === 'oil' && w.subject === 'oilBay')))
    for (const v of parts.flatMap(part => part.steady.phaseState())) {
      if (!vessels.has(v.volumeId)) continue
      const before = layersOf.get(v.volumeId)
      for (const phase of ['oil', 'aqueous'] as const) if (!v.phases.includes(phase) && (before === undefined || (before.includes(phase) && !drawn(v.volumeId, phase)))) absent.push({ event: 'layer-absent', t_s, volumeId: v.volumeId, phase, reason: before === undefined ? 'initialisation' : 'zero volume at the closed stop' })
      layersOf.set(v.volumeId, v.phases)
    }
  }
  // Warnings in place of stops, from the end of the start on: a start at an edge is a wrong input.
  let goesOn = false
  const warnings: Array<{ -readonly [K in keyof FieldWarning]: FieldWarning[K] }> = [], sameStretch_s = 60 // xbuild:literal a warning that comes back within a minute is the same entry
  const met = <T>(run: () => T): ReturnType<typeof withWarnings<T>> => (goesOn ? withWarnings(run) : { value: run(), warnings: [] })
  const over = <T>(run: () => T): T => met(run).value
  // An accepted step's warnings wait for the scan that completes it: a long step may be cut before its end, and a stop
  // puts the field back at its last completed scan.
  let waiting: Array<readonly [number, ReadonlyArray<ValidityWarning>]> = []
  const logWarnings = (t_s: number, met: ReadonlyArray<ValidityWarning>) => {
    for (const { detail, ...edge } of met) {
      const known = warnings.find(w => w.standing && sameEdge(w, edge))
      if (known !== undefined && t_s - known.last_s <= sameStretch_s) { known.last_s = t_s; continue }
      const entry = { t_s, last_s: t_s, ...edge, message: detail, notShown: notShown[edge.reasonId as keyof typeof notShown], standing: true }
      warnings.push(entry)
      for (const handler of handlers) handler({ kind: 'warning', ...entry })
    }
  }
  const endWarnings = (t_s: number) => {
    for (const w of warnings) if (w.standing && t_s - w.last_s > sameStretch_s) { w.standing = false; for (const handler of handlers) handler({ kind: 'warning', ...w }) }
  }
  const derivative = (t_s: number, x: Float64Array, dy: Float64Array) => {
    last = { t_s, mismatches: [], states: [] }
    const { value: { mismatches, states }, warnings: warned } = met(() => collectPresenceMismatches(() => rhs(t_s, x, dy)))
    last = { t_s, y: Float64Array.from(x), mismatches, states, warned }
  }
  const endsOf = (j: number) => { const { c, from, to } = joined[j]!; return { from: from.portVolume(c.from.portId), to: to.portVolume(c.to.portId) } }
  const rhs = (t_s: number, x: Float64Array, dy: Float64Array) => {
    const xs = parts.map((_, k) => slice(x, k)), dys = parts.map((_, k) => slice(dy, k))
    platforms.forEach((p, k) => p.evaluate(t_s, xs[k]!))
    const inflows = platforms.map(() => new Map<string, InventoryFlow>())
    joined.forEach(({ c, from, to }, j) => {
      const k = platforms.length + j
      const flows = inVolume(c.itemId, () => c.derivative(t_s, xs[k]!, endsOf(j), dys[k]!))
      inflows[platforms.indexOf(from)]!.set(c.from.portId, flows.from)
      inflows[platforms.indexOf(to)]!.set(c.to.portId, flows.to)
    })
    platforms.forEach((p, k) => p.portDerivative(t_s, xs[k]!, inflows[k]!, dys[k]!))
  }
  const cross: PatternBlock[] = joined.flatMap(({ c, from, to }, j) => (['from', 'to'] as const).flatMap(side => {
    const platform = side === 'from' ? from : to, kp = platforms.indexOf(platform), kc = platforms.length + j
    return platform.steady.ends[c[side].portId]!.flatMap(([a, b]) => c.steady.ends[side]!.flatMap(([u, v]) => [
      [offsets[kp]! + a, offsets[kp]! + b, offsets[kc]! + u, offsets[kc]! + v] as const, [offsets[kc]! + u, offsets[kc]! + v, offsets[kp]! + a, offsets[kp]! + b] as const]))
  }))
  const pattern = patternOf(size, [...parts.flatMap((part, k) => part.steady.blocks.map(([a, b, u, v]) => [a + offsets[k]!, b + offsets[k]!, u + offsets[k]!, v + offsets[k]!] as const)), ...cross])
  const substances = parts.flatMap((part, k) => (part.steady.inventories ?? []).map(inv => ({ key: inv, volumeId: inv.volumeId, at: offsets[k]! + inv.offset, nc: inv.nc })))
  const setSteady = (on: boolean) => parts.forEach(part => part.steady.setSteady(on))
  const applyOpenings = (u: Float64Array) => parts.forEach((part, k) => part.steady.applyOpenings(each(u, k, q => q.steady.openings.length, openingAt)))
  const arrival = (id: string) => connections.find(c => c.itemId === id)!.truth().cells.at(-1)!
  const system: SteadySystem = {
    size, openings,
    state: () => Float64Array.from(y),
    setState: x => { y = Float64Array.from(x); platforms.forEach((p, k) => p.setState(slice(y, k))); connections.forEach((c, j) => c.setState(slice(y, platforms.length + j))) },
    derivative,
    // An accepted step: its last evaluation made at its state (re-made if a later trial moved it), then each part's
    // per-step hook (SE-04) and the state's presence mismatches into the log (NUM-02; not in the start integration).
    accepted: (t_s, x) => {
      if (last.y === undefined || last.y.some((v, i) => v !== x[i])) derivative(t_s, x, new Float64Array(size))
      const { warnings: here } = met(() => parts.forEach(part => part.steady.accepted?.(t_s))), warned = [...last.warned ?? [], ...here]
      if (!starting) { presence.add(last.mismatches); stateLog.add(last.states, t_s); dropped.add(last.states); logAbsent(t_s, warned) }
      if (!starting && warned.length > 0) waiting.push([t_s, warned])
      if (!starting) for (const o of observers) o.accepted?.(t_s, x)
    },
    // TRIAL (the integrator's `trialLongStep`).
    discrete: () => { const all = platforms.map(standingOf); return { state: all.map(a => `${a.state} ${a.moving}`).join('|'), moving: all.some(a => a.moving) } },
    distances: () => platforms.flatMap(p => p.steady.distances?.() ?? []),
    cut: (t_s, x) => { waiting = []; for (const o of observers) o.cut?.(t_s, x) },
    // The log's evaluation is itself a read: every part's state and warm start are put back after it, so logging changes
    // no later evaluation (a run and a query of it take the same path).
    converged: (x, u) => {
      if (reading) return
      const saved = { y: Float64Array.from(y), last }, restores = parts.map(part => part.steady.keep())
      try { system.steadyResidual(x, u, new Float64Array(size + openings.length)); presence.add(last.mismatches); stateLog.add(last.states); dropped.add(last.states) } finally { restores.forEach(r => r()); y = saved.y; last = saved.last }
    },
    evaluate: (t_s, x) => { platforms.forEach((p, k) => p.evaluate(t_s, slice(x, k))); connections.forEach((c, j) => c.evaluate(t_s, slice(x, platforms.length + j))) },
    evaluateRead: (t_s, x) => { platforms.forEach((p, k) => p.evaluate(t_s, slice(x, k))); connections.forEach((c, j) => { const at = slice(x, platforms.length + j); if (c.steady.evaluateRead === undefined) c.evaluate(t_s, at); else c.steady.evaluateRead(at) }) },
    // The platforms' logic, then what comes to rest at this scan (E-2).
    scan: t_s => {
      for (const p of platforms) p.scan(t_s, transition => { for (const handler of handlers) handler({ kind: 'alarm', plantId: p.plantId, transition }) })
      const x = Float64Array.from(y)
      parts.forEach((part, k) => part.steady.rest?.(slice(x, k), k < platforms.length ? undefined : endsOf(k - platforms.length)))
      if (x.some((v, i) => v !== y[i])) system.setState(x)
    },
    pattern: () => pattern,
    substances,
    scale: () => { const out = new Float64Array(size); parts.forEach((part, k) => out.set(part.steady.scale(), offsets[k]!)); return out },
    donorSides: () => Int8Array.from(parts.flatMap(part => [...part.steady.donorSides()])),
    linkDrops: () => parts.flatMap(part => part.steady.linkDrops?.() ?? []),
    linkVolumes: () => joined.flatMap(({ c, from, to }, j) => (c.steady.linkDrops === undefined ? [] : ([['from', from], ['to', to]] as const).map(([side, platform]) => [
      ...platform.steady.ends[c[side].portId]!.map(([a, b]) => [offsets[platforms.indexOf(platform)]! + a, offsets[platforms.indexOf(platform)]! + b] as const),
      ...c.steady.ends[side]!.map(([a, b]) => [offsets[platforms.length + j]! + a, offsets[platforms.length + j]! + b] as const)]))),
    endStops: x => parts.flatMap((part, k) => part.steady.endStops(slice(x, k))),
    phaseState: () => parts.flatMap(part => part.steady.phaseState()),
    steadyResidual: (x, u, r) => {
      setSteady(true)
      try {
        applyOpenings(u)
        derivative(0, x, r.subarray(0, size))
        parts.forEach((part, k) => part.steady.openingResidual(r.subarray(size + openingAt[k]!, size + openingAt[k]! + part.steady.openings.length)))
      } finally { setSteady(false) }
    },
    // Each part's guess; then each connection's end states re-start the platform behind that end (the line's manifold).
    startGuess: (pointId, x) => {
      parts.forEach((part, k) => part.steady.startGuess(pointId, slice(x, k)))
      joined.forEach(({ c, from, to }) => { for (const end of c.steady.startPorts?.() ?? []) { const p = end.side === 'from' ? from : to, k = platforms.indexOf(p); p.steady.startAtPort?.(c[end.side].portId, end.state, slice(x, k)) } })
    },
    openingGuess: pointId => Float64Array.from(parts.flatMap(part => [...part.steady.openingGuess(pointId)])),
    openingPattern: () => parts.flatMap((part, k) => part.steady.openingReads.map(columns => columns.map(j => j + offsets[k]!))),
    applyOpenings,
    startIntegration: on => { starting = on; parts.forEach(part => part.steady.startIntegration?.(on)) },
    rowOwner: row => { const k = offsets.filter(o => o <= row).length - 1; return `${parts[k]!.id}:${parts[k]!.steady.rowOwner(row - offsets[k]!)}` },
    hotReferenceCheck: x => {
      system.evaluate(0, x)
      const pairs: Array<readonly [string, number, number]> = [
        ...platforms.flatMap(p => Object.entries(p.truth().pressures_Pa).flatMap(([volumeId, value]) => {
          const streamId = ({ 'OP01.CG.production-manifold': 'cg-manifold-outlet', 'OP01.S.20VA005': '20VA005-gas', 'OP01.S.20VA002': '20VA002-gas' } as Record<string, string>)[volumeId]
          return streamId === undefined ? [] : [[`${volumeId} pressure`, value, fieldStream(streamId, options.pointId).pressure_Pa] as const]
        })),
        ...connections.flatMap(c => [[`${c.itemId} arrival pressure`, arrival(c.itemId).pressure_Pa, fieldStream('line-arrival', options.pointId).pressure_Pa] as const, [`${c.itemId} arrival temperature`, arrival(c.itemId).temperature_K, fieldStream('line-arrival', options.pointId).temperature_K] as const]),
      ]
      return pairs.map(([element, value, reference]) => ({ element, relativeError: value / reference - 1 }))
    },
  }
  // Every evaluation outside `derivative` meets the same edges; only an accepted step's are logged.
  const { evaluate, evaluateRead, setState, scan: scanAll, endStops } = system
  Object.assign(system, {
    evaluate: (t_s: number, x: Float64Array) => over(() => evaluate(t_s, x)), evaluateRead: (t_s: number, x: Float64Array) => over(() => evaluateRead!(t_s, x)),
    setState: (x: Float64Array) => over(() => setState(x)), scan: (t_s: number) => over(() => scanAll(t_s)), endStops: (x: Float64Array) => over(() => endStops!(x)),
  })
  const start = initF2(system, options.pointId, options.start)
  const u0 = Float64Array.from(start.openings, o => o.opening_fraction)
  system.setState(start.y0)
  applyOpenings(u0)
  system.evaluate(0, start.y0)
  derivative(0, start.y0, new Float64Array(size))
  // A platform's truth composed live: its own values and, for a variable naming a connection item, that connection's
  // `read` (SP-07: read at every scan's sample, so a line pressure step shows at the next scan), `pressure.<itemId>.arrival`
  // its last cell, and `travel.<tag>` a valve of the connection.
  const handOf = (p: F2Platform): ReadonlyArray<HandValve> => joined.flatMap(({ c, to }, j) => (to !== p ? [] : c.steady.openings.map(({ valveTag }, i): HandValve => {
    const row = Array.from({ length: c.size }, (_, r) => r).find(r => c.steady.rowOwner(r) === `${valveTag}.h`)!
    return { valveTag, itemId: c.itemId, travel: () => slice(y, platforms.length + j)[row]!, move: h => { const u = Float64Array.from(c.steady.openingGuess(options.pointId)); u[i] = h; c.steady.applyOpenings(u) } }
  })))
  const truthOf = (p: F2Platform): ProcessValues => { const hand = handOf(p); return { read: variableId => {
    const c = connections.find(item => item.read !== undefined && variableId.endsWith(`.${item.itemId}`)), valve = hand.find(v => variableId === `travel.${v.valveTag}`)
    if (valve !== undefined) return valve.travel()
    // A latched level of the other platform, as its last scan left it (the link between the safety nodes).
    if (variableId.startsWith('status.')) return Math.max(...platforms.map(at => at.values.read(variableId)))
    if (variableId.startsWith('pressure.') && variableId.endsWith('.arrival')) return arrival(variableId.slice('pressure.'.length, -'.arrival'.length)).pressure_Pa
    return c === undefined ? p.values.read(variableId) : c.read!(variableId)
  } } }
  for (const p of platforms) p.steady.observe?.(truthOf(p), handOf(p))
  parts.forEach(part => part.steady.started(start.openings, start.controllerOutputs))
  goesOn = options.goOnWithWarnings === true
  const { properties } = options
  let integrator = options.integrator
  let time_s = 0, stopped: ValidityEvent | UnsupportedError | undefined, completed = { t_s: 0, y: system.state() }, armedWith: SafetyArming | undefined
  const get = (plantId: string) => platforms.find(p => p.plantId === plantId) ?? refuse(`no platform ${plantId} in this field`)
  const scan = system.scan
  const run: SteadySystem = { ...system, scan: t_s => { scan(t_s); for (const part of parts) { const own = part.steady.warnings?.() ?? []; if (own.length > 0) logWarnings(t_s, own) } if (waiting.length > 0 && waiting.at(-1)![0] <= t_s) { waiting.forEach(([at, met]) => { logWarnings(at, met) }); waiting = [] } endWarnings(t_s); completed = { t_s, y: system.state() }; for (const o of observers) o.scan?.(t_s) } }
  const alarmIds = () => platforms.flatMap(p => p.truth().alarms.map(alarm => alarm.alarmId)).sort()
  const field: ConnectedField = {
    subsystems: platforms, fidelity: 'F2', scanPeriod_s: integrator.scanPeriod_s, properties, start, system, parts, get,
    time_s: () => time_s,
    advance: to_s => {
      if (stopped !== undefined) throw stopped
      completed = { t_s: time_s, y: system.state() }
      try {
        const report = integrator.advance(run, time_s, to_s)
        time_s = Math.max(time_s, to_s)
        return report
      } catch (error) {
        if (!(error instanceof ValidityEvent || error instanceof UnsupportedError)) throw error
        const at = last.t_s
        waiting = []
        system.setState(completed.y)
        derivative(completed.t_s, completed.y, new Float64Array(size)) // views and truth back at the completed scan (no law record)
        time_s = completed.t_s
        stopped = error
        const event: F2FieldEvent = error instanceof ValidityEvent
          ? { kind: 'validity', t_s: at, reasonId: error.reasonId, message: error.message, ...(error.volumeId === undefined ? {} : { volumeId: error.volumeId }) }
          : { kind: 'unsupported', t_s: at, unit: error.unit, message: error.message }
        for (const handler of handlers) handler(event)
        throw error
      }
    },
    presenceMismatches: () => presence.states(),
    loggedStates: () => stateLog.states(),
    droppedPhases: () => dropped.list(),
    absentLayers: () => [...absent],
    warnings: () => warnings.map(w => ({ ...w })),
    loadJumps: () => parts.flatMap(part => part.steady.loadJumps?.() ?? []),
    sampleLoggedStates: t_s => stateLog.sample(t_s),
    preserve: read => {
      const saved = { y: Float64Array.from(y), last, reading }, restores = parts.map(part => part.steady.keep())
      reading = true
      try { return read() } finally { restores.forEach(r => r()); y = saved.y; last = saved.last; reading = saved.reading }
    },
    truth: plantId => ({ time_s, ...get(plantId).truth() }),
    connection: itemId => (connections.find(c => c.itemId === itemId) ?? refuse(`no connection ${itemId} in this field`)).truth(),
    saveState: () => ({
      kind: 'petroleum.f2-test-state', pointId: options.pointId, tableSha256: properties.tableSha256, time_s: completed.t_s, y: completed.y,
      parts: Object.fromEntries(parts.map(p => [p.id, (p.steady.saveState ?? refuse(`saving the state of ${p.id}`))()])), traces: saveTraces(substances), iteration: integrator.saveState(),
    }),
    loadState: saved => {
      if (saved.kind !== 'petroleum.f2-test-state' || saved.pointId !== options.pointId || saved.tableSha256 !== properties.tableSha256 || saved.y.length !== size) refuse(`a saved state of ${saved.pointId} (table ${saved.tableSha256}, ${saved.y.length} states) in a field at ${options.pointId} (${properties.tableSha256}, ${size})`)
      if (time_s !== 0 || stopped !== undefined) refuse(`loading a saved state at ${time_s} s, after the first advance`)
      loadTraces(substances, saved.traces)
      system.setState(saved.y)
      over(() => { for (const p of parts) (p.steady.loadState ?? refuse(`loading the state of ${p.id}`))(saved.parts[p.id] as never) })
      integrator.loadState(saved.iteration)
      time_s = saved.time_s; completed = { t_s: time_s, y: system.state() }
    },
    // A clone: the state's parts are live.
    restorePoint: () => structuredClone({ kind: 'petroleum.f2-restore-point', version: 1, inputs: logicInputs(), alarmIds: alarmIds(), arming: armedWith, state: field.saveState() }),
    restore: point => {
      if (point.kind !== 'petroleum.f2-restore-point' || point.version !== 1) refuse(`a restore from a ${(point as { kind?: string }).kind ?? 'nameless'} state (a restore point of version 1 is needed)`)
      if (point.inputs !== logicInputs()) refuse('a restore point saved with other shutdown, loop or limit blocks than this field')
      if (JSON.stringify(point.alarmIds) !== JSON.stringify(alarmIds())) refuse(`a restore point with ${point.alarmIds.length} alarms in a field with ${alarmIds().length}, or with others`)
      if (armedWith === undefined && point.arming !== undefined) field.arm(point.arming)
      else if (JSON.stringify(point.arming) !== JSON.stringify(armedWith)) refuse('a restore point armed otherwise than this field')
      field.loadState(structuredClone(point.state))
    },
    checkpoint: () => refuse('the F0 and F1 checkpoint on a connected field, which saves a restore point (`restorePoint`)'),
    subscribe: handler => { handlers.add(handler); return () => { handlers.delete(handler) } },
    watch: observer => { observers.add(observer); return () => { observers.delete(observer) } },
    // §13: the whole arming to each part at t = 0⁺ (each takes its share, `armingOn`), with its truth
    // (`truthOf`). No y changes, so the integrator runs on.
    arm: arming => {
      if (stopped !== undefined) throw stopped
      if (time_s !== 0) refuse(`arming at ${time_s} s, after the first advance (interfaces §13: arm at t = 0⁺)`)
      if (armedWith !== undefined) refuse('a field armed twice')
      armedWith = arming
      const takers = platforms.filter(p => p.steady.arm !== undefined)
      if (takers.length === 0) refuse(`arming ${arming.nodes.join(', ')}: no part of this field takes an arming`)
      for (const p of takers) p.steady.arm!(arming, truthOf(p))
    },
    restart: (step, next) => {
      if (stopped !== undefined) throw stopped
      if (next.scanPeriod_s !== integrator.scanPeriod_s) refuse(`a restart onto a scan period of ${next.scanPeriod_s} s (the field scans at ${integrator.scanPeriod_s} s)`)
      const x = system.state(), takers = parts.flatMap((part, k) => (part.steady.step === undefined ? [] : [k]))
      if (takers.length !== 1) refuse(`a ${step.kind} step taken by ${takers.length} parts`)
      over(() => parts[takers[0]!]!.steady.step!(step, slice(x, takers[0]!)))
      system.setState(x)
      system.evaluate(time_s, x)
      derivative(time_s, x, new Float64Array(size))
      integrator = next
    },
    balance: (x, u) => {
      system.steadyResidual(x, u, new Float64Array(size + openings.length))
      setSteady(true)
      try { const all = over(() => parts.map(part => part.steady.balance())); return { flows: all.flatMap(b => b.flows), heats: all.flatMap(b => b.heats) } } finally { setSteady(false) }
    },
  }
  return field
}
