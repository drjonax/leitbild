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
import { unsupported } from '../unsupported.ts'
import type { CompiledNode, LogicNodeId, NotEvaluatedLabel } from './ce.ts'
import type { FinalElementRecord, LatchRecord, LevelHierarchy, PlatformTemplate } from './levels.ts'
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
export const safetyScanPeriod = (fieldScanPeriod_s: number): number => unsupported('code-safety-node', `the safety scan period against ${fieldScanPeriod_s} s`)

/** A node over its compiled rows, its platform's levels and final elements; reads indications from `measurement`. */
// spec: safety/cause-and-effect.md#the-s2-matrix
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
// spec: safety/sif-register.md#inlet-train-sifs-s2
// spec: safety/sif-register.md#response-time-against-process-safety-time
export const createSafetyNode = (node: CompiledNode, levels: LevelHierarchy, elements: FinalElementPort, measurement: Measurement, arming: SafetyArming, scanPeriod_s: number): SafetyNode =>
  unsupported('code-safety-node', `the node ${node.nodeId} (${typeof levels}, ${typeof elements}, ${typeof measurement}, ${arming.nodes.length} armed, ${scanPeriod_s} s)`)

/** The platform's armed nodes (those of `arming.nodes` on `template`), compiled with ce.ts, in icss order. A received
 * input without its injected failure refuses: `unsupported('the cross-platform leaf (parked, D2-61)')`. */
// spec: safety/cause-and-effect.md#the-s2-matrix
// spec: safety/cross-platform-shutdown.md#hub-to-wellhead-production-continuity
// spec: safety/cross-platform-shutdown.md#link-loss-signal-failure-and-reset
export const createPlatformSafety = (template: PlatformTemplate, arming: SafetyArming, elements: FinalElementPort, measurement: Measurement, fieldScanPeriod_s: number): PlatformSafety =>
  unsupported('code-safety-node', `the ${template} safety nodes (${arming.nodes.join(', ')}; ${typeof elements}, ${typeof measurement}, ${fieldScanPeriod_s} s)`)
