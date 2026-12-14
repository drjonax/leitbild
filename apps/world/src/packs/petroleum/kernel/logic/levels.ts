// Shutdown levels per platform (IC; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; REL plan-rc53-rc13-rc14
// keeps levels.ts at 120). The level hierarchy from op01-shutdown-levels (Silvia, with op01-shutdown-levels-silvia's
// level actions) and op01-shutdown-levels-cg: a level raised latches its LB and activates each included level's LB in
// the same scan when both LBs sit in the same node; an inclusion across nodes (ESD on PSD) is a status read from the
// previous scan. A lower level never raises a higher one. No reset in any S2 case: a reset is refused. Also the
// end-state comparison the case modules and gates/s2-rules.ts share (counts of latches, first-outs and elements).
import { unsupported } from '../unsupported.ts'

export type LevelId = 'USD' | 'PSD' | 'ESD' | 'APS'
export type PlatformTemplate = 'silvia' | 'carl-gustaf'

/** A level as the blocks carry it: its LB tags (USD: one per unit) and the levels it includes. */
export interface LevelRow { readonly levelId: LevelId; readonly includes: ReadonlyArray<LevelId>; readonly lbTags: ReadonlyArray<{ readonly template: string; readonly lbTag: string; readonly unitTag?: string | undefined }> }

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
    for (const included of row.includes) if (!byId.has(included)) unsupported('code-levels', `${row.levelId} includes ${included}, which the ${template} template lacks`)
    for (const { template: on, lbTag } of row.lbTags) if (on === template) levelByLb.set(lbTag, row.levelId)
  }
  const levelOf = (lbTag: string): LevelId => levelByLb.get(lbTag) ?? unsupported('code-levels', `the level of ${lbTag} on the ${template} template`)
  /** The included levels, transitively (a level only ever includes lower ones, so this never reaches upwards). */
  const below = (levelId: LevelId, seen = new Set<LevelId>()): Set<LevelId> => {
    for (const included of byId.get(levelId)!.includes) if (!seen.has(included)) below(included, seen.add(included))
    return seen
  }
  return {
    template,
    levelOf,
    activates: lbTag => {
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
  readonly action: 'close' | 'trip' | 'stop' | 'abort-sequence' | 'none'
  readonly commanded_s?: number | undefined
  readonly element: 'on-off' | 'heater' | 'logic-only'
  readonly closed_s?: number | undefined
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
  /** Per latch tag: the expected first-out cause (a list: any one of them, as RC-14's CG either/or). */
  readonly firstOutCauseIds: Readonly<Record<string, { readonly causeId: string | ReadonlyArray<string> }>>
}

/** One unmet expectation; a check key counts them (plus validity events, counted by the case). */
export interface EndStateError { readonly item: 'finalElement' | 'sbMustLatch' | 'lbMustLatch' | 'lbMustNotLatch' | 'mustNotAct' | 'firstOut'; readonly tag: string; readonly detail: string }

/** Each expectation not met by the records. A first-out is met when every recorded first-out cause is among the
 * expected ones and there is at least one. */
// spec: safety/shutdown-hierarchy.md#latching-first-out-and-reset
// spec: safety/shutdown-hierarchy.md#which-causes-raise-which-level
export const endStateErrors = (latches: ReadonlyArray<LatchRecord>, elements: ReadonlyArray<FinalElementRecord>, expected: ExpectedEndState): ReadonlyArray<EndStateError> => {
  const errors: EndStateError[] = []
  const latched = (tag: string) => latches.find(latch => latch.tag === tag && latch.latched)
  const acted = (tag: string) => elements.find(element => element.tag === tag && element.commanded_s !== undefined)
  for (const { tag, endAction } of expected.finalElements) {
    const element = elements.find(item => item.tag === tag && item.action === endAction)
    const reached = element !== undefined && (element.element === 'on-off' ? element.closed_s !== undefined : element.commanded_s !== undefined)
    if (!reached) errors.push({ item: 'finalElement', tag, detail: element === undefined ? `no ${endAction} recorded` : `${endAction} commanded, not reached` })
  }
  for (const tag of expected.sbMustLatch) if (latched(tag)?.kind !== 'SB') errors.push({ item: 'sbMustLatch', tag, detail: 'not latched' })
  for (const tag of expected.lbMustLatch) if (latched(tag)?.kind !== 'LB') errors.push({ item: 'lbMustLatch', tag, detail: 'not latched' })
  for (const tag of expected.lbMustNotLatch) if (latched(tag) !== undefined) errors.push({ item: 'lbMustNotLatch', tag, detail: `latched at ${latched(tag)!.at_s} s` })
  for (const tag of expected.mustNotAct) if (acted(tag) !== undefined) errors.push({ item: 'mustNotAct', tag, detail: `${acted(tag)!.action} at ${acted(tag)!.commanded_s} s` })
  for (const [tag, { causeId }] of Object.entries(expected.firstOutCauseIds)) {
    const allowed: ReadonlyArray<string> = typeof causeId === 'string' ? [causeId] : causeId
    const firstOut = latched(tag)?.firstOut ?? []
    if (firstOut.length === 0 || !firstOut.every(cause => allowed.includes(cause))) errors.push({ item: 'firstOut', tag, detail: `recorded [${firstOut.join(', ')}], expected one of [${allowed.join(', ')}]` })
  }
  return errors
}
