// Cause and effect rows compiled per logic node (IC; interface by SE, unit `interfaces-rc53`; plan-RC-53, plan-RC-14,
// REL plan-rc53-rc13-rc14 and logic-rc53). One generic compile of the rows whose `logicNode` names the node: op01-ce
// (S1, same row shape), op01-ce-s2 and op01-ce-cross (compiled as data; its leaf is parked, D2-61). No row-specific
// code. Every row gets an input binding or an explicit not-evaluated record with its reason, never dropped silently.
import { one } from '../../blocks/reader.ts'
import { op01Ce } from '../../blocks/op01-ce.ts'
import { op01CeCross } from '../../blocks/op01-ce-cross.ts'
import { op01CeS2 } from '../../blocks/op01-ce-s2.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { unsupported } from '../unsupported.ts'
import { tripBindable, tripBindingOf } from '../measurement/injection.ts'
import type { VariableId } from '../measurement/measurement.ts'

/** The logic nodes compiled in S2 (op01-icss#logicNodes, op01-icss-cg#logicNodes). ESD nodes compile as data: their
 * rows are pushbuttons not operated in any S2 case, so their LBs and ES SBs cannot latch (RC-14's must-not-latch). */
export type LogicNodeId = 'OP01.S.NODE.PSD-1' | 'OP01.S.NODE.HIPPS-1' | 'OP01.S.NODE.ESD-1' | 'OP01.CG.NODE.PSD-1' | 'OP01.CG.NODE.ESD-1'

/** A C&E effect as the blocks carry it. LB and SB effects latch a bit keyed by `scdTag`; SBV/SBE (terminal LSL) and
 * SB (terminal X) effects also demand their final element. */
export interface CeEffect {
  readonly finalElementTag: string
  readonly scdTag: string
  readonly scdTemplate: string
  readonly terminal: string
  readonly action: string
}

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
 * - `indication`: the held indication of `tag` (on `variableId`) this scan, failures applied (injection.ts); voting
 *   other than 1oo1 is evaluated on the one bound indication, labelled.
 * - `pushbutton`: true at the scans the case's command events name (momentary: the one scan), else not operated.
 * - `status`: a derived terminal (`<tag>.BCL`, an on-off valve's closed switch), read from the previous scan.
 * - `level`: a shutdown-level row: the LB's state latched this scan (levels.ts propagates inclusion first).
 * - `received`: a remote level over a link; with an injected undetected failure it is stuck at no demand.
 * - `not-evaluated`: kept as data, never fires; reason and label go to the receipt. `boundaryLimited`: its variable is
 *   held at a boundary (D2-08); its end-state items are reported with the label, never counted as passed (D2-63). */
export type InitiatorBinding =
  | { readonly kind: 'indication'; readonly tag: string; readonly variableId: VariableId; readonly condition: TripCondition; readonly limit_si: number; readonly label?: 'MooN on one indication (no channel faults)' | undefined }
  | { readonly kind: 'pushbutton'; readonly tag: string }
  | { readonly kind: 'status'; readonly terminal: string }
  | { readonly kind: 'level'; readonly lbTag: string }
  | { readonly kind: 'received'; readonly lbTag: string; readonly failureId: 'hub-to-cg-shutdown-signal-failed' }
  | { readonly kind: 'not-evaluated'; readonly reason: string; readonly label: NotEvaluatedLabel; readonly boundaryLimited?: true | undefined }

/** The fixed labels of rows that cannot fire in S2. */
export type NotEvaluatedLabel =
  | 'F0 initiator not evaluated (Q2)'
  | 'equipment-fault initiator not modelled (Q2)'
  | 'heater element TSHH not evaluated (REL plan-rc53)'
  | 'MP p held (W2-23)'

/** A compiled row: its binding and the effects it drives. `warning` marks the HIPPS row (D2-06): never credited. */
export interface CompiledRow { readonly row: CeRow; readonly binding: InitiatorBinding; readonly warning?: 'Q-LOGIC (D2-06)' | undefined }

/** The rows of one node in matrix order (op01-ce rows first, then op01-ce-s2, then op01-ce-cross). */
export interface CompiledNode { readonly nodeId: LogicNodeId; readonly rows: ReadonlyArray<CompiledRow> }

/** What the part computes (D2-63): whether its truth carries a variable (else the row is F0), and whether it holds the
 * MP pressure at its set point (D2-40, `mpPressureHeld`). Supplied by the part at arm. */
export interface PartFidelity { readonly computes: (variableId: VariableId) => boolean; readonly mpPressureHeld: boolean }

/** Resolves a row's binding (`s2BindingOf(fidelity)` is the S2 rule; a test may supply its own). */
export type BindingResolver = (row: CeRow) => InitiatorBinding

const ceBlocks = [op01Ce.get('causes'), op01CeS2.get('causes'), op01CeCross.get('causes')] as unknown as ReadonlyArray<ReadonlyArray<CeRow>>
const nodeOf = (row: CeRow): string | undefined => /\[nodeId=([^\]]+)\]$/.exec(row.logicNode)?.[1]
const effectTemplates = new Set(['LB', 'SB', 'SBV', 'SBE', 'KB'])
const effectTerminals = new Set(['X', 'LSL', 'LSH'])
const tripConditions = new Set<string>(['PAHH', 'PALL', 'LAHH', 'LALL', 'TAHH'])
const vesselKey = /^(op01-s-hub-inlet|op01-s-mp-separator)#(\w+_m)$/
const stackS2Key = /^op01-design-basis-s2#pressureStacksS2\[volumeId=([^\]]+)\]\.(\w+_Pa)$/
const stackS1Key = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\./

/** The value a bound row's `limit` names (op01-s-hub-inlet, op01-s-mp-separator, op01-design-basis-s2's S2 stacks). */
const limitValue = (limit: string): number => {
  const vessel = vesselKey.exec(limit)
  const stack = stackS2Key.exec(limit)
  const stacks = op01DesignBasisS2.get('pressureStacksS2') as ReadonlyArray<Readonly<Record<string, unknown>>>
  const block = vessel?.[1] === 'op01-s-mp-separator' ? op01SMpSeparator : op01SHubInlet
  const value = vessel !== null ? block.require(vessel[2] as never, limit) : stack !== null ? one(stacks, item => item.volumeId === stack[1], `pressure stack ${stack[1]}`)[stack[2]!] : undefined
  return typeof value === 'number' ? value : unsupported('code-logic', `ce.ts: the limit ${limit} (absent or not a number)`)
}

/** The rows whose `logicNode` names `nodeId`, from the three C&E blocks, in matrix order. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
// spec: safety/cause-and-effect.md#the-matrix
export const ceRowsOf = (nodeId: LogicNodeId): ReadonlyArray<CeRow> =>
  ceBlocks.flat().filter(row => nodeOf(row) === nodeId)
/** The row of a cause, from the same three blocks. */
// spec: safety/cause-and-effect.md#the-matrix
export const ceRowOf = (causeId: string): CeRow => one(ceBlocks.flat(), row => row.causeId === causeId, `C&E cause ${causeId}`)

/** The S2 binding rule over a part's fidelity: a transmitter row reads its indication when its limit key binds a
 * variable the part's truth carries (MooN on the one indication, labelled), else it is F0; the MP PAHH under held MP p
 * is `MP p held (W2-23)`, boundary-limited (refused with MP p live: CR-43); equipment faults and the heater element
 * temperature are not evaluated (Q2, REL plan-rc53); pushbuttons, `.BCL` statuses, levels and the received hub level as
 * their kinds. Any other initiator is refused. */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const s2BindingOf = (fidelity: PartFidelity): BindingResolver => row => {
  const { initiatorType: type, initiatorTag: tag, condition, limit } = row
  if (type === 'pushbutton') return { kind: 'pushbutton', tag }
  if (type === 'shutdown-level') return { kind: 'level', lbTag: tag }
  if (type === 'remote-level') return { kind: 'received', lbTag: tag, failureId: 'hub-to-cg-shutdown-signal-failed' }
  if (type === 'derived' && tag.endsWith('.BCL')) return { kind: 'status', terminal: tag }
  if (type === 'equipment-fault') return { kind: 'not-evaluated', reason: `${tag}: an equipment fault, not modelled`, label: 'equipment-fault initiator not modelled (Q2)' }
  if (type !== 'transmitter-trip' || condition === undefined || limit === undefined || !tripConditions.has(condition)) {
    return unsupported('code-logic', `ce.ts: the initiator of ${row.causeId} (${type}, ${condition ?? 'no condition'}, ${limit ?? 'no limit'})`)
  }
  if (condition === 'TAHH' && limit.startsWith('op01-s-hub-inlet#')) return { kind: 'not-evaluated', reason: `${tag}: no element temperature is computed (PH flash parked)`, label: 'heater element TSHH not evaluated (REL plan-rc53)' }
  if (stackS1Key.exec(limit)?.[1] === op01SMpSeparator.get('vesselTag')) {
    if (!fidelity.mpPressureHeld) return unsupported('code-logic', `ce.ts: ${row.causeId} with MP p live (the binding waits on CR-43)`)
    return { kind: 'not-evaluated', reason: `${limit}: MP p held at its set point (D2-40)`, label: 'MP p held (W2-23)', boundaryLimited: true }
  }
  const variableId = tripBindable(limit) ? tripBindingOf(tag, limit).variableId : undefined
  if (variableId === undefined || !fidelity.computes(variableId)) return { kind: 'not-evaluated', reason: `${limit}: ${variableId ?? 'no variable'} not in the part's truth (F0)`, label: 'F0 initiator not evaluated (Q2)' }
  const label = row.voting === '1oo1' ? undefined : 'MooN on one indication (no channel faults)' as const
  return { kind: 'indication', tag, variableId, condition: condition as TripCondition, limit_si: limitValue(limit), label }
}

/** Compile a node: each row through `resolve`; refused (`unsupported`) if a row is on another node, or an effect's
 * template or terminal is not one the armed nodes' rows use (KB: lb-USD-23KA001's abort-sequence; LSH: ESD-1's
 * lb-BD-fa-* opens, compiled as data). A MooN indication carries the Q-LOGIC warning, but not on the HIPPS's own node: its row acts. */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
// spec: safety/cause-and-effect.md#how-the-matrix-is-built
export const compileNode = (nodeId: LogicNodeId, rows: ReadonlyArray<CeRow>, resolve: BindingResolver): CompiledNode => ({
  nodeId,
  rows: rows.map(row => {
    if (nodeOf(row) !== nodeId) return unsupported('code-logic', `ce.ts: ${row.causeId} on ${row.logicNode} in the compile of ${nodeId}`)
    const bad = row.effects.find(effect => !effectTemplates.has(effect.scdTemplate) || !effectTerminals.has(effect.terminal))
    if (bad !== undefined) return unsupported('code-logic', `ce.ts: the effect ${bad.scdTemplate} ${bad.terminal} on ${bad.finalElementTag} of ${row.causeId}`)
    const binding = resolve(row)
    return { row, binding, ...(binding.kind === 'indication' && binding.label !== undefined && nodeId !== 'OP01.S.NODE.HIPPS-1' ? { warning: 'Q-LOGIC (D2-06)' as const } : {}) }
  }),
})

/** A trip condition met: high conditions at value ≥ limit, low at value ≤ limit (shared with rc53's detection, SL-08). */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const conditionMet = (condition: TripCondition, value: number, limit: number): boolean =>
  condition.endsWith('HH') ? value >= limit : value <= limit

/** Whether a row's initiator is in its trip state at this scan (`conditionMet` on an indication). `not-evaluated`
 * never fires. */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const rowTripped = (row: CompiledRow, read: RowInputs): boolean => {
  const binding = row.binding
  switch (binding.kind) {
    case 'indication': return conditionMet(binding.condition, read.indication(binding.tag), binding.limit_si)
    case 'pushbutton': return read.pushbutton(binding.tag)
    case 'status': return read.previousStatus(binding.terminal)
    case 'level': return read.levelLatched(binding.lbTag)
    case 'received': return read.received?.(binding.lbTag) === true
    case 'not-evaluated': return false
  }
}

/** What a row evaluation reads at a scan (supplied by the safety node). */
export interface RowInputs {
  readonly indication: (tag: string) => number
  readonly pushbutton: (tag: string) => boolean
  readonly previousStatus: (terminal: string) => boolean
  readonly levelLatched: (lbTag: string) => boolean
  /** An LB of the other platform, as its link carries it; absent: no demand arrives. */
  readonly received?: ((lbTag: string) => boolean) | undefined
}
