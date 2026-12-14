// RC-14, hub PSD with the hub-to-wellhead signal failed (NUM with IC; interface by SE, xbuild 2026-12-12-s2, unit
// `interfaces-rc53`; plan-RC-14 with owner Q-PLAN14-1/2/3 (a), 14-5 (b), D2-57, D2-58, D2-61; REL plan-rc53-rc13-rc14).
// Two points, rf1 and RC-50's held parameters, each started by init-f2 (20VA002's p held, D2-40). At t = 0⁺ the field
// is armed: OP01.S.NODE.PSD-1 and OP01.CG.NODE.PSD-1 compiled (ESD nodes as data), the received input at the CG node
// stuck at no demand (no cross.ts, D2-61), and the press of `PSD-manual-silvia-cr`. The run ends by the end rule hook
// (D2-58: 13PT0011 has passed its maximum after the last wing or master reaches travel 0, falling over n scans; n is
// Q-PLAN14-6, open: no value here). Keys: the peak at 13PT0011's binding (Q-PLAN14-2 (a)) against each point's
// reference, the largest |Δ| (expected red, Q-PLAN14-1 (a), CR-51); isolation from the CG LB.PSD latch to the last
// wing or master at travel 0 (Q-PLAN14-3 (a)) minus 30.1 s, as |Δ|; the final-element, level and limit counts. No
// `--cells-doubled` (Q-PLAN14-5 (b)). Logged: 20XV5003 closed → PAHH, totals, rise rate over PAH–PAHH against the
// block's, the choke criticality margin, HY-4 ranges, XGL times, the max over all cells, logged states (D2-51).
import { unsupported } from '../unsupported.ts'
import type { SafetyArming, SafetyNodeRecord } from '../logic/safety-node.ts'
import type { OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { F2AdvanceReport } from '../network/integrator-f2.ts'
import type { StartResidual } from '../network/init-f2.ts'
import type { LoggedStateEntry } from '../properties/uv.ts'
import type { CaseKeyResult } from './keys.ts'
import type { Rc47PointInput } from './rc47.ts'
import type { Rc52Stop } from './rc52.ts'

export const rc14Points = ['RC-50', 'rf1'] as const
export type Rc14Point = typeof rc14Points[number]
export const rc14KeyNames = ['rc14LinePeakPressureError_Pa', 'rc14WellIsolationTimeError_s', 'rc14FinalElementError_count', 'rc14ShutdownLevelError_count', 'rc14LimitExceedanceError_count'] as const
export type Rc14Key = CaseKeyResult & { readonly labels?: ReadonlyArray<'on-off without C (Q-PLAN53-4)' | 'final element at F0 (logic only)' | 'T90 not modelled (logged)'> }

/** D2-58's end rule. `fallScans` is the n of Q-PLAN14-6 (open): the caller passes the owner's value; none is set here. */
export interface Rc14EndRule { readonly kind: 'fall-after-isolation'; readonly tag: 'OP01.CG.13PT0011'; readonly fallScans: number; readonly source: string }

/** What the end rule reads at each scan after the start: the last wing or master travel-0 instant (undefined until
 * every credited one is closed), and 13PT0011's binding pressure at this scan and the previous scans. */
export interface Rc14EndState { readonly isolated_s?: number | undefined; readonly pressures_Pa: ReadonlyArray<number> }

/** The rule from the owner's n (`source`: the ruling id); n undefined refuses: `unsupported('owner Q-PLAN14-6')`. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14EndRule = (fallScans: number | undefined, source: string): Rc14EndRule => unsupported('code-rc14', `the RC-14 end rule (n = ${fallScans}, ${source})`)

/** The hook: true at the first scan after isolation at which the pressure has fallen at each of the last n scans. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
export const rc14EndReached = (rule: Rc14EndRule, state: Rc14EndState): boolean => unsupported('code-rc14', `the RC-14 end test (${rule.fallScans}, ${state.pressures_Pa.length} scans)`)

/** The arming at t = 0⁺: both PSD nodes (ESD nodes as data), the received-input failure from 0, the PSD press at 0. */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
// spec: connections/multiphase-pipeline.md#protection
export const rc14Arming = (): SafetyArming => unsupported('code-rc14', 'the RC-14 arming')

/** A stop of a point: Rc52Stop's shape. A stop before the end rule leaves the peak key per the Q-PLAN14-6 ruling; the
 * isolation and count keys are fixed at closure and measured if closure came first. */
export type Rc14Stop = Rc52Stop

export interface Rc14PointRun {
  readonly pointId: Rc14Point
  readonly keys: ReadonlyArray<Rc14Key>
  readonly start: StartResidual
  readonly reports: ReadonlyArray<F2AdvanceReport>
  readonly simulated_s: number
  readonly phases: ReadonlyArray<{ readonly phase: 'start' | 'run'; readonly simulated_s: number; readonly cpu_s: number }>
  readonly safety: { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }
  readonly end?: { readonly rule: Rc14EndRule; readonly t_s: number } | undefined
  readonly log: Readonly<Record<string, unknown>>
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  readonly tableSha256: string
  readonly stopped?: Rc14Stop | undefined
}

/** RC-14 at `point`, run until `endRule` (or a stop). */
// spec: model/reference-cases.md#rc-14-hub-psd-with-the-hub-to-wellhead-signal-failed
// spec: model/reference-cases.md#s2-gate-keys-per-case
export const runRc14Point = (input: Omit<Rc47PointInput, 'pointId'>, point: Rc14Point, cpu_s: () => number, endRule: Rc14EndRule): Rc14PointRun =>
  unsupported('code-rc14', `RC-14 at ${point} (${input.platforms.length} platforms, ${typeof cpu_s}, n = ${endRule.fallScans})`)

/** The keys over the points run: the peak and isolation keys the largest |Δ| over points, the counts summed. */
// spec: model/reference-cases.md#s2-reference-outputs
// spec: model/reference-cases.md#s2-gate-keys-per-case
export const rc14KeysOver = (runs: ReadonlyArray<Rc14PointRun>): ReadonlyArray<Rc14Key> => unsupported('code-rc14', `the RC-14 keys over ${runs.length} points`)
