// Cause and effect rows compiled per logic node (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`;
// plan-RC-53 and plan-RC-14 as narrowed by REL plan-rc53-rc13-rc14). One generic compile of the rows whose `logicNode`
// names the node: op01-ce (S1, same row shape), op01-ce-s2, and op01-ce-cross (the hub-to-wellhead row, compiled as
// data; its leaf is parked, D2-61). No row-specific code. Every row gets an input binding or an explicit
// not-evaluated record with its reason: a row is never dropped silently.
import { unsupported } from '../unsupported.ts'

/** The logic nodes compiled in S2 (op01-icss#logicNodes, op01-icss-cg#logicNodes). ESD nodes compile as data: their
 * rows are pushbuttons not operated in any S2 case, so their LBs and ES SBs cannot latch (RC-14's must-not-latch). */
export type LogicNodeId = 'OP01.S.NODE.PSD-1' | 'OP01.S.NODE.ESD-1' | 'OP01.CG.NODE.PSD-1' | 'OP01.CG.NODE.ESD-1'

/** A C&E effect as the blocks carry it. LB and SB effects latch a bit keyed by `scdTag`; SBV/SBE (terminal LSL) and
 * SB (terminal X) effects also demand their final element. */
export interface CeEffect { readonly finalElementTag: string; readonly scdTag: string; readonly scdTemplate: string; readonly terminal: string; readonly action: string }

/** A C&E row of op01-ce, op01-ce-s2 or op01-ce-cross (one shape; `linkRef`, `pushbuttonHold` where present). */
export interface CeRow {
  readonly causeId: string
  readonly template: string
  readonly initiatorTag: string
  readonly initiatorType: string
  readonly logicNode: string
  readonly condition?: string | undefined
  readonly limit?: string | undefined
  readonly voting?: string | undefined
  readonly shutdownLevel?: string | undefined
  readonly effects: ReadonlyArray<CeEffect>
  readonly linkRef?: string | undefined
  readonly pushbuttonHold?: string | undefined
}

/** Trip direction of a transmitter row: high conditions trip at value ≥ limit, low at value ≤ limit. */
export type TripCondition = 'PAHH' | 'PALL' | 'LAHH' | 'LALL' | 'TAHH'

/** How a row's initiator is read at a scan.
 * - `indication`: a transmitter, the measurement's held indication this scan (with any injected failure, injection.ts);
 *   voting other than 1oo1 is evaluated on the one bound indication (channels identical, no channel faults), labelled.
 * - `pushbutton`: true at the scans the case's command events name (momentary: the one scan), else not operated.
 * - `status`: a derived terminal (`<tag>.BCL`, an on-off valve's closed switch), read from the previous scan.
 * - `level`: a shutdown-level row: the LB's state latched this scan (levels.ts propagates inclusion first).
 * - `received`: a remote level over a link; in S2 only with an injected undetected failure (stuck at no demand).
 * - `not-evaluated`: the row is kept as data and can never fire; its reason and label go to the receipt. */
export type InitiatorBinding =
  | { readonly kind: 'indication'; readonly tag: string; readonly condition: TripCondition; readonly limit_si: number; readonly label?: 'MooN on one indication (no channel faults)' | undefined }
  | { readonly kind: 'pushbutton'; readonly tag: string }
  | { readonly kind: 'status'; readonly terminal: string }
  | { readonly kind: 'level'; readonly lbTag: string }
  | { readonly kind: 'received'; readonly lbTag: string; readonly failureId: 'hub-to-cg-shutdown-signal-failed' }
  | { readonly kind: 'not-evaluated'; readonly reason: string; readonly label: NotEvaluatedLabel }

/** The fixed labels of rows that cannot fire in S2. */
export type NotEvaluatedLabel =
  | 'F0 initiator not evaluated (Q2)'
  | 'equipment-fault initiator not modelled (Q2)'
  | 'heater element TSHH not evaluated (REL plan-rc53)'

/** A compiled row: its binding and the effects it drives. `warning` marks the HIPPS row (D2-06): never credited. */
export interface CompiledRow { readonly row: CeRow; readonly binding: InitiatorBinding; readonly warning?: 'Q-LOGIC (D2-06)' | undefined }

/** The rows of one node in matrix order (op01-ce rows first, then op01-ce-s2, then op01-ce-cross). */
export interface CompiledNode { readonly nodeId: LogicNodeId; readonly rows: ReadonlyArray<CompiledRow> }

/** Resolves a row's binding: the case supplies what its platform models (bound tags, F0 volumes, valve terminals). */
export type BindingResolver = (row: CeRow) => InitiatorBinding

/** The rows whose `logicNode` names `nodeId`, from the three C&E blocks (codegen adds op01-ce and op01-icss-cg). */
// spec: safety/cause-and-effect.md#the-s2-matrix
// spec: safety/cause-and-effect.md#the-matrix
export const ceRowsOf = (nodeId: LogicNodeId): ReadonlyArray<CeRow> => unsupported('code-ce', `the C&E rows of ${nodeId}`)

/** Compile a node: each row through `resolve`; refused (`unsupported`) if a row's effect template or terminal is not
 * LB/SB/SBV/SBE with X/LSL, or a transmitter row has no `condition` and `limit` it can read. */
// spec: safety/cause-and-effect.md#how-the-s2-rows-are-built
// spec: safety/cause-and-effect.md#how-the-matrix-is-built
export const compileNode = (nodeId: LogicNodeId, rows: ReadonlyArray<CeRow>, resolve: BindingResolver): CompiledNode => unsupported('code-ce', `the compile of ${nodeId} (${rows.length} rows, ${typeof resolve})`)

/** Whether a row's initiator is in its trip state at this scan (binding evaluated; `not-evaluated` is false). */
// spec: safety/cause-and-effect.md#how-the-s2-rows-are-built
export const rowTripped = (row: CompiledRow, read: RowInputs): boolean => unsupported('code-ce', `the evaluation of ${row.row.causeId} (${typeof read})`)

/** What a row evaluation reads at a scan (supplied by the safety node). */
export interface RowInputs {
  readonly indication: (tag: string) => number
  readonly pushbutton: (tag: string) => boolean
  readonly previousStatus: (terminal: string) => boolean
  readonly levelLatched: (lbTag: string) => boolean
}

