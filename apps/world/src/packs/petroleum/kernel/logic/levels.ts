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
export const levelHierarchy = (template: PlatformTemplate, rows: ReadonlyArray<LevelRow>): LevelHierarchy => unsupported('code-levels', `the ${template} level hierarchy (${rows.length} levels)`)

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
export const endStateErrors = (latches: ReadonlyArray<LatchRecord>, elements: ReadonlyArray<FinalElementRecord>, expected: ExpectedEndState): ReadonlyArray<EndStateError> =>
  unsupported('code-levels', `the end-state comparison (${latches.length} latches, ${elements.length} elements, ${expected.finalElements.length} expected)`)
