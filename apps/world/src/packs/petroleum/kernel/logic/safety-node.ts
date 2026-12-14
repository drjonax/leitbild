// The S2 safety node (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; plan-RC-53, plan-RC-14, REL
// plan-rc53-rc13-rc14: safety-node.ts 240). One instance per compiled logic node (ce.ts): OP01.S.NODE.PSD-1 (S1 rows,
// the S2 hub-inlet rows, the HIPPS row with the Q-LOGIC warning, D2-06) and OP01.CG.NODE.PSD-1 (the CG rows and the
// hub-to-wellhead row behind its failed received input); the ESD nodes compile as data. Scan per OE E-3 on the grid of
// op01-icss#safetyNodeScanPeriod_s (Carl-Gustaf too: the reference's same-source term, W2-04), in the order of the
// platform's icss block. Within a node's scan: rows read this scan's indications and pushbuttons, and the previous
// scan's derived statuses and received levels; SB and LB bits latch with their first-out; levels.ts activates included
// LBs; level rows then demand their elements. Every demand computed at scan k is released at scan k + 1 (outputs held
// to the next scan), so a latch at t_k moves its element from t_k + one scan. No reset, no diagnostics, no voting
// beyond the compiled rows. T90 is not modelled (truth sampled at the scan, logged). The cross-platform leaf is parked
// (D2-61): a received input exists only stuck at no demand by the injected undetected failure; a healthy link refuses.
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01IcssCg } from '../../blocks/op01-icss-cg.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01ShutdownLevels } from '../../blocks/op01-shutdown-levels.ts'
import { op01ShutdownLevelsCg } from '../../blocks/op01-shutdown-levels-cg.ts'
import { unsupported } from '../unsupported.ts'
import { ceRowsOf, compileNode, rowTripped, s2BindingOf, type CompiledNode, type CompiledRow, type LogicNodeId, type NotEvaluatedLabel } from './ce.ts'
import { levelHierarchy, type FinalElementRecord, type LatchRecord, type LevelHierarchy, type LevelRow, type PlatformTemplate } from './levels.ts'
import type { Measurement } from '../measurement/measurement.ts'
import type { SignalFailure } from '../measurement/injection.ts'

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

/** What a case arms at t = 0⁺ (after the start; before it no safety node scans): the nodes to compile and scan, the
 * transmitter failures, the received-input failures and the pushbutton presses. */
export interface SafetyArming {
  readonly nodes: ReadonlyArray<LogicNodeId>
  readonly failures: ReadonlyArray<SignalFailure>
  readonly received: ReadonlyArray<ReceivedInputFailure>
  readonly commands: ReadonlyArray<CommandEvent>
}

/** A platform's final elements as the node sees them: the tags it models (on-off valves, the heater), the demand,
 * applied at the release instant, and the derived terminals (`<tag>.BCL`) at the last scan. A demanded tag the
 * platform does not model is recorded by the node as `logic-only` (labelled), never refused. */
export interface FinalElementPort {
  readonly models: (tag: string) => boolean
  readonly demand: (tag: string, action: 'close' | 'trip', at_s: number) => void
  readonly status: (terminal: string) => boolean
  readonly records: () => ReadonlyArray<FinalElementRecord>
}

/** A node's record for the case measures and the receipt. `warnings`: the HIPPS row (D2-06), logged, never counted. */
export interface SafetyNodeRecord {
  readonly nodeId: LogicNodeId
  readonly scanPeriod_s: number
  readonly latches: ReadonlyArray<LatchRecord>
  readonly finalElements: ReadonlyArray<FinalElementRecord>
  readonly notEvaluated: ReadonlyArray<{ readonly causeId: string; readonly label: NotEvaluatedLabel; readonly reason: string }>
  readonly warnings: ReadonlyArray<{ readonly causeId: string; readonly label: 'Q-LOGIC (D2-06)'; readonly tripped: boolean; readonly at_s?: number | undefined }>
  readonly received: ReadonlyArray<ReceivedInputFailure>
}

/** One compiled node: `scan` at a scan instant (after the platform's measurement sample), then `release` at the next. */
export interface SafetyNode {
  readonly nodeId: LogicNodeId
  readonly scan: (t_s: number) => void
  readonly record: () => SafetyNodeRecord
}

/** A platform's armed nodes in its icss block's `logicNodes` order; `scan` runs release (the previous scan's demands),
 * then each node. The platform's scan calls it between the measurement sample and the queued writes. */
export interface PlatformSafety { readonly scan: (t_s: number) => void; readonly records: () => ReadonlyArray<SafetyNodeRecord> }

/** The safety scan period (op01-icss#safetyNodeScanPeriod_s), refused unless it equals the field's scan period. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const safetyScanPeriod = (fieldScanPeriod_s: number): number => {
  const period = op01Icss.get('safetyNodeScanPeriod_s')
  if (period !== fieldScanPeriod_s) return unsupported('code-safety-node', `a safety scan of ${period} s on a field scanning at ${fieldScanPeriod_s} s`)
  return period
}

/** Per-well `{nn}` tags expanded over RF-1's producers (op01-cg-wells#producerTagRule; RC-50 holds the same count). */
const expand = (tag: string): ReadonlyArray<string> => !tag.includes('{nn}') ? [tag]
  : Array.from({ length: op01Rf1S2.get('carlGustafInstance').parameters.producers_count }, (_, i) => tag.replace('{nn}', String(i + 1).padStart(2, '0')))
const demandable = (action: string): action is 'close' | 'trip' => action === 'close' || action === 'trip'

/** A node over its compiled rows, its platform's levels and final elements; reads indications from `measurement`. */
// spec: safety/cause-and-effect.md#the-s2-matrix
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
// spec: safety/sif-register.md#inlet-train-sifs-s2
// spec: safety/sif-register.md#response-time-against-process-safety-time
export const createSafetyNode = (node: CompiledNode, levels: LevelHierarchy, elements: FinalElementPort, measurement: Measurement, arming: SafetyArming, scanPeriod_s: number): SafetyNode => {
  const latches = new Map<string, LatchRecord>()
  const pending: Array<{ tag: string; action: string }> = []
  const demanded = new Map<string, FinalElementRecord | undefined>()
  const warnings = new Map<string, { causeId: string; label: 'Q-LOGIC (D2-06)'; tripped: boolean; at_s?: number }>()
  const ownLbs = new Set(node.rows.flatMap(({ row }) => [...row.effects.filter(e => e.scdTemplate === 'LB').map(e => e.scdTag), ...(row.initiatorType === 'shutdown-level' ? [row.initiatorTag] : [])]))
  const statusTerminals = node.rows.flatMap(({ binding }) => binding.kind === 'status' ? [binding.terminal] : [])
  let previousStatus = new Map(statusTerminals.map(terminal => [terminal, elements.status(terminal)]))
  const pressedTags = new Map(node.rows.filter(({ binding }) => binding.kind === 'pushbutton').map(({ row }) => [row.causeId, row.initiatorTag]))
  const presses = arming.commands.filter(command => pressedTags.has(command.causeId)).map(command => ({ ...command, read: false }))
  for (const { row, warning } of node.rows) if (warning !== undefined) warnings.set(row.causeId, { causeId: row.causeId, label: warning, tripped: false })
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
    scan: t_s => {
      for (const { tag, action } of pending.splice(0)) {
        if (elements.models(tag) && demandable(action)) elements.demand(tag, action, t_s)
        else if (elements.models(tag)) unsupported('code-safety-node', `the ${action} of ${tag} on a modelled element`)
        else demanded.set(tag, { tag, action: action as FinalElementRecord['action'], commanded_s: t_s, element: 'logic-only', label: 'final element at F0 (logic only)' })
      }
      const pressed = new Set(presses.filter(press => !press.read && press.at_s <= t_s).map(press => { press.read = true; return pressedTags.get(press.causeId)! }))
      const levelLatched = (lbTag: string) => latches.get(lbTag)?.latched === true
      const read = { indication: (tag: string) => measurement.read(tag).value, pushbutton: (tag: string) => pressed.has(tag), previousStatus: (terminal: string) => previousStatus.get(terminal)!, levelLatched }
      const causes = node.rows.filter(row => row.binding.kind !== 'level' && rowTripped(row, read))
      for (const row of causes.filter(row => row.warning !== undefined)) { const w = warnings.get(row.row.causeId)!; if (!w.tripped) warnings.set(w.causeId, { ...w, tripped: true, at_s: t_s }) }
      fire(causes.filter(row => row.warning === undefined), t_s)
      for (const lb of [...latches.values()].filter(record => record.kind === 'LB' && record.latched)) for (const included of levels.activates(lb.tag)) {
        if (!ownLbs.has(included)) unsupported('code-safety-node', `${lb.tag} activating ${included} in another node (no S2 case raises ESD or APS)`)
        latch(included, 'LB', t_s, lb.firstOut, lb.tag)
      }
      fire(node.rows.filter(row => row.binding.kind === 'level' && rowTripped(row, read)), t_s)
      previousStatus = new Map(statusTerminals.map(terminal => [terminal, elements.status(terminal)]))
    },
    record: () => {
      const modelled = elements.records()
      return {
        nodeId: node.nodeId,
        scanPeriod_s,
        latches: [...latches.values()],
        finalElements: [...demanded].flatMap(([tag, own]) => own !== undefined ? [own] : modelled.filter(record => record.tag === tag)),
        notEvaluated: node.rows.flatMap(({ row, binding }) => binding.kind === 'not-evaluated' ? [{ causeId: row.causeId, label: binding.label, reason: binding.reason }] : []),
        warnings: [...warnings.values()],
        received: arming.received.filter(failure => failure.nodeId === node.nodeId),
      }
    },
  }
}

/** The platform's armed nodes (those of `arming.nodes` on `template`), compiled with ce.ts, in icss order. A received
 * input without its injected failure refuses: `unsupported('the cross-platform leaf (parked, D2-61)')`. A command
 * naming no pushbutton row of an armed node refuses. `measurement` is the platform's, failures applied (injection.ts). */
// spec: safety/cause-and-effect.md#the-s2-matrix
// spec: safety/cross-platform-shutdown.md#hub-to-wellhead-production-continuity
// spec: safety/cross-platform-shutdown.md#link-loss-signal-failure-and-reset
export const createPlatformSafety = (template: PlatformTemplate, arming: SafetyArming, elements: FinalElementPort, measurement: Measurement, fieldScanPeriod_s: number): PlatformSafety => {
  const scanPeriod_s = safetyScanPeriod(fieldScanPeriod_s)
  const silvia = template === 'silvia'
  const order = ((silvia ? op01Icss.get('logicNodes') : op01IcssCg.get('logicNodes')) as ReadonlyArray<{ readonly nodeId: string }>).map(node => node.nodeId)
  const levels = levelHierarchy(template, (silvia ? op01ShutdownLevels.get('levels') : op01ShutdownLevelsCg.get('levels')) as unknown as ReadonlyArray<LevelRow>)
  const compiled = order.filter((id): id is LogicNodeId => arming.nodes.includes(id as LogicNodeId)).map(id => compileNode(id, ceRowsOf(id), s2BindingOf))
  for (const { nodeId, rows } of compiled) for (const { row, binding } of rows) {
    if (binding.kind === 'received' && !arming.received.some(failure => failure.nodeId === nodeId && failure.lbTag === binding.lbTag && failure.failureId === binding.failureId && failure.from_s <= 0)) {
      unsupported('the cross-platform leaf (parked, D2-61)', `the healthy received input ${row.causeId}`)
    }
  }
  const allRows = arming.nodes.flatMap(id => ceRowsOf(id))
  for (const { causeId } of arming.commands) {
    const row = allRows.find(item => item.causeId === causeId && item.initiatorType === 'pushbutton')
    if (row === undefined) unsupported('code-safety-node', `the command ${causeId}: no pushbutton row on an armed node`)
  }
  const nodes = compiled.map(node => createSafetyNode(node, levels, elements, measurement, arming, scanPeriod_s))
  return { scan: t_s => { for (const node of nodes) node.scan(t_s) }, records: () => nodes.map(node => node.record()) }
}
