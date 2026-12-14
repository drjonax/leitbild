// RC-53 cfg-2, inlet-train gas blowby, primary layer (NUM with IC; interface by SE, xbuild 2026-12-12-s2, unit
// `interfaces-rc53`; plan-RC-53 with owner Q-PLAN53-1..8 (a), D2-57, D2-59; REL plan-rc53-rc13-rc14). The connected RF-1
// field is started at rf1 by init-f2 with 20VA002's p held (D2-40), inflow live (D2-59). At t = 0⁺ the field is armed:
// OP01.S.NODE.PSD-1 compiled, 20LT5001 failed high (Q-PLAN53-3 (a)). The run lasts `rc53RunLength_s` (Q-PLAN53-7 (a)).
// Keys: the SIF response exceedance (first scan with truth total level ≤ levelTripLow_m, to 20XV5001's travel 0, minus
// the LALL process safety time, floored at 0; no closure in the run counts as the run length), the check count
// (validity events plus each unmet end-state item, levels.ts `endStateErrors`), and the MP key absent naming CR-43
// (Q-PLAN53-1 (a)). Guards: total level at the standpipe mouth raises `unsupported` naming RC-53b (S5); a HY-4 crossing
// stops the run (D2-15, D2-54). Logged: MP rise to closure, level at closure, 20LV5001 flow against
// liquidOutletCapacity_m3_per_s, HY-4 ranges, XGL time, HIPPS not tripped (Q-LOGIC), the logged states (D2-51).
import { unsupported } from '../unsupported.ts'
import type { SafetyArming, SafetyNodeRecord } from '../logic/safety-node.ts'
import type { OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { F2AdvanceReport } from '../network/integrator-f2.ts'
import type { StartResidual } from '../network/init-f2.ts'
import type { LoggedStateEntry } from '../properties/uv.ts'
import type { CaseKeyResult } from './keys.ts'
import type { Rc47PointInput } from './rc47.ts'
import type { Rc52Stop } from './rc52.ts'

/** The labels RC-53's measured keys carry (D2-59's wording verbatim). */
export const rc53Labels = [
  'on-off without C (Q-PLAN53-4)',
  'held-drop (W-17)',
  'fail-high at rangeHigh_si (Q-PLAN53-3)',
  'rf1 start with inflow (Q-PLAN53-2; departs from the case text "line shut in"; conservative for the MP rise)',
  'T90 not modelled (logged)',
] as const
export type Rc53Label = typeof rc53Labels[number]
export type Rc53Key = CaseKeyResult & { readonly boundaryLimited?: true; readonly labels?: ReadonlyArray<Rc53Label | 'MP p held (W2-23)'> }

/** Q-PLAN53-1 (a): the MP key's absent reason until CR-43 lands. */
export const rc53MpAbsentReason = 'absent: the MP gas link waits on CR-43 (owner Q-PLAN53-1 (a), D2-57); the run holds MP p (W2-23)'

/** A stop of the run: Rc52Stop's shape (a validity event at its instant; an unsupported at the line-search floor). */
export type Rc53Stop = Rc52Stop

export interface Rc53Run {
  readonly keys: ReadonlyArray<Rc53Key>
  readonly start: StartResidual
  readonly reports: ReadonlyArray<F2AdvanceReport>
  readonly simulated_s: number
  readonly phases: ReadonlyArray<{ readonly phase: 'start' | 'run'; readonly simulated_s: number; readonly cpu_s: number }>
  readonly safety: { readonly nodes: ReadonlyArray<SafetyNodeRecord>; readonly valves: ReadonlyArray<OnOffValveRecord> }
  readonly log: Readonly<Record<string, unknown>>
  readonly loggedStates: ReadonlyArray<LoggedStateEntry>
  readonly tableSha256: string
  readonly stopped?: Rc53Stop | undefined
}

/** Q-PLAN53-7 (a): normalToAlarm_s + alarmToTrip_s + processSafetyTime_s of
 * op01-s-hub-inlet#processSafetyTimes[initiator=LALL] (349 s at the pin), block keys only. */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
export const rc53RunLength_s = (): number => unsupported('code-rc53', 'the RC-53 run length')

/** The arming at t = 0⁺: OP01.S.NODE.PSD-1 (and ESD-1 as data); `failHigh('OP01.S.20LT5001', 0)`; no command. */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
// spec: connections/hub-inlet-and-slug-catcher.md#protection
export const rc53Arming = (): SafetyArming => unsupported('code-rc53', 'the RC-53 arming')

/** The SIF key's value: (closure − detection) − processSafetyTime_s, floored at 0; `closed_s` undefined (no closure in
 * the run) counts as `runLength_s`; `detected_s` undefined (LALL never reached) is refused as a check failure. */
// spec: model/reference-cases.md#s2-gate-keys-per-case
export const rc53SifExceedance = (detected_s: number | undefined, closed_s: number | undefined, runLength_s: number, processSafetyTime_s: number): number =>
  unsupported('code-rc53', `the SIF exceedance (${detected_s}, ${closed_s}, ${runLength_s}, ${processSafetyTime_s})`)

/** RC-53 at rf1 (the case's only point). */
// spec: model/reference-cases.md#rc-53-cfg-2-inlet-train-gas-blowby-primary-layer
// spec: model/reference-cases.md#s2-reference-outputs
// spec: model/reference-cases.md#s2-gate-keys-per-case
export const runRc53 = (input: Omit<Rc47PointInput, 'pointId'>, cpu_s: () => number): Rc53Run => unsupported('code-rc53', `the RC-53 run (${input.platforms.length} platforms, ${typeof cpu_s})`)
