// The S2 transient cases in the headless runner (LB; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; REL
// plan-rc53-rc13-rc14: one dispatcher of about 130 lines for the two cases of the same shape, start, arming at t = 0⁺,
// run to an end rule). `--case RC-53` runs kernel/case/rc53.ts at rf1; `--case RC-14 --point RC-50[,rf1]` runs
// kernel/case/rc14.ts per point (REL: RC-50 first) with the end rule from `--fall-scans <n> --fall-scans-ruling <id>`
// (D2-58; n is owner Q-PLAN14-6, open: without both options RC-14 refuses). Each point's records go into one receipt in
// RC-52's pattern: keys over the points, perf per phase (integratorBudget from the run alone, SE-R07; RC-14 at rf1
// measures it while RC-13 is blocked), the F0 boundary at 20VA002 (D2-40), the start residual, the safety record (nodes,
// latches, elements, not-evaluated rows, injections), the logged states (D2-48), and a stop per point (Rc52Stop's shape,
// SR-06, D2-54). The two registry entries in run-case.ts call `transientOutcome`.
import type { CaseReceipt } from '../gates/receipt.ts'
import type { Rc14EndRule } from '../kernel/case/rc14.ts'
import type { Rc47PointInput } from '../kernel/case/rc47.ts'
import type { Rc53Run } from '../kernel/case/rc53.ts'
import type { Rc14PointRun } from '../kernel/case/rc14.ts'
import { unsupported } from '../kernel/unsupported.ts'
import type { CaseOutcome } from './run-case.ts'

export type TransientCaseId = 'RC-53' | 'RC-14'

/** One point's run, either case (RC-53's single point is `rf1`). */
export type TransientPointRun = (Rc53Run & { readonly pointId: 'rf1' }) | Rc14PointRun

/** How the dispatcher runs a case: its admitted points (the first the default) and a point runner. */
export interface TransientCase {
  readonly caseId: TransientCaseId
  readonly points: ReadonlyArray<string>
  readonly runPoint: (input: Omit<Rc47PointInput, 'pointId'>, pointId: string, cpu_s: () => number) => TransientPointRun
}

/** The case's entry; RC-14 takes its end rule from the options (`--fall-scans`, `--fall-scans-ruling`). */
export const transientCase = (caseId: TransientCaseId, option: (name: string) => string | undefined): TransientCase =>
  unsupported('code-run-case-s2-transient', `the ${caseId} entry (${typeof option})`)

/** RC-14's end rule from the options; either missing refuses naming owner Q-PLAN14-6. */
export const endRuleOf = (option: (name: string) => string | undefined): Rc14EndRule => unsupported('code-run-case-s2-transient', `the RC-14 end rule (${typeof option})`)

/** The receipt's S2 fields over the points (fidelity F2, perf with phases, boundary, start, safety, loggedStates,
 * stoppedPoints) and the keys (RC-53: its own; RC-14: `rc14KeysOver`). */
export const transientReceiptFields = (caseId: TransientCaseId, runs: ReadonlyArray<TransientPointRun>): { readonly fidelity: string; readonly keys: CaseReceipt['keys']; readonly perf: CaseReceipt['perf']; readonly fields: Readonly<Record<string, unknown>> } =>
  unsupported('code-run-case-s2-transient', `the ${caseId} receipt fields over ${runs.length} points`)

/** Run the case's points on the connected RF-1 scenario (compileRc47), each timed; a stop ends its point only. */
export const transientOutcome = async (scenario: { items: unknown[]; config: unknown }, entry: TransientCase, points: ReadonlyArray<string>): Promise<CaseOutcome> =>
  unsupported('code-run-case-s2-transient', `${entry.caseId} at ${points.join(', ')} (${scenario.items.length} items)`)
