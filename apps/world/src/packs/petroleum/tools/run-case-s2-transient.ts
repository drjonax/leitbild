// The S2 transient cases in the headless runner (LB; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; REL
// plan-rc53-rc13-rc14: one dispatcher for the two cases of the same shape, start, arming at t = 0⁺, run to an end rule).
// `--case RC-53` runs kernel/case/rc53.ts at rf1; `--case RC-14 --point RC-50[,rf1]` runs kernel/case/rc14.ts per point
// (REL: RC-50 first) with the owner's end rule (D2-58, Q-PLAN14-6 (a), D2-65: n = rc14FallScans); `--fall-scans <n>
// --fall-scans-ruling <id>` override n for tests only (the receipt records the n used; the gate accepts only the
// owner's). `--smoke-s <s>` cuts a run short (keys absent; a smoke, never a gating receipt). Each point's records go
// into one receipt in RC-52's pattern: keys over the points, perf per phase (integratorBudget from the run alone, SE-R07;
// on RC-14 from rf1 when it ran, RC-13 blocked), the F0 boundary at 20VA002 as context (D2-40), the start residual,
// the safety record (nodes, latches, elements, not-evaluated rows, injections, end), the logged states (D2-48), and a
// stop per point (Rc52Stop's shape, SR-06, D2-54). A validity event at a point's start propagates (no run there).
import { cpuUsage } from 'node:process'
import type { CaseReceipt } from '../gates/receipt.ts'
import type { Rc47PointInput } from '../kernel/case/rc47.ts'
import { rc14Arming, rc14EndRule, rc14KeysOver, rc14Points, runRc14Point, type Rc14EndRule, type Rc14Point, type Rc14PointRun } from '../kernel/case/rc14.ts'
import { rc53Arming, rc53RunLength_s, runRc53, type Rc53Run } from '../kernel/case/rc53.ts'
import type { SafetyArming } from '../kernel/logic/safety-node.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { compileRc47, loggedStatesOver, rc47Tables } from './run-case-rc47.ts'
import { mergedDiagnostics } from './run-case-rc52.ts'
import { cpuSeconds, type CaseOutcome } from './run-case.ts'

export type TransientCaseId = 'RC-53' | 'RC-14'

/** One point's run, either case (RC-53's single point is `rf1`). */
export type TransientPointRun = (Rc53Run & { readonly pointId: 'rf1' }) | Rc14PointRun

/** How the dispatcher runs a case: its admitted points (the first the default) and a point runner. */
export interface TransientCase {
  readonly caseId: TransientCaseId
  readonly points: ReadonlyArray<string>
  readonly runPoint: (input: Omit<Rc47PointInput, 'pointId'>, pointId: string, cpu_s: () => number) => TransientPointRun
}

const smokeOf = (option: (name: string) => string | undefined): number | undefined => {
  const s = option('smoke-s')
  if (s === undefined) return undefined
  if (!(Number(s) > 0)) throw new Error(`unsupported: --smoke-s ${s}`)
  return Number(s)
}

/** The case's entry; RC-14 takes its end rule from `endRuleOf`, both take `--smoke-s`. */
export const transientCase = (caseId: TransientCaseId, option: (name: string) => string | undefined): TransientCase => {
  const smoke = smokeOf(option)
  if (caseId === 'RC-53') return { caseId, points: ['rf1'], runPoint: (input, _, cpu_s) => ({ ...runRc53(input, cpu_s, smoke ?? rc53RunLength_s()), pointId: 'rf1' as const }) }
  const rule = endRuleOf(option)
  return { caseId, points: rc14Points, runPoint: (input, pointId, cpu_s) => runRc14Point(input, pointId as Rc14Point, cpu_s, rule, smoke) }
}

/** RC-14's end rule: the owner's n (D2-65) unless `--fall-scans <n> --fall-scans-ruling <id>` (both, tests only). */
export const endRuleOf = (option: (name: string) => string | undefined): Rc14EndRule => {
  const [n, ruling] = [option('fall-scans'), option('fall-scans-ruling')]
  if ((n === undefined) !== (ruling === undefined)) throw new Error('unsupported: --fall-scans and --fall-scans-ruling go together (owner Q-PLAN14-6)')
  return n === undefined ? rc14EndRule() : rc14EndRule(Number(n), ruling!)
}

const injections = (arming: SafetyArming) => [
  ...arming.failures.map(f => ({ kind: 'signal-held' as const, target: f.tag, from_s: f.from_s, label: f.label })),
  ...arming.received.map(r => ({ kind: 'received-stuck' as const, target: `${r.nodeId} ${r.lbTag}`, from_s: r.from_s, label: r.label })),
  ...arming.commands.map(c => ({ kind: 'command' as const, target: c.causeId, from_s: c.at_s })),
]

/** The receipt's S2 fields over the points (fidelity F2, perf with phases, boundary, start, safety, loggedStates,
 * stoppedPoints) and the keys (RC-53: its own; RC-14: `rc14KeysOver`). */
export const transientReceiptFields = (caseId: TransientCaseId, runs: ReadonlyArray<TransientPointRun>, timing: ReadonlyArray<{ readonly wall_s: number; readonly cpu_s: number }> = runs.map(() => ({ wall_s: 0, cpu_s: 0 }))) => {
  const reports = runs.flatMap(r => r.reports), integrator = mergedDiagnostics(reports), total = (f: (r: typeof reports[number]) => number) => reports.reduce((s, r) => s + f(r), 0)
  const runPhase = (r: TransientPointRun) => r.phases.find(p => p.phase === 'run')!
  const budgeted = caseId === 'RC-14' && runs.some(r => r.pointId === 'rf1') ? runs.filter(r => r.pointId === 'rf1') : runs
  const budgetSim = budgeted.reduce((s, r) => s + runPhase(r).simulated_s, 0)
  const perf: CaseReceipt['perf'] = {
    simulated_s: runs.reduce((s, r) => s + r.simulated_s, 0), wall_s: timing.reduce((s, t) => s + t.wall_s, 0), cpu_s: timing.reduce((s, t) => s + t.cpu_s, 0), scans: total(r => r.scans), restarts: total(r => r.restarts),
    newtonIterations: integrator?.newtonIterations ?? 0, jacobianRefreshes: integrator === undefined ? 0 : integrator.refreshes.newtonFailed + integrator.refreshes.rateDegraded + integrator.refreshes.event,
    phases: runs.flatMap(r => r.phases.map(p => ({ pointId: r.pointId, ...p }))), ...(budgetSim > 0 ? { integratorBudget_cpu_s_per_s: budgeted.reduce((s, r) => s + runPhase(r).cpu_s, 0) / budgetSim } : {}),
  }
  const arming = caseId === 'RC-53' ? rc53Arming() : rc14Arming()
  const stoppedPoints = runs.flatMap(r => {
    const s = r.stopped
    if (s === undefined) return []
    const cause = s.kind === 'validity' ? { reasonId: s.event.reasonId, ...(s.event.volumeId === undefined ? {} : { volumeId: s.event.volumeId }), detail: s.event.detail } : { reasonId: 'unsupported', unit: s.unit, detail: s.message }
    return [{ pointId: r.pointId, ...cause, reason: `stopped at t = ${s.t_s} s: ${s.message}`, ...(Number.isFinite(s.t_s) ? { t_s: s.t_s } : {}) }]
  })
  const logged = loggedStatesOver(runs.map(r => ({ pointId: r.pointId, loggedStates: r.loggedStates })))
  const keys = (caseId === 'RC-53' ? runs[0]!.keys : rc14KeysOver(runs as ReadonlyArray<Rc14PointRun>)) as CaseReceipt['keys']
  return {
    fidelity: 'F2', keys, perf, tables: rc47Tables(runs.map(r => r.tableSha256)),
    fields: {
      boundary: { fidelity: 'F0' as const, nodes: [{ volumeId: 'OP01.S.20VA002' as const, reason: 'flow across the F0 boundary at 20VA002' as const }] },
      ...(runs.length === 1 ? { start: runs[0]!.start } : {}),
      safety: { points: runs.map(r => ({ pointId: r.pointId, nodes: r.safety.nodes, injections: injections(arming), ...('end' in r && r.end !== undefined ? { end: { rule: `${r.end.rule.kind} (D2-58)`, fallScans: r.end.rule.fallScans, source: r.end.rule.source, t_s: r.end.t_s } } : {}) })) },
      ...(stoppedPoints.length > 0 ? { stoppedPoints } : {}),
      ...('loggedStates' in logged ? { loggedStates: { ...logged.loggedStates, scope: { label: 'logged-state scope (Q-LOGSCOPE)' as const, rule: 'D2-48 and D2-51: steady-end states, every D-8 class change per face, one sample of every face at each 60 s window boundary and at the run end (sampledAt_s)' } } } : {}),
      [caseId === 'RC-53' ? 'rc53' : 'rc14']: { points: runs.map(r => ({ pointId: r.pointId, simulated_s: r.simulated_s, start: r.start, valves: r.safety.valves, log: r.log })) },
    },
    diagnostics: { points: runs.map((r, k) => ({ pointId: r.pointId, integrator: mergedDiagnostics(r.reports), ...timing[k] })) },
  }
}

/** Run the case's points on the connected RF-1 scenario (compileRc47), each timed; a stop ends its point only. */
export const transientOutcome = async (scenario: { items: unknown[]; config: unknown }, entry: TransientCase, points: ReadonlyArray<string>): Promise<CaseOutcome> => {
  if (points.some(p => !entry.points.includes(p))) throw new Error(`unsupported: --point ${points.join(',')} for ${entry.caseId}; it admits ${entry.points.join(', ')}`)
  const { waivers, ...compiled } = await compileRc47(scenario)
  const runs: TransientPointRun[] = [], timing: Array<{ wall_s: number; cpu_s: number }> = []
  for (const pointId of points) {
    const cpu0 = cpuUsage(), wall0 = performance.now()
    runs.push(entry.runPoint(compiled, pointId, () => cpuSeconds({ user: 0, system: 0 })))
    timing.push({ wall_s: (performance.now() - wall0) / MS_PER_S, cpu_s: cpuSeconds(cpu0) })
  }
  const { fidelity, keys, perf, tables, fields, diagnostics } = transientReceiptFields(entry.caseId, runs, timing)
  return { runs: [], end_s: perf.simulated_s, keys, diagnostics, receipt: { fidelity, perf, tables, fields: { waivers, ...fields } } }
}
