// RC-52 in the headless case runner (NUM, code-rc52): `--case RC-52 --end RC-48|RC-49` runs one rate end through
// kernel/case/rc52.ts on the connected RF-1 scenario (compileRc47) and assembles its receipt fields in RC-47's pattern:
// keys, perf with each phase's CPU (integratorBudget from the run alone, SE-R07), the F0 boundary at 20VA002 (D2-08),
// the window record per end (D2-07 (ii)), and the case's log (the window trend, alarm transitions, producers, 20PV5001,
// MP p, T and gas draw). A validity event stops the end: its keys are absent with the event's reason (D2-34's wording
// for E-6 at 20VA002 at RC-49).
import type { CaseReceipt } from '../gates/receipt.ts'
import { rc52Ends, type Rc52End, type Rc52EndRun, type Rc52Key } from '../kernel/case/rc52.ts'
import type { F2AdvanceReport, F2Diagnostics } from '../kernel/network/integrator-f2.ts'
import type { ValidityEvent } from '../kernel/properties/validity.ts'
import { loggedStatesOver, rc47StopRulings, rc47Tables } from './run-case-rc47.ts'

/** `--end`: one of rc52Ends (RC-48 first, D2-41; a ruling comes before RC-49). */
export const rc52EndOf = (end: string | undefined): Rc52End => {
  if (!rc52Ends.includes(end as Rc52End)) throw new Error(`unsupported: --end ${end ?? '(none)'} for RC-52; it admits ${rc52Ends.join(', ')}`)
  return end as Rc52End
}

/** The integrator diagnostics of a run's advances in one: counts summed, `max…`/`worst…` the largest, the smallest α^g. */
export const mergedDiagnostics = (reports: ReadonlyArray<F2AdvanceReport>): F2Diagnostics | undefined => reports.map(r => r.diagnostics).reduce<F2Diagnostics | undefined>((a, b) => {
  if (a === undefined) return b
  const sum = <T extends Readonly<Record<string, number>>>(x: T, y: T): T => Object.fromEntries(Object.keys(x).map(k => [k, x[k]! + y[k]!])) as T
  const appearance = new Map(a.phaseAppearance.map(p => [p.volumeId, p.count]))
  for (const p of b.phaseAppearance) appearance.set(p.volumeId, (appearance.get(p.volumeId) ?? 0) + p.count)
  return {
    ...sum({ bdf1Steps: a.bdf1Steps, bdf2Steps: a.bdf2Steps, newtonIterations: a.newtonIterations, residualEvaluations: a.residualEvaluations, jacobianBuilds: a.jacobianBuilds, jacobianReuses: a.jacobianReuses, dampedIterates: a.dampedIterates }, { bdf1Steps: b.bdf1Steps, bdf2Steps: b.bdf2Steps, newtonIterations: b.newtonIterations, residualEvaluations: b.residualEvaluations, jacobianBuilds: b.jacobianBuilds, jacobianReuses: b.jacobianReuses, dampedIterates: b.dampedIterates }),
    maxNewtonIterationsPerStep: Math.max(a.maxNewtonIterationsPerStep, b.maxNewtonIterationsPerStep), worstContraction: Math.max(a.worstContraction, b.worstContraction), maxScaledResidual: Math.max(a.maxScaledResidual, b.maxScaledResidual),
    refreshes: sum(a.refreshes, b.refreshes), donorSwitches: sum(a.donorSwitches, b.donorSwitches),
    phaseAppearance: [...appearance].map(([volumeId, count]) => ({ volumeId, count })), minimumGasFraction: Math.min(a.minimumGasFraction, b.minimumGasFraction),
  }
}, undefined)

/** The receipt fields of one RC-52 end (everything but case, pin, commit, pages and commands); a stopped end gives its
 * absent keys and its stop only. */
export const rc52ReceiptFields = (end: Rc52End, run: Rc52EndRun | ValidityEvent, wall_s: number, cpu_s: number) => {
  if (!('keys' in run)) {
    const ruling = rc47StopRulings.find(r => r.pointId === end && r.reasonId === run.reasonId && r.volumeId === run.volumeId)?.ruling
    const reason = `${ruling === undefined ? '' : `${ruling}: `}${run.message}`
    return {
      fidelity: 'F2', keys: ['rc52LevelDeviationError_m', 'rc52AlarmLimitExcursionError_count'].map(key => ({ key, status: 'absent' as const, reason })),
      perf: { simulated_s: 0, wall_s, cpu_s, scans: 0, restarts: 0 }, tables: [],
      fields: { stoppedPoints: [{ pointId: end, reasonId: run.reasonId, ...(run.volumeId === undefined ? {} : { volumeId: run.volumeId }), detail: run.detail, reason }] },
      diagnostics: { end, wall_s, cpu_s },
    }
  }
  const total = (f: (r: F2AdvanceReport) => number) => run.reports.reduce((s, r) => s + f(r), 0)
  const integrator = mergedDiagnostics(run.reports)
  const runCpu = run.phases.find(p => p.phase === 'run')!.cpu_s
  const perf: CaseReceipt['perf'] = {
    simulated_s: run.simulated_s, wall_s, cpu_s, scans: total(r => r.scans), restarts: total(r => r.restarts),
    newtonIterations: integrator?.newtonIterations ?? 0, jacobianRefreshes: integrator === undefined ? 0 : integrator.refreshes.newtonFailed + integrator.refreshes.rateDegraded + integrator.refreshes.event,
    phases: run.phases.map(p => ({ pointId: end, ...p })), ...(run.simulated_s > 0 ? { integratorBudget_cpu_s_per_s: runCpu / run.simulated_s } : {}),
  }
  return {
    fidelity: 'F2', keys: run.keys.map(k => ({ ...k })) as ReadonlyArray<Rc52Key>, perf, tables: rc47Tables([run.tableSha256]),
    fields: {
      boundary: { fidelity: 'F0' as const, nodes: [{ volumeId: 'OP01.S.20VA002', reason: 'flow across the F0 boundary at 20VA002' }] },
      steadiness: run.steadiness, start: run.start, points: [{ pointId: end, steadiness: run.steadiness, start: run.start }],
      ...loggedStatesOver([{ pointId: end, loggedStates: run.loggedStates }]),
      rc52: { end, windows: run.windows, alarms: run.alarms, log: run.log },
    },
    diagnostics: { end, integrator, wall_s, cpu_s },
  }
}
