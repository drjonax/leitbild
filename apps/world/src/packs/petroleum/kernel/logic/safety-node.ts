// The S2 safety node (IC; interface by SE, unit `interfaces-rc53`; plan-RC-53, plan-RC-14, REL plan-rc53-rc13-rc14 and
// logic-rc53). One instance per compiled logic node (ce.ts): OP01.S.NODE.PSD-1 (S1 rows, the S2 hub-inlet rows, HIPPS
// with the Q-LOGIC warning, D2-06) and OP01.CG.NODE.PSD-1; the ESD nodes compile as data. Scan per OE E-3 on the field's
// grid t_k = k · op01-icss#safetyNodeScanPeriod_s (Carl-Gustaf too, W2-04), per platform: sample (t_k) → scan (t_k) →
// advance from t_k. A node's scan releases the previous scan's demands at t_k, then rows (indications and presses of
// t_k, statuses of t_k−1) latch SB and LB bits with first-out, levels.ts includes LBs (across nodes at the same
// instant: the ESD node scans first), level rows demand. The operator presses a button or resets a latch between two
// scans. A row with a delay acts once its cause has stood that long, counted in scans; the count starts anew when the cause
// goes. The fire and gas node's rows run ahead of the ESD node's, at the same instant. No diagnostics, no voting beyond the rows. The hub's PSD reaches Carl-Gustaf over a healthy
// link (`remote`), or not at all with the injected undetected failure (D2-61: no heartbeat or countdown).
import { op01Ce } from '../../blocks/op01-ce.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01IcssCg } from '../../blocks/op01-icss-cg.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01ShutdownLevels } from '../../blocks/op01-shutdown-levels.ts'
import { op01ShutdownLevelsCg } from '../../blocks/op01-shutdown-levels-cg.ts'
import { unsupported } from '../unsupported.ts'
import { silviaNodeSources } from './inputs.ts'
import { splitIds } from './live-rows.ts'
import { ceRowsOf, compileNode, oneReadingOut, rowTripped, s2BindingOf, type CeRow, type CompiledNode, type CompiledRow, type LogicNodeId, type NotEvaluatedLabel, type PartFidelity } from './ce.ts'
import type { LogicLimit } from './alarm-list.ts'
import { isBlowdownLb, levelHierarchy, type ExpectedEndState, type FinalElementRecord, type LatchRecord, type LevelHierarchy, type LevelRow, type PlatformTemplate } from './levels.ts'
import type { TagBinding, VariableId } from '../measurement/measurement.ts'
import type { WriteResult } from '../network/subsystem.ts'
import type { ArmableMeasurement, SignalFailure } from '../measurement/injection.ts'

/** A pushbutton press (a C&E pushbutton row's cause) at `at_s`; read as operated at the first scan at or after it, for
 * that one scan (momentary). RC-14: `PSD-manual-silvia-cr` at t = 0⁺. */
export interface CommandEvent { readonly causeId: string; readonly at_s: number }

/** The undetected failure of the hub-to-wellhead signal (op01-icss-cg#failureBehaviour[failureId=hub-to-cg-shutdown-
 * signal-failed]): the received input at OP01.CG.NODE.PSD-1 reads no demand from `from_s`, the link stays healthy, no
 * diagnostic exists to suppress (S2-46: no alarm expected). The leaf (link health, heartbeat, countdown) is not built. */
export interface ReceivedInputFailure {
  readonly failureId: 'hub-to-cg-shutdown-signal-failed'
  readonly nodeId: 'OP01.CG.NODE.PSD-1'
  readonly lbTag: 'OP01.S.LB.PSD'
  readonly from_s: number
  readonly label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)'
}

/** What a case arms at t = 0⁺ for the field (each platform takes its share, `armingOn`): the nodes to compile and
 * scan, the transmitter failures, the received-input failures and the pushbutton presses. */
export interface SafetyArming {
  readonly nodes: ReadonlyArray<LogicNodeId>
  readonly failures: ReadonlyArray<SignalFailure>
  readonly received: ReadonlyArray<ReceivedInputFailure>
  readonly commands: ReadonlyArray<CommandEvent>
}

/** Every node of both platforms with nothing failed and nothing pressed: what an operator's run is armed with. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
export const healthyArming = (): SafetyArming => ({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [], commands: [] })

/** A platform's final elements as the node sees them. `demand` is called only from `scan(t)` with `at_s === t` (the
 * release scan), once per tag per node; the port keeps the first demand per tag and refuses a `trip` on an on-off valve
 * or a `close` on the heater (SP-05). `open` is a blowdown LB's demand, or a command; who commands checks the latches first. `status(terminal, t_s)`: a derived terminal (`<tag>.BCL`) at `t_s`. A demanded
 * tag the port does not model refuses, unless logic-only (`final element at F0 (logic only)`): an element of an S1 row
 * (op01-ce; Silvia's S1 elements at F0) or a `stop` or `abort-sequence`. */
export interface FinalElementPort {
  readonly models: (tag: string) => boolean
  readonly demand: (tag: string, action: 'close' | 'open' | 'trip', at_s: number) => void
  readonly status: (terminal: string, t_s: number) => boolean
  readonly records: () => ReadonlyArray<FinalElementRecord>
}

/** What a platform gives its safety nodes at arm: its final elements; its one measurement, read by its loops too, whose
 * failures the arming fills here (SP-03); the field's scan period; the arm instant on that grid; its fidelity (D2-63). */
export interface SafetyPlatform {
  readonly elements: FinalElementPort
  readonly measurement: ArmableMeasurement
  readonly fieldScanPeriod_s: number
  readonly armed_s: number
  readonly fidelity: PartFidelity
  /** Whether an LB of the other platform is latched, as its link carries it; absent, a received input needs its injected failure. */
  readonly remote?: ((lbTag: string) => boolean) | undefined
}

/** A node's record for the case measures and the receipt. `warnings`: the HIPPS row (D2-06), logged, never counted.
 * `limits`: the bits a boundary-limited row would latch (D2-63). */
export interface SafetyNodeRecord {
  readonly nodeId: LogicNodeId
  readonly scanPeriod_s: number
  readonly latches: ReadonlyArray<LatchRecord>
  readonly finalElements: ReadonlyArray<FinalElementRecord>
  readonly notEvaluated: ReadonlyArray<{ readonly causeId: string; readonly label: NotEvaluatedLabel; readonly reason: string; readonly boundaryLimited?: true | undefined; readonly limits?: ReadonlyArray<string> | undefined }>
  readonly warnings: ReadonlyArray<{ readonly causeId: string; readonly label: 'Q-LOGIC (D2-06)'; readonly evaluated: 'MooN on one indication (no channel faults)'; readonly tripped: boolean; readonly at_s?: number | undefined }>
  readonly received: ReadonlyArray<ReceivedInputFailure>
}

/** One compiled node: `scan` at a scan instant (after the platform's measurement sample at that instant). */
/** All a node holds from scan to scan (saved states, testing only). */
export interface SavedNode {
  readonly latches: ReadonlyArray<readonly [string, LatchRecord]>
  readonly pending: ReadonlyArray<{ tag: string; action: string }>
  readonly demanded: ReadonlyArray<readonly [string, FinalElementRecord | undefined]>
  readonly warnings: ReadonlyArray<readonly [string, SafetyNodeRecord['warnings'][number]]>
  readonly previousStatus: ReturnType<typeof statusMap>
  readonly read: ReadonlyArray<boolean>
  /** The scan instant from which each delayed row's cause has stood. */
  readonly standingSince_s?: ReadonlyArray<readonly [string, number]> | undefined
}
export interface SafetyNode {
  readonly nodeId: LogicNodeId
  /** `raised`: the LBs that stand latched in the nodes scanned before this one at the same instant. */
  readonly scan: (t_s: number, raised?: ReadonlyArray<LatchRecord>) => void
  readonly latched: () => ReadonlyArray<LatchRecord>
  /** The causes that latch `tag` (not the levels above it) and are true on this instant's readings. */
  readonly activeCauses: (tag: string) => ReadonlyArray<string>
  /** Whether `tag` is a bit of its own: an LB, or an SB that a cause latches. An SB that only a level drives follows its LB. */
  readonly resettable: (tag: string) => boolean
  /** Whether the row of `causeId` acted at the last scan: its cause true, for its delay. */
  readonly cause: (causeId: string) => boolean
  readonly elementsOf: (tag: string) => ReadonlyArray<string>
  readonly reset: (tag: string) => void
  /** The button `hsTag` pressed at `at_s`; false where this node has none of that tag. */
  readonly press: (hsTag: string, at_s: number) => boolean
  readonly buttons: ReadonlyArray<string>
  readonly record: () => SafetyNodeRecord
  /** The latch bit of an LB or SB of this node, once it has latched. */
  readonly latch: (tag: string) => LatchRecord | undefined
  /** The latched LBs and SBs of this node that hold the final element `tag` in its safe position. */
  readonly holding: (tag: string) => ReadonlyArray<string>
  readonly saveState: () => SavedNode
  readonly loadState: (saved: SavedNode) => void
}

/** A platform's armed nodes in its icss block's `logicNodes` order; `scan(t_k)` runs each node, on consecutive
 * instants of the grid after `armed_s` only. */
export interface PlatformSafety { readonly scan: (t_s: number) => void; readonly records: () => ReadonlyArray<SafetyNodeRecord>; readonly latch: SafetyNode['latch']; readonly holding: SafetyNode['holding']; readonly cause: SafetyNode['cause'];
  /** TRIAL (the integrator's `trialLongStep`): the limits of the armed transmitter rows. */
  readonly limits: () => ReadonlyArray<LogicLimit>;
  readonly shutdown: ShutdownCommands; readonly saveState: () => SavedSafety; readonly loadState: (saved: SavedSafety) => void }
/** The operator's reset of a latched LB or SB, and the shutdown pushbuttons, by tag (an LB or SB tag, an HS tag). */
export interface ShutdownCommands {
  readonly has: (tag: string) => 'latch' | 'button' | undefined
  readonly mayReset: (tag: string) => WriteResult
  readonly reset: (tag: string) => void
  readonly press: (hsTag: string, at_s: number) => void
  readonly latched: () => ReadonlyArray<LatchRecord>
}
export interface SavedSafety { readonly last: number; readonly nodes: ReadonlyArray<SavedNode> }

/** The safety scan period (op01-icss#safetyNodeScanPeriod_s), refused unless it equals the field's scan period. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const safetyScanPeriod = (fieldScanPeriod_s: number): number => {
  const period = op01Icss.get('safetyNodeScanPeriod_s')
  if (period !== fieldScanPeriod_s) return unsupported('code-logic', `safety-node.ts: a safety scan of ${period} s on a field scanning at ${fieldScanPeriod_s} s`)
  return period
}

/** The scan grid the field's integrator scans on (instant k = k · scanPeriod_s, never accumulated); any other t refuses. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const scanIndex = (t_s: number, scanPeriod_s: number): number => {
  const k = Math.round(t_s / scanPeriod_s)
  return k * scanPeriod_s === t_s ? k : unsupported('code-logic', `safety-node.ts: t = ${t_s} s is off the scan grid of ${scanPeriod_s} s`)
}

/** Per-well `{nn}` tags expanded over RF-1's producers (op01-cg-wells#producerTagRule; RC-50 holds the same count). */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
export const expand = (tag: string): ReadonlyArray<string> => !tag.includes('{nn}') ? [tag]
  : Array.from({ length: op01Rf1S2.get('carlGustafInstance').parameters.producers_count }, (_, i) => tag.replace('{nn}', String(i + 1).padStart(2, '0')))
const demandable = (action: string): action is 'close' | 'open' | 'trip' => action === 'close' || action === 'open' || action === 'trip'
const s1Elements = new Set((op01Ce.get('causes') as unknown as ReadonlyArray<CeRow>).flatMap(row => row.effects.map(effect => effect.finalElementTag)))
// Both are on the MEG degasser's lines, a system the runtime does not model: commanded and recorded, no flow.
const unmodelledSystem: ReadonlySet<string> = new Set(['OP01.S.46XV0001', 'OP01.S.46XV0002'])
const logicOnly = (tag: string, action: string) => s1Elements.has(tag) || unmodelledSystem.has(tag) || action === 'stop' || action === 'abort-sequence'
const nodesOn = (template: PlatformTemplate) => template === 'silvia' ? splitIds(silviaNodeSources(), 'nodeId') : (op01IcssCg.get('logicNodes') as ReadonlyArray<{ readonly nodeId: string }>).map(node => node.nodeId)

/** The share of `arming` on `template` (SL-02): nodes by its icss `logicNodes`, failures by its tag prefix, received
 * inputs by node, commands by its nodes' pushbutton rows. An item on neither template refuses. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
export const armingOn = (template: PlatformTemplate, arming: SafetyArming): SafetyArming => {
  const share = (on: PlatformTemplate): SafetyArming => {
    const nodes = nodesOn(on)
    const pushbuttons = new Set(nodes.flatMap(id => ceRowsOf(id as LogicNodeId)).filter(row => row.initiatorType === 'pushbutton').map(row => row.causeId))
    return {
      nodes: arming.nodes.filter(id => nodes.includes(id)),
      failures: arming.failures.filter(failure => failure.tag.startsWith(nodes[0]!.slice(0, nodes[0]!.indexOf('NODE.')))),
      received: arming.received.filter(failure => nodes.includes(failure.nodeId)),
      commands: arming.commands.filter(command => pushbuttons.has(command.causeId)),
    }
  }
  const [silvia, cg] = [share('silvia'), share('carl-gustaf')]
  const size = (a: SafetyArming) => a.nodes.length + a.failures.length + a.received.length + a.commands.length
  if (size(silvia) + size(cg) !== size(arming)) unsupported('code-logic', 'safety-node.ts: an arming item on neither template (or on both)')
  return template === 'silvia' ? silvia : cg
}

/** The measurement bindings the nodes' indications need (SP-04), one per tag; a tag on two variables refuses. The part
 * merges them into its `createMeasurement` bindings before the start. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
export const tripBindingsOf = (nodeIds: ReadonlyArray<LogicNodeId>, fidelity: PartFidelity): ReadonlyArray<TagBinding> => {
  const bound = new Map<string, VariableId>()
  for (const { binding } of nodeIds.flatMap(id => compileNode(id, ceRowsOf(id), s2BindingOf(fidelity)).rows)) {
    if (binding.kind !== 'indication') continue
    if ((bound.get(binding.tag) ?? binding.variableId) !== binding.variableId) unsupported('code-logic', `safety-node.ts: ${binding.tag} on two variables`)
    bound.set(binding.tag, binding.variableId)
    if (binding.other !== undefined) bound.set(binding.other.tag, binding.variableId)
  }
  return [...bound].map(([tag, variableId]) => ({ tag, variableId }))
}

const statusMap = (terminals: ReadonlyArray<string>, elements: SafetyPlatform['elements'], t_s: number) => new Map(terminals.map(terminal => [terminal, elements.status(terminal as never, t_s)]))

/** A node over its compiled rows, its platform's levels, final elements and measurement. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
// spec: safety/sif-register.md#inlet-train-sifs-s2
// spec: safety/sif-register.md#response-time-against-process-safety-time
export const createSafetyNode = (node: CompiledNode, levels: LevelHierarchy, platform: SafetyPlatform, arming: SafetyArming, scanPeriod_s: number, latchedAnywhere: (lbTag: string) => boolean = () => false): SafetyNode => {
  const { elements, measurement } = platform, own = new Set(arming.received.filter(failure => failure.nodeId === node.nodeId).map(failure => failure.lbTag as string))
  const latches = new Map<string, LatchRecord>()
  const pending: Array<{ tag: string; action: string }> = []
  const demanded = new Map<string, FinalElementRecord | undefined>()
  const warnings = new Map<string, SafetyNodeRecord['warnings'][number]>()
  const ownLbs = new Set(node.rows.flatMap(({ row }) => [...row.effects.filter(e => e.scdTemplate === 'LB').map(e => e.scdTag), ...(row.initiatorType === 'shutdown-level' ? [row.initiatorTag] : [])]))
  const statusTerminals = [...new Set(node.rows.flatMap(({ binding }) => binding.kind === 'status' ? [binding.terminal] : binding.kind === 'logic' ? binding.terms.filter(term => term.is === 'switch').map(term => term.tag) : []))]
  let standingSince = new Map<string, number>(), acting = new Set<string>()
  const { given } = platform.fidelity
  const unavailable = (tag: string) => measurement.read(tag).quality === 'unavailable', beyondRange = (tag: string) => measurement.read(tag).quality === 'outside-hard-range'
  /** A cause that is true, and has been for its delay. */
  const stood = (row: CompiledRow, t_s: number): boolean => {
    if (row.delay_s === 0) return true
    const since_s = standingSince.get(row.row.causeId)
    return since_s !== undefined && Math.round((t_s - since_s) / scanPeriod_s) >= Math.ceil(Number((row.delay_s / scanPeriod_s).toPrecision(12))) // xbuild:literal numerical: rounding of the count of scans
  }
  let previousStatus = statusMap(statusTerminals, elements, platform.armed_s)
  const pressedTags = new Map(node.rows.filter(({ binding }) => binding.kind === 'pushbutton').map(({ row }) => [row.causeId, row.initiatorTag]))
  const presses: Array<CommandEvent & { read: boolean }> = arming.commands.filter(command => pressedTags.has(command.causeId)).map(command => ({ ...command, read: false }))
  const armedPresses = presses.length // the operator's later ones are read at the scan they are given at
  /** The bits that can hold an element, from the node's rows: they never change, so each tag's are found once. */
  const holdableBits = new Map<string, ReadonlyArray<string>>()
  const holdable = (tag: string): ReadonlyArray<string> => {
    const known = holdableBits.get(tag)
    if (known !== undefined) return known
    const bits = [...new Set(node.rows.flatMap(({ row, binding }) => row.effects.filter(e => e.scdTemplate !== 'LB' && demandable(e.action) && expand(e.finalElementTag).includes(tag))
      .flatMap(e => (binding.kind === 'level' ? [binding.lbTag] : e.scdTemplate === 'SB' ? expand(e.scdTag) : []))))]
    holdableBits.set(tag, bits)
    return bits
  }
  const effectsOn = (tag: string) => node.rows.flatMap(r => r.row.effects.filter(e => (e.scdTemplate === 'LB' || e.scdTemplate === 'SB') && expand(e.scdTag).includes(tag)).map(effect => ({ ...r, effect })))
  const causesOf = (tag: string) => effectsOn(tag).filter(r => r.binding.kind !== 'level' && r.warning === undefined)
  const received = (lbTag: string) => !own.has(lbTag) && platform.remote?.(lbTag) === true
  for (const { row, warning, binding } of node.rows) if (warning !== undefined && binding.kind === 'indication') warnings.set(row.causeId, { causeId: row.causeId, label: warning, evaluated: binding.label!, tripped: false })
  const latch = (tag: string, kind: 'LB' | 'SB', t_s: number, firstOut: ReadonlyArray<string>, activatedBy?: string) => {
    if (!latches.get(tag)?.latched) latches.set(tag, { tag, kind, latched: true, at_s: t_s, firstOut, ...(activatedBy === undefined ? {} : { activatedBy }) })
  }
  const fire = (rows: ReadonlyArray<CompiledRow>, t_s: number) => {
    for (const { row } of rows) for (const effect of row.effects) {
      for (const scdTag of expand(effect.scdTag)) if (effect.scdTemplate === 'LB' || effect.scdTemplate === 'SB') {
        latch(scdTag, effect.scdTemplate, t_s, rows.filter(other => other.row.effects.some(e => e.scdTag === effect.scdTag)).map(other => other.row.causeId))
      }
      if (effect.scdTemplate !== 'LB') for (const tag of expand(effect.finalElementTag)) if (!demanded.has(tag)) { demanded.set(tag, undefined); pending.push({ tag, action: effect.action }) }
    }
  }
  return {
    nodeId: node.nodeId,
    scan: (t_s, raised = []) => {
      for (const { tag, action } of pending.splice(0)) {
        if (elements.models(tag) && demandable(action)) elements.demand(tag, action, t_s)
        else if (elements.models(tag)) unsupported('code-logic', `safety-node.ts: the ${action} of ${tag} on a modelled element`)
        else if (logicOnly(tag, action)) { if (demanded.has(tag)) demanded.set(tag, { tag, action: action as FinalElementRecord['action'], commanded_s: t_s, element: 'logic-only', label: 'final element at F0 (logic only)' }) }
        else unsupported('code-logic', `safety-node.ts: the ${action} of ${tag}, which the platform does not model and is not logic-only (SP-01)`)
      }
      const pressed = new Set(presses.filter(press => !press.read && press.at_s <= t_s).map(press => { press.read = true; return pressedTags.get(press.causeId)! }))
      const indication = (tag: string) => {
        const held = measurement.read(tag)
        return held.sampled_s === t_s ? held.value : unsupported('code-logic', `safety-node.ts: ${tag} sampled at ${held.sampled_s} s, scanned at ${t_s} s (sample before scan)`)
      }
      const read = { indication, pushbutton: (tag: string) => pressed.has(tag), previousStatus: (terminal: string) => previousStatus.get(terminal)!, levelLatched: (lbTag: string) => latches.get(lbTag)?.latched === true, received, unavailable, beyondRange, given, latched: latchedAnywhere }
      const causes = node.rows.filter(row => row.binding.kind !== 'level').filter(row => {
        const standing = rowTripped(row, read), { causeId } = row.row
        if (row.delay_s > 0) { if (!standing) standingSince.delete(causeId); else if (!standingSince.has(causeId)) standingSince.set(causeId, t_s) }
        return standing && stood(row, t_s)
      })
      acting = new Set(causes.map(row => row.row.causeId))
      for (const row of causes.filter(row => row.warning !== undefined)) { const w = warnings.get(row.row.causeId)!; if (!w.tripped) warnings.set(w.causeId, { ...w, tripped: true, at_s: t_s }) }
      fire(causes.filter(row => row.warning === undefined), t_s)
      // An LB of another node is latched by that node, which reads this one's in `raised` (createPlatformSafety).
      for (const lb of [...raised, ...latches.values()].filter(record => record.kind === 'LB' && record.latched)) for (const included of levels.activates(lb.tag)) {
        if (ownLbs.has(included)) latch(included, 'LB', t_s, lb.firstOut, lb.tag)
      }
      fire(node.rows.filter(row => row.binding.kind === 'level' && rowTripped(row, read)), t_s)
      previousStatus = statusMap(statusTerminals, elements, t_s)
    },
    latch: tag => latches.get(tag),
    latched: () => [...latches.values()].filter(l => l.latched),
    activeCauses: tag => {
      const read = { indication: (at: string) => measurement.read(at).value, pushbutton: () => false, previousStatus: (terminal: string) => previousStatus.get(terminal)!, levelLatched: () => false, received, unavailable, beyondRange, given, latched: latchedAnywhere }
      return causesOf(tag).filter(r => (stood(r, given?.now_s() ?? platform.armed_s) && rowTripped(r, read)) || oneReadingOut(r, read)).map(r => r.row.causeId)
    },
    cause: causeId => acting.has(causeId),
    resettable: tag => ownLbs.has(tag) || causesOf(tag).length > 0,
    elementsOf: tag => effectsOn(tag).flatMap(r => (r.effect.scdTemplate === 'SB' ? expand(r.effect.finalElementTag) : [])),
    // The bits go: the level's own, with the SBs that only it drives. An element no other bit holds may be demanded anew;
    // it stays where it is.
    reset: tag => {
      latches.delete(tag)
      for (const { row, binding } of node.rows) if (binding.kind === 'level' && binding.lbTag === tag) for (const e of row.effects) if (e.scdTemplate === 'SB') for (const sb of expand(e.scdTag)) if (causesOf(sb).length === 0) latches.delete(sb)
      const held = new Set(node.rows.flatMap(({ row, binding }) => row.effects.flatMap(e => (e.scdTemplate === 'LB' ? [] : expand(e.finalElementTag)).filter((_, i) => (binding.kind === 'level' ? latches.has(binding.lbTag) : e.scdTemplate === 'SB' && latches.has(expand(e.scdTag)[i] ?? e.scdTag))))))
      for (const element of [...demanded.keys()]) if (!held.has(element)) demanded.delete(element)
    },
    press: (hsTag, at_s) => { const causeId = [...pressedTags].find(([, tag]) => tag === hsTag)?.[0]; if (causeId !== undefined) presses.push({ causeId, at_s, read: false }); return causeId !== undefined },
    buttons: [...pressedTags.values()],
    holding: tag => holdable(tag).filter(bit => latches.get(bit)?.latched === true),
    saveState: () => ({ latches: [...latches], pending, demanded: [...demanded], warnings: [...warnings], previousStatus, read: presses.slice(0, armedPresses).map(p => p.read), standingSince_s: [...standingSince] }),
    loadState: s => {
      latches.clear(); demanded.clear(); warnings.clear()
      for (const [k, v] of s.latches) latches.set(k, v)
      for (const [k, v] of s.demanded) demanded.set(k, v)
      for (const [k, v] of s.warnings) warnings.set(k, v)
      pending.splice(0, pending.length, ...s.pending)
      previousStatus = new Map([...previousStatus, ...s.previousStatus])
      standingSince = new Map(s.standingSince_s ?? [])
      presses.forEach((p, k) => { p.read = s.read[k]! })
    },
    record: () => {
      const modelled = elements.records()
      return {
        nodeId: node.nodeId,
        scanPeriod_s,
        latches: [...latches.values()],
        finalElements: [...demanded].flatMap(([tag, own]) => own !== undefined ? [own] : modelled.filter(record => record.tag === tag)),
        notEvaluated: node.rows.flatMap(({ row, binding }) => binding.kind !== 'not-evaluated' ? [] : [{ causeId: row.causeId, label: binding.label, reason: binding.reason,
          ...(binding.boundaryLimited ? { boundaryLimited: true as const, limits: row.effects.filter(e => e.scdTemplate === 'LB' || e.scdTemplate === 'SB').map(e => e.scdTag) } : {}) }]),
        warnings: [...warnings.values()],
        received: arming.received.filter(failure => failure.nodeId === node.nodeId),
      }
    },
  }
}

/** The platform's share of `arming` (`armingOn`), its nodes compiled with ce.ts under its fidelity, in icss order. Its
 * measurement's failures are armed here, once; nothing is wrapped again. A received input reads the other
 * platform's LB (`remote`); without that and without its injected failure it refuses (D2-61). A command naming no pushbutton row of an armed node refuses. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
// spec: safety/cross-platform-shutdown.md#hub-to-wellhead-production-continuity
// spec: safety/cross-platform-shutdown.md#link-loss-signal-failure-and-reset
export const createPlatformSafety = (template: PlatformTemplate, arming: SafetyArming, platform: SafetyPlatform): PlatformSafety => {
  const scanPeriod_s = safetyScanPeriod(platform.fieldScanPeriod_s)
  let last = scanIndex(platform.armed_s, scanPeriod_s)
  const own = armingOn(template, arming)
  const levels = levelHierarchy(template, (template === 'silvia' ? op01ShutdownLevels.get('levels') : op01ShutdownLevelsCg.get('levels')) as unknown as ReadonlyArray<LevelRow>)
  const compiled = nodesOn(template).filter((id): id is LogicNodeId => own.nodes.includes(id as LogicNodeId)).map(id => {
    const compile = (nodeId: LogicNodeId) => compileNode(nodeId, ceRowsOf(nodeId), s2BindingOf(platform.fidelity))
    return id === 'OP01.S.NODE.ESD-1' ? { nodeId: id, rows: [...compile('OP01.S.NODE.FG-1').rows, ...compile(id).rows] } : compile(id)
  })
  for (const { nodeId, rows } of compiled) for (const { row, binding } of rows) {
    if (binding.kind !== 'received') continue
    const failure = own.received.find(f => f.nodeId === nodeId && f.lbTag === binding.lbTag && f.failureId === binding.failureId)
    if (failure === undefined ? platform.remote === undefined : failure.from_s > platform.armed_s) {
      unsupported('parked: cross.ts (D2-61)', `safety-node.ts: the healthy received input ${row.causeId}`)
    }
  }
  const armedRows = own.nodes.flatMap(id => ceRowsOf(id))
  for (const { causeId } of own.commands) if (!armedRows.some(row => row.causeId === causeId)) unsupported('code-logic', `safety-node.ts: the command ${causeId}: no pushbutton row on an armed node`)
  platform.measurement.arm(own.failures)
  const nodes: ReadonlyArray<SafetyNode> = compiled.map(node => createSafetyNode(node, levels, platform, own, scanPeriod_s, tag => nodes.some(other => other.latch(tag)?.latched === true)))
  // ESD before PSD, so that a level an ESD node raises stands in the PSD node at the same instant.
  const order = [...nodes].sort((a, b) => Number(b.nodeId.includes('.ESD-')) - Number(a.nodeId.includes('.ESD-')))
  const latched = () => nodes.flatMap(node => node.latched())
  const levelTag = (tag: string) => levels.activates(tag).length > 0
  const refuse = (reasonId: 'higher-level-latched' | 'cause-active' | 'unknown-target', message: string): WriteResult => ({ ok: false, reasonId, message })
  const holding = (tag: string) => [...new Set(nodes.flatMap(node => node.holding(tag)))]
  const shutdown: ShutdownCommands = {
    has: tag => (nodes.some(node => node.resettable(tag) || node.latch(tag) !== undefined) ? 'latch' : nodes.some(node => node.buttons.includes(tag)) ? 'button' : undefined),
    // Top down, one at a time, and only once every cause is gone. A reset of a bit that isn't latched does nothing.
    mayReset: tag => {
      if (!nodes.some(node => node.resettable(tag))) return refuse('unknown-target', `${tag} follows its level; reset that`)
      const above = latched().filter(l => l.kind === 'LB' && l.tag !== tag && (isBlowdownLb(tag) ? /\.LB\.(APS|ESD)$/.test(l.tag) : tag.includes('.LB.') ? levels.activates(l.tag).includes(tag) : levelTag(l.tag) && nodes.some(node => node.elementsOf(tag).some(e => holding(e).includes(l.tag)))))
      if (above.length > 0) return refuse('higher-level-latched', `${tag}: ${above.map(l => l.tag).join(', ')} is latched above it; reset that first`)
      const active = nodes.flatMap(node => node.activeCauses(tag))
      return active.length === 0 ? { ok: true } : refuse('cause-active', `${tag}: ${active.join(', ')} still true, or one of its readings is out`)
    },
    reset: tag => { for (const node of nodes) node.reset(tag) },
    press: (hsTag, at_s) => { for (const node of nodes) node.press(hsTag, at_s) },
    latched,
  }
  return {
    shutdown,
    scan: t_s => {
      const k = scanIndex(t_s, scanPeriod_s)
      if (k !== last + 1) unsupported('code-logic', `safety-node.ts: a scan at ${t_s} s after scan ${last} (consecutive grid instants only)`)
      last = k
      order.forEach((node, i) => node.scan(t_s, order.slice(0, i).flatMap(before => before.latched())))
    },
    limits: () => compiled.flatMap(node => node.rows.flatMap(({ binding }) => (binding.kind === 'indication' ? [{ variableId: binding.variableId, limit: binding.limit_si }] : []))),
    records: () => nodes.map(node => node.record()),
    holding,
    cause: causeId => nodes.some(node => node.cause(causeId)),
    latch: tag => nodes.map(node => node.latch(tag)).find(record => record !== undefined),
    saveState: () => ({ last, nodes: nodes.map(node => node.saveState()) }),
    loadState: s => { last = s.last; nodes.forEach((node, k) => node.loadState(s.nodes[k]!)) },
  }
}

/** The end-state items a boundary-limited row leaves unmeasured (D2-63: the 20VA002 PAHH under `MP p held (W2-23)`):
 * each expected must-not-latch bit the row would latch. Reported with the row's label, never counted as passed. */
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
export const boundaryLimitedItems = (records: ReadonlyArray<SafetyNodeRecord>, expected: ExpectedEndState) =>
  records.flatMap(record => record.notEvaluated.flatMap(({ causeId, label, limits }) => (limits ?? []).filter(tag => expected.lbMustNotLatch.includes(tag)).map(tag => ({ item: 'lbMustNotLatch' as const, tag, causeId, label }))))
