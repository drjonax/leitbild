// Shutdown levels per platform (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; REL plan-rc53-rc13-rc14
// keeps levels.ts at 120). The level hierarchy from op01-shutdown-levels (Silvia; the level actions are the C&E
// shutdown-level rows, ce.ts) and op01-shutdown-levels-cg: a level raised latches its LB and activates each included
// level's LB in the same scan when both LBs sit in the same node; an inclusion across nodes (ESD on PSD) is refused by
// the node (no S2 case raises it). A lower level never raises a higher one. No reset in any S2 case. Also the expected
// end states and the end-state comparison the case modules and gates/s2-rules.ts share.
import { op01SEsdSegments } from '../../blocks/op01-s-esd-segments.ts'
import { op01SEsdSegmentsS5 } from '../../blocks/op01-s-esd-segments-s5.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01RcReferenceOutputsS2 } from '../../blocks/op01-rc-reference-outputs-s2.ts'
import { unsupported } from '../unsupported.ts'

export type LevelId = 'USD' | 'PSD' | 'ESD' | 'APS'
export type PlatformTemplate = 'silvia' | 'carl-gustaf'

/** A level as the blocks carry it: its LB tags (USD: one per unit) and the levels it includes. */
export interface LevelRow { readonly levelId: LevelId; readonly includes: ReadonlyArray<LevelId>; readonly lbTags: ReadonlyArray<{ readonly template: string; readonly lbTag: string; readonly unitTag?: string | undefined }> }

/** A fire area's blowdown LB: outside the four levels, it includes nothing and no level includes it. */
// spec: safety/shutdown-hierarchy.md#silvia-levels
export const isBlowdownLb = (lbTag: string): boolean => [...op01SEsdSegments.get('blowdownLbTags'), ...op01SEsdSegmentsS5.get('blowdownLbTags')].some(row => row.lbTag === lbTag)

/** One platform's levels: which LB tags a raised LB activates (transitively, by `includes`). */
export interface LevelHierarchy {
  readonly template: PlatformTemplate
  readonly levelOf: (lbTag: string) => LevelId
  /** The LBs a latched `lbTag` activates (its included levels' LBs; USD: every unit's), never a higher level's. */
  readonly activates: (lbTag: string) => ReadonlyArray<string>
}

/** The template's levels from its blocks (Silvia: op01-shutdown-levels; Carl-Gustaf: op01-shutdown-levels-cg, which has
 * no USD). An `includes` naming a level the template lacks is refused. */
// spec: safety/shutdown-hierarchy.md#levels
// spec: safety/shutdown-hierarchy.md#carl-gustaf-levels
// spec: safety/shutdown-hierarchy.md#silvia-level-actions-s2
export const levelHierarchy = (template: PlatformTemplate, rows: ReadonlyArray<LevelRow>): LevelHierarchy => {
  const byId = new Map(rows.map(row => [row.levelId, row]))
  const levelByLb = new Map<string, LevelId>()
  for (const row of rows) {
    for (const included of row.includes) if (!byId.has(included)) unsupported('code-logic', `levels.ts: ${row.levelId} includes ${included}, which the ${template} template lacks`)
    for (const { template: on, lbTag } of row.lbTags) if (on === template) levelByLb.set(lbTag, row.levelId)
  }
  const levelOf = (lbTag: string): LevelId => levelByLb.get(lbTag) ?? unsupported('code-logic', `levels.ts: the level of ${lbTag} on the ${template} template`)
  /** The included levels, transitively (a level only ever includes lower ones, so this never reaches upwards). */
  const below = (levelId: LevelId, seen = new Set<LevelId>()): Set<LevelId> => {
    for (const included of byId.get(levelId)!.includes) if (!seen.has(included)) below(included, seen.add(included))
    return seen
  }
  return {
    template,
    levelOf,
    activates: lbTag => {
      if (isBlowdownLb(lbTag)) return []
      const included = below(levelOf(lbTag))
      return [...levelByLb].filter(([, levelId]) => included.has(levelId)).map(([tag]) => tag)
    },
  }
}

/** A latch bit's state at the end of a run: LB or SB, keyed by its scdTag. `firstOut`: the causes true at the latching
 * scan, in matrix order (recorded as one field; counted only where a case's end-state list names it, REL).
 * `activatedBy`: the LB whose inclusion latched it, if it was not latched by a cause of its own. */
export interface LatchRecord {
  readonly tag: string
  readonly kind: 'LB' | 'SB'
  readonly latched: boolean
  readonly at_s?: number | undefined
  readonly firstOut: ReadonlyArray<string>
  readonly activatedBy?: string | undefined
}

/** A final element's end state: `element` says what moved it (an on-off travel, the heater duty, or logic only: a
 * commanded state with no travel, labelled, REL plan-rc53 for the Silvia S1 PSD elements at F0). */
export interface FinalElementRecord {
  readonly tag: string
  readonly action: 'close' | 'open' | 'trip' | 'stop' | 'abort-sequence' | 'none'
  readonly commanded_s?: number | undefined
  readonly element: 'on-off' | 'heater' | 'logic-only'
  readonly closed_s?: number | undefined
  readonly opened_s?: number | undefined
  readonly xgl_s?: number | undefined
  readonly label?: 'final element at F0 (logic only)' | undefined
}

/** A case's expected end state, from its `op01-rc-reference-outputs-s2` items (RC-53 `blowbyChecks`, RC-14
 * `finalElementEndStates` and `shutdownLevels`; RC-14's Silvia S1 elements from op01-rc-reference-outputs#rc05). */
export interface ExpectedEndState {
  readonly finalElements: ReadonlyArray<{ readonly tag: string; readonly endAction: string }>
  readonly sbMustLatch: ReadonlyArray<string>
  readonly lbMustLatch: ReadonlyArray<string>
  readonly lbMustNotLatch: ReadonlyArray<string>
  readonly mustNotAct: ReadonlyArray<string>
  /** Per latch tag: the expected first-out cause (a list: any one of them, as RC-14's CG either/or), and the LB whose
   * inclusion must have latched it (RC-14's USDs by PSD). */
  readonly firstOutCauseIds: Readonly<Record<string, { readonly causeId: string | ReadonlyArray<string>; readonly activatedByLbTag?: string | undefined }>>
}

type ReferenceItem = Partial<Omit<ExpectedEndState, 'mustNotAct'>> & { readonly mustNotAct?: ReadonlyArray<string | { readonly tag: string }> }
const gatedItems = (references: unknown, quantities: ReadonlyArray<string>): ReadonlyArray<ReferenceItem> =>
  (references as ReadonlyArray<{ readonly role: string; readonly quantity: string; readonly items: ReadonlyArray<ReferenceItem> }>).filter(r => r.role === 'gated' && quantities.includes(r.quantity)).flatMap(r => r.items)

/** A case's expected end state from its gated reference items: RC-53 `#rc53` blowbyChecks; RC-14 `#rc14`
 * finalElementEndStates and shutdownLevels with `op01-rc-reference-outputs#rc05` finalElementEndStates (the Silvia S1
 * PSD elements, its finalElements and mustNotAct). Items count per tag (an LB tag, not a level). The keys split the
 * items: rc14FinalElement = finalElement + mustNotAct; rc14ShutdownLevel = lbMustLatch + lbMustNotLatch + sbMustLatch +
 * firstOut; rc53Check = every item plus the validity events. */
// spec: safety/shutdown-hierarchy.md#which-causes-raise-which-level
export const expectedEndState = (caseId: 'RC-53' | 'RC-14'): ExpectedEndState => {
  const items = caseId === 'RC-53' ? gatedItems(op01RcReferenceOutputsS2.get('rc53').references, ['blowbyChecks'])
    : [...gatedItems(op01RcReferenceOutputsS2.get('rc14').references, ['finalElementEndStates', 'shutdownLevels']), ...gatedItems(op01RcReferenceOutputs.get('rc05').references, ['finalElementEndStates'])]
  const all = <K extends 'finalElements' | 'sbMustLatch' | 'lbMustLatch' | 'lbMustNotLatch' | 'mustNotAct'>(key: K) => items.flatMap(item => (item[key] ?? []) as ReadonlyArray<NonNullable<ReferenceItem[K]>[number]>)
  return {
    finalElements: all('finalElements').map(({ tag, endAction }) => ({ tag, endAction })),
    sbMustLatch: all('sbMustLatch'),
    lbMustLatch: all('lbMustLatch'),
    lbMustNotLatch: all('lbMustNotLatch'),
    mustNotAct: all('mustNotAct').map(item => typeof item === 'string' ? item : item.tag),
    firstOutCauseIds: Object.assign({}, ...items.map(item => item.firstOutCauseIds ?? {})),
  }
}

/** One unmet expectation; a check key counts them (plus validity events, counted by the case). */
export interface EndStateError { readonly item: 'finalElement' | 'sbMustLatch' | 'lbMustLatch' | 'lbMustNotLatch' | 'mustNotAct' | 'firstOut'; readonly tag: string; readonly detail: string }

/** Each expectation not met by the records. A final element counts once per tag and end action (the references list
 * the heater once per C&E effect, SL-05). A first-out is met when every recorded first-out cause is among the expected
 * ones, there is at least one, and the latch was activated by the expected LB where one is named. */
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
// spec: safety/shutdown-hierarchy.md#which-causes-raise-which-level
export const endStateErrors = (latches: ReadonlyArray<LatchRecord>, elements: ReadonlyArray<FinalElementRecord>, expected: ExpectedEndState): ReadonlyArray<EndStateError> => {
  const errors: EndStateError[] = []
  const latched = (tag: string) => latches.find(latch => latch.tag === tag && latch.latched)
  const acted = (tag: string) => elements.find(element => element.tag === tag && element.commanded_s !== undefined)
  for (const { tag, endAction } of new Map(expected.finalElements.map(item => [`${item.tag} ${item.endAction}`, item])).values()) {
    const element = elements.find(item => item.tag === tag && item.action === endAction)
    const reached = element !== undefined && (element.element === 'on-off' ? (endAction === 'open' ? element.opened_s : element.closed_s) !== undefined : element.commanded_s !== undefined)
    if (!reached) errors.push({ item: 'finalElement', tag, detail: element === undefined ? `no ${endAction} recorded` : `${endAction} commanded, not reached` })
  }
  for (const tag of expected.sbMustLatch) if (latched(tag)?.kind !== 'SB') errors.push({ item: 'sbMustLatch', tag, detail: 'not latched' })
  for (const tag of expected.lbMustLatch) if (latched(tag)?.kind !== 'LB') errors.push({ item: 'lbMustLatch', tag, detail: 'not latched' })
  for (const tag of expected.lbMustNotLatch) if (latched(tag) !== undefined) errors.push({ item: 'lbMustNotLatch', tag, detail: `latched at ${latched(tag)!.at_s} s` })
  for (const tag of expected.mustNotAct) if (acted(tag) !== undefined) errors.push({ item: 'mustNotAct', tag, detail: `${acted(tag)!.action} at ${acted(tag)!.commanded_s} s` })
  for (const [tag, { causeId, activatedByLbTag }] of Object.entries(expected.firstOutCauseIds)) {
    const allowed: ReadonlyArray<string> = typeof causeId === 'string' ? [causeId] : causeId
    const { firstOut = [], activatedBy } = latched(tag) ?? {}
    if (firstOut.length === 0 || !firstOut.every(cause => allowed.includes(cause)) || (activatedByLbTag !== undefined && activatedBy !== activatedByLbTag)) {
      errors.push({ item: 'firstOut', tag, detail: `recorded [${firstOut.join(', ')}] by ${activatedBy ?? 'its own cause'}, expected one of [${allowed.join(', ')}]${activatedByLbTag === undefined ? '' : ` by ${activatedByLbTag}`}` })
    }
  }
  return errors
}
