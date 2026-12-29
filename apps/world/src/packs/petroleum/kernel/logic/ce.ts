// Cause and effect rows compiled per logic node (IC; interface by SE, unit `interfaces-rc53`; plan-RC-53, plan-RC-14,
// REL plan-rc53-rc13-rc14 and logic-rc53). One generic compile of the rows whose `logicNode` names the node: op01-ce
// (S1, same row shape), op01-ce-s2, op01-ce-cross (compiled as data; its leaf is parked, D2-61) and the rows of op01-ce-s5
// that the cases of group 1 need (`s5Causes`), and one of op01-ce-s6b. No row-specific code. Every row gets an input binding or an explicit not-evaluated record with its reason, never dropped silently.
import { one } from '../../blocks/reader.ts'
import { op01Ce } from '../../blocks/op01-ce.ts'
import { op01CeCross } from '../../blocks/op01-ce-cross.ts'
import { op01CeS2 } from '../../blocks/op01-ce-s2.ts'
import { op01CeS5 } from '../../blocks/op01-ce-s5.ts'
import { op01CeS6b } from '../../blocks/op01-ce-s6b.ts'
import { op01CgPower } from '../../blocks/op01-cg-power.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { referenceValue } from '../network/subsystem-f2-silvia-held.ts'
import { silviaOnOffTags } from '../equipment/on-off-valve.ts'
import { unsupported } from '../unsupported.ts'
import { tripBindable, tripBindingOf } from '../measurement/injection.ts'
import type { VariableId } from '../measurement/measurement.ts'
import { detectorGroup, type GivenSignals } from './given-signals.ts'
import { isBlowdownLb } from './levels.ts'
import { oneOut, otherReadingOf, readingsTrip, type OtherReading, type TripReading } from './trip-pairs.ts'

/** The logic nodes compiled in S2 (op01-icss#logicNodes, op01-icss-cg#logicNodes). ESD nodes compile as data: their
 * rows are pushbuttons not operated in any S2 case, so their LBs and ES SBs cannot latch (RC-14's must-not-latch). */
export type LogicNodeId = 'OP01.S.NODE.FG-1' | 'OP01.S.NODE.PSD-1' | 'OP01.S.NODE.HIPPS-1' | 'OP01.S.NODE.ESD-1' | 'OP01.CG.NODE.PSD-1' | 'OP01.CG.NODE.ESD-1'

/** A C&E effect as the blocks carry it. LB and SB effects latch a bit keyed by `scdTag`; SBV/SBE (terminal LSL) and
 * SB (terminal X) effects also demand their final element. */
export interface CeEffect {
  readonly finalElementTag: string
  readonly scdTag: string
  readonly scdTemplate: string
  readonly terminal: string
  readonly action: string
  readonly delay_s?: number | undefined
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
  readonly logic?: string | undefined
  readonly initiatorDelay_s?: number | undefined
}

/** Trip direction of a transmitter row: high conditions trip at value ≥ limit, low at value ≤ limit. */
export type TripCondition = 'PAHH' | 'PALL' | 'LAHH' | 'LALL' | 'TAHH'

/** How a row's initiator is read at a scan.
 * - `indication`: the held indication of `tag` (on `variableId`) this scan, failures applied (injection.ts); voting
 *   other than 1oo1 is evaluated on the one bound indication, labelled. `other`: the second reading of its pair
 *   (trip-pairs.ts), each with a vote of its own (1oo2).
 * - `pushbutton`: true at the scans the case's command events name (momentary: the one scan), else not operated.
 * - `status`: a derived terminal (`<tag>.BCL`, an on-off valve's closed switch), read from the previous scan.
 * - `level`: a shutdown-level row: the LB's state latched this scan (levels.ts propagates inclusion first).
 * - `received`: a remote level over a link; with an injected undetected failure it is stuck at no demand.
 * - `given`: the count of the status inputs `tags` that are on (given-signals.ts); an input that has failed counts as on.
 * - `vote`: the count of the group's healthy detectors at their set point; one that has failed never counts.
 * - `logic`: every term of the row's `logic` text holds.
 * - `not-evaluated`: kept as data, never fires; reason and label go to the receipt. `boundaryLimited`: its variable is
 *   held at a boundary (D2-08); its end-state items are reported with the label, never counted as passed (D2-63). */
export type InitiatorBinding =
  | { readonly kind: 'indication'; readonly tag: string; readonly variableId: VariableId; readonly condition: TripCondition; readonly limit_si: number; readonly other?: OtherReading | undefined; readonly label?: 'MooN on one indication (no channel faults)' | undefined }
  | { readonly kind: 'pushbutton'; readonly tag: string }
  | { readonly kind: 'status'; readonly terminal: string }
  | { readonly kind: 'level'; readonly lbTag: string }
  | { readonly kind: 'received'; readonly lbTag: string; readonly failureId: 'hub-to-cg-shutdown-signal-failed' }
  | { readonly kind: 'given'; readonly tags: ReadonlyArray<string>; readonly needed_count: number }
  | { readonly kind: 'vote'; readonly groupId: string; readonly needed_count: number }
  | { readonly kind: 'logic'; readonly terms: ReadonlyArray<LogicTerm> }
  | { readonly kind: 'not-evaluated'; readonly reason: string; readonly label: NotEvaluatedLabel; readonly boundaryLimited?: true | undefined }

/** One term of a derived row: a valve's closed switch (`<tag>.BCL`), an LB (`<tag>.Y`), or a status input, true or not. */
export interface LogicTerm { readonly tag: string; readonly is: 'switch' | 'latch' | 'given'; readonly holds: boolean }

/** The fixed labels of rows that cannot fire in S2. */
export type NotEvaluatedLabel =
  | 'F0 initiator not evaluated (Q2)'
  | 'equipment-fault initiator not modelled (Q2)'
  | 'heater element TSHH not evaluated (REL plan-rc53)'
  | 'MP p held (W2-23)'

/** A compiled row: its binding and the effects it drives. `warning` marks the HIPPS row (D2-06): never credited. `delay_s`:
 * how long the cause must have stood before the row acts, counted in simulated scans; 0 where the row states none. */
export interface CompiledRow { readonly row: CeRow; readonly binding: InitiatorBinding; readonly delay_s: number; readonly warning?: 'Q-LOGIC (D2-06)' | undefined }

/** The rows of one node in matrix order (op01-ce rows first, then op01-ce-s2, then op01-ce-cross). */
export interface CompiledNode { readonly nodeId: LogicNodeId; readonly rows: ReadonlyArray<CompiledRow> }

/** What the part computes (D2-63): whether its truth carries a variable (else the row is F0), and whether it holds the
 * MP pressure at its set point (D2-40, `mpPressureHeld`). `given`: its given signals and blowdown valves; absent, the rows on
 * them aren't evaluated. Supplied by the part at arm. */
export interface PartFidelity { readonly computes: (variableId: VariableId) => boolean; readonly mpPressureHeld: boolean; readonly given?: GivenSignals | undefined }

/** Resolves a row's binding (`s2BindingOf(fidelity)` is the S2 rule; a test may supply its own). */
export type BindingResolver = (row: CeRow) => InitiatorBinding

/** The causes of op01-ce-s5 that are in service: gas in the separation area, a blowdown valve that opens by itself, and
 * the loss of power on either platform. The other rows of that block act nowhere. */
const s5Causes = /^(fg-separation-gas-confirmed|.*-open-no-blowdown|shore-power-lost(-ESD(-ups)?)?|cg-cable-lost)$/
/** The ESD level's order to the second oil valves (op01-ce-s6b), without its two valves that are decided and not built. */
const secondOilValves = op01CeS6b.get('causes').filter(row => row.causeId === 'lb-ESD-second-oil-valves').map(row => ({ ...row, effects: row.effects.filter(e => silviaOnOffTags().includes(e.finalElementTag)) }))
const ceBlocks = [op01Ce.get('causes'), op01CeS2.get('causes'), op01CeS5.get('causes').filter(row => s5Causes.test(row.causeId)), op01CeCross.get('causes'), secondOilValves] as unknown as ReadonlyArray<ReadonlyArray<CeRow>>
const nodeOf = (row: CeRow): string | undefined => /\[nodeId=([^\]]+)\]$/.exec(row.logicNode)?.[1]
const effectTemplates = new Set(['LB', 'SB', 'SBV', 'SBE', 'KB'])
const effectTerminals = new Set(['X', 'LSL', 'LSH'])
const tripConditions = new Set<string>(['PAHH', 'PALL', 'LAHH', 'LALL', 'TAHH'])
const stackS1Key = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\./

/** The rows whose `logicNode` names `nodeId`, from the three C&E blocks, in matrix order. */
// spec: safety/cause-and-effect.md#the-carl-gustaf-and-hub-inlet-matrix
// spec: safety/cause-and-effect.md#the-matrix
export const ceRowsOf = (nodeId: LogicNodeId): ReadonlyArray<CeRow> =>
  ceBlocks.flat().filter(row => nodeOf(row) === nodeId)
/** The row of a cause, from the same three blocks. */
// spec: safety/cause-and-effect.md#the-matrix
export const ceRowOf = (causeId: string): CeRow => one(ceBlocks.flat(), row => row.causeId === causeId, `C&E cause ${causeId}`)

/** Whether the rows in service hold this cause, on an input that is given and not calculated. */
// spec: safety/cause-and-effect.md#what-the-s5-rows-hold
export const rowInService = (causeId: string): boolean => ceBlocks.flat().some(row => row.causeId === causeId && givenTypes.has(row.initiatorType))
const givenTypes: ReadonlySet<string> = new Set(['equipment-fault', 'detector', 'derived-logic'])

/** The status inputs and the detector groups that the rows in service read on a platform. */
// spec: safety/cause-and-effect.md#what-the-s5-rows-hold
export const givenInputsOf = (template: string): { readonly statuses: ReadonlyArray<string>; readonly groups: ReadonlyArray<{ readonly groupId: string; readonly tagPattern: string }> } => {
  const rows = ceBlocks.flat().filter(row => row.template === template)
  return {
    statuses: [...new Set(rows.flatMap(row => (row.initiatorType === 'equipment-fault' ? relaysOf(row) : row.initiatorType === 'derived-logic' ? termsOf(row).filter(t => t.is === 'given').map(t => t.tag) : [])))],
    groups: rows.filter(row => row.initiatorType === 'detector').map(row => ({ groupId: groupOf(row), tagPattern: row.initiatorTag })),
  }
}
const groupOf = (row: CeRow): string => /^fg-(.+)-confirmed$/.exec(row.causeId)?.[1] ?? unsupported('code-logic', `ce.ts: the detector group of ${row.causeId}`)
/** The inputs of an equipment-fault row: its own, or both relays where it votes (op01-cg-power). */
const relaysOf = (row: CeRow): ReadonlyArray<string> => (row.voting === '1oo1' ? [row.initiatorTag] : one(op01CgPower.get('supplyLossResponse') as ReadonlyArray<{ readonly detectionTagIds?: ReadonlyArray<string> | undefined }>, r => r.detectionTagIds?.includes(row.initiatorTag) === true, `op01-cg-power relays of ${row.causeId}`).detectionTagIds!)
/** M of a row's MooN. */
const needed = (row: CeRow): number => Number(/^(\d)oo[\dN]$/.exec(row.voting ?? '')?.[1] ?? unsupported('code-logic', `ce.ts: the voting ${row.voting ?? '(none)'} of ${row.causeId}`))
/** A derived row's `logic` text as its terms, joined by AND: `NOT <tag>`, `<tag> standing`, `<tag> not true`. The vent
 * request before a compressor start (`….holds`) is not built and never holds, so its term is left out: it is true. */
const termsOf = (row: CeRow): ReadonlyArray<LogicTerm> =>
  (row.logic ?? '').replace(/\([^)]*\)/g, '').replace(/, (?:after|for) delay_s\s*$/, '').split(' AND ').map(text => text.trim()).filter(text => !/^NOT \S+\.VRQ\.\S+\.holds$/.test(text)).map(text => {
    const [, not, tag, end] = /^(NOT )?(\S+?)( standing| not true)?$/.exec(text) ?? unsupported('a contract change', `ce.ts: the term "${text}" of ${row.causeId}`)
    const is = tag!.endsWith('.BCL') ? 'switch' : tag!.endsWith('.Y') && isBlowdownLb(tag!.slice(0, -2)) ? 'latch' : end !== undefined ? 'given' : unsupported('a contract change', `ce.ts: the term "${text}" of ${row.causeId}`) // xbuild:literal the length of '.Y'
    return { tag: is === 'latch' ? tag!.slice(0, -2) : tag!, is, holds: not === undefined && end !== ' not true' } // xbuild:literal as above
  })
/** How long a row's cause must stand: the row's own delay, its effects' one delay, or its detector group's. */
const delayOf = (row: CeRow): number => {
  const delays = [...new Set([...(row.initiatorDelay_s === undefined ? [] : [row.initiatorDelay_s]), ...row.effects.map(e => e.delay_s ?? 0).filter(d => d > 0), ...(row.initiatorType === 'detector' ? [detectorGroup(groupOf(row)).confirmDelay_s] : [])])]
  return delays.length > 1 ? unsupported('code-logic', `ce.ts: the ${delays.length} delays of ${row.causeId}`) : delays[0] ?? 0
}

const otherReading = ({ causeId, initiatorTag, condition = '' }: CeRow) => {
  const other = otherReadingOf(causeId, initiatorTag, condition.endsWith('HH'))
  return other === undefined ? {} : { other }
}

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
  if (fidelity.given !== undefined) {
    if (type === 'equipment-fault') return { kind: 'given', tags: relaysOf(row), needed_count: needed(row) }
    if (type === 'detector') return { kind: 'vote', groupId: groupOf(row), needed_count: needed(row) }
    if (type === 'derived-logic') return { kind: 'logic', terms: termsOf(row) }
  }
  if (type === 'equipment-fault' || type === 'detector' || type === 'derived-logic') return { kind: 'not-evaluated', reason: `${tag}: ${type === 'equipment-fault' ? 'an equipment fault' : 'a signal'}, not modelled`, label: 'equipment-fault initiator not modelled (Q2)' }
  if (type !== 'transmitter-trip' || condition === undefined || limit === undefined || !tripConditions.has(condition)) {
    return unsupported('code-logic', `ce.ts: the initiator of ${row.causeId} (${type}, ${condition ?? 'no condition'}, ${limit ?? 'no limit'})`)
  }
  if (condition === 'TAHH' && limit.startsWith('op01-s-hub-inlet#')) return { kind: 'not-evaluated', reason: `${tag}: no element temperature is computed (PH flash parked)`, label: 'heater element TSHH not evaluated (REL plan-rc53)' }
  if (stackS1Key.exec(limit)?.[1] === op01SMpSeparator.get('vesselTag')) {
    const live = `pressure.OP01.S.${op01SMpSeparator.get('vesselTag')}` as const // the separation as parts: the vessel's own gas volume
    if (!fidelity.mpPressureHeld && fidelity.computes(live)) return { kind: 'indication', tag, variableId: live, condition: condition as TripCondition, limit_si: referenceValue(limit), ...otherReading(row), label: row.voting === '1oo1' ? undefined : 'MooN on one indication (no channel faults)' }
    if (!fidelity.mpPressureHeld) return unsupported('code-logic', `ce.ts: ${row.causeId} with MP p live (the binding waits on CR-43)`)
    return { kind: 'not-evaluated', reason: `${limit}: MP p held at its set point (D2-40)`, label: 'MP p held (W2-23)', boundaryLimited: true }
  }
  const variableId = tripBindable(limit, true) ? tripBindingOf(tag, limit, true).variableId : undefined
  if (variableId === undefined || !fidelity.computes(variableId)) return { kind: 'not-evaluated', reason: `${limit}: ${variableId ?? 'no variable'} not in the part's truth (F0)`, label: 'F0 initiator not evaluated (Q2)' }
  const label = row.voting === '1oo1' ? undefined : 'MooN on one indication (no channel faults)' as const
  return { kind: 'indication', tag, variableId, condition: condition as TripCondition, limit_si: referenceValue(limit), ...otherReading(row), label }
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
    return { row, binding, delay_s: delayOf(row), ...(binding.kind === 'indication' && binding.label !== undefined && nodeId !== 'OP01.S.NODE.HIPPS-1' ? { warning: 'Q-LOGIC (D2-06)' as const } : {}) }
  }),
})

/** A trip condition met: high conditions at value ≥ limit, low at value ≤ limit (shared with rc53's detection, SL-08). */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const conditionMet = (condition: TripCondition, value: number, limit: number): boolean =>
  condition.endsWith('HH') ? value >= limit : value <= limit

const readingsOf = ({ tag, other, condition, limit_si }: Extract<InitiatorBinding, { kind: 'indication' }>, read: RowInputs): ReadonlyArray<TripReading> =>
  [tag, ...(other === undefined ? [] : [other.tag])].map(at => (read.unavailable?.(at) === true ? 'lost' : conditionMet(condition, read.indication(at), limit_si) ? 'trips' : other !== undefined && read.beyondRange?.(at) === true ? 'beyond' : 'good'))
/** One of the two readings of the row's trip is out. */
// spec: safety/cause-and-effect.md#how-a-pair-acts
export const oneReadingOut = ({ binding }: CompiledRow, read: RowInputs): boolean => binding.kind === 'indication' && oneOut(readingsOf(binding, read))

/** Whether a row's initiator is in its trip state at this scan (`conditionMet` on an indication; a transmitter that has failed
 * is a trip demand), its delay not counted. `not-evaluated` never fires. */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const rowTripped = (row: CompiledRow, read: RowInputs): boolean => {
  const binding = row.binding
  switch (binding.kind) {
    case 'indication': return readingsTrip(readingsOf(binding, read), binding.other?.bothBeyondTrips)
    case 'pushbutton': return read.pushbutton(binding.tag)
    case 'status': return read.previousStatus(binding.terminal)
    case 'level': return read.levelLatched(binding.lbTag)
    case 'received': return read.received?.(binding.lbTag) === true
    case 'given': return binding.tags.filter(tag => read.given?.read(tag) !== 0).length >= binding.needed_count
    case 'vote': return read.given!.votes(binding.groupId, 'action') >= binding.needed_count
    // A failed status input makes its term true, whichever way it is written: the loss acts to the safe side.
    case 'logic': return binding.terms.every(({ tag, is, holds }) => {
      const value = is === 'switch' ? read.previousStatus(tag) : is === 'latch' ? read.latched!(tag) : read.given!.read(tag)
      return value === undefined || (Number(value) !== 0) === holds
    })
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
  /** Whether a transmitter has no reading. */
  readonly unavailable?: ((tag: string) => boolean) | undefined
  /** Whether a transmitter reads outside its range. */
  readonly beyondRange?: ((tag: string) => boolean) | undefined
  readonly given?: GivenSignals | undefined
  /** An LB of any node of the platform, as it stands. */
  readonly latched?: ((lbTag: string) => boolean) | undefined
}
/** Whether a transmitter votes with others that aren't modelled one by one (the HIPPS's 2oo3 on one indication). */
// spec: safety/cause-and-effect.md#how-the-carl-gustaf-and-hub-inlet-rows-are-built
export const votesWithOthers = (tag: string): boolean => ceBlocks.flat().some(row => row.initiatorType === 'transmitter-trip' && row.initiatorTag === tag && needed(row) > 1)
