// RC-52 in the headless case runner (NUM, code-rc52; fix-rc52): `--case RC-52 --end RC-48[,RC-49]` runs each rate end
// through kernel/case/rc52.ts on the connected RF-1 scenario (compileRc47) and joins them into one receipt in RC-47's
// pattern (SR-04): keys over the ends (the level key's elements per end; the alarm key one case-wide element, the count
// summed over both ends, SR-03), perf with each phase's CPU (integratorBudget from the run alone, SE-R07), the F0
// boundary at 20VA002 and 27VG001 (D2-08, D2-12; SR-10), the window record per end (D2-07 (ii)), the logged states with
// their scope (D2-48), and each end's log. A validity event stops its end: the end's keys are absent with RC-52's own
// wording (SR-06), its records up to the stop kept; an unsupported at the line-search floor stops it the same way, named
// by its unit at the last accepted step (D2-54). Both ends are always listed: an end the owner ruled not to run
// (rc52EndsNotRun, D2-56) is recorded with its ruling, its keys absent with the ruling's reason.
import type { CaseReceipt } from '../gates/receipt.ts'
import { rc52Ends, rc52EndsNotRun, type Rc52End, type Rc52EndRun, type Rc52NotRun, type Rc52Stop } from '../kernel/case/rc52.ts'
import type { F2AdvanceReport, F2Diagnostics } from '../kernel/network/integrator-f2.ts'
import { mergeLeftOut } from '../kernel/properties/traces.ts'
import type { ValidityEvent } from '../kernel/properties/validity.ts'
import { loggedStatesOver, rc47KeysOver, measuredKeys, rc47Tables, warned } from './run-case-rc47.ts'

/** `--end`: a comma list of rc52Ends (RC-48 first, D2-41; a ruling comes before RC-49). */
export const rc52EndsOf = (ends: string | undefined): ReadonlyArray<Rc52End> => {
  const list = (ends ?? '').split(',')
  if (list.some(e => !rc52Ends.includes(e as Rc52End)) || new Set(list).size !== list.length) throw new Error(`unsupported: --end ${ends ?? '(none)'} for RC-52; it admits ${rc52Ends.join(', ')} (comma list)`)
  return list as ReadonlyArray<Rc52End>
}

/** The integrator diagnostics of a run's advances in one: counts summed, `max…`/`worst…` the largest, the smallest α^g. */
export const mergedDiagnostics = (reports: ReadonlyArray<F2AdvanceReport>): F2Diagnostics | undefined => reports.map(r => r.diagnostics).reduce<F2Diagnostics | undefined>((a, b) => {
  if (a === undefined) return b
  const sum = <T extends Readonly<Record<string, number>>>(x: T, y: T): T => Object.fromEntries(Object.keys(x).map(k => [k, x[k]! + y[k]!])) as T
  const appearance = new Map(a.phaseAppearance.map(p => [p.volumeId, p.count]))
  for (const p of b.phaseAppearance) appearance.set(p.volumeId, (appearance.get(p.volumeId) ?? 0) + p.count)
  return {
    ...sum({ bdf1Steps: a.bdf1Steps, bdf2Steps: a.bdf2Steps, newtonIterations: a.newtonIterations, residualEvaluations: a.residualEvaluations, jacobianBuilds: a.jacobianBuilds, jacobianReuses: a.jacobianReuses, dampedIterates: a.dampedIterates, shortenedToZero: a.shortenedToZero, predictorFallbacks: a.predictorFallbacks }, { bdf1Steps: b.bdf1Steps, bdf2Steps: b.bdf2Steps, newtonIterations: b.newtonIterations, residualEvaluations: b.residualEvaluations, jacobianBuilds: b.jacobianBuilds, jacobianReuses: b.jacobianReuses, dampedIterates: b.dampedIterates, shortenedToZero: b.shortenedToZero, predictorFallbacks: b.predictorFallbacks }),
    maxNewtonIterationsPerStep: Math.max(a.maxNewtonIterationsPerStep, b.maxNewtonIterationsPerStep), worstContraction: Math.max(a.worstContraction, b.worstContraction), maxScaledResidual: Math.max(a.maxScaledResidual, b.maxScaledResidual),
    refreshes: sum(a.refreshes, b.refreshes), donorSwitches: sum(a.donorSwitches, b.donorSwitches),
    phaseAppearance: [...appearance].map(([volumeId, count]) => ({ volumeId, count })), minimumGasFraction: Math.min(a.minimumGasFraction, b.minimumGasFraction),
    ...(a.leftOut === undefined || b.leftOut === undefined ? {} : { leftOut: mergeLeftOut(a.leftOut, b.leftOut) }),
  }
}, undefined)

/** SR-06 (D2-34's pattern): the wording an RC-52 end's stop leads with. E-6 at 20VA002 after the step is a boot drain
 * of the step, not RC-47's hot-reference ruling; an unsupported after the step (D2-54) leads with its instant. */
export const rc52StopWording = (end: Rc52End, cause: Pick<Rc52Stop, 'kind'> & { readonly event?: ValidityEvent }, t_s: number | undefined): string | undefined =>
  t_s === undefined ? undefined
    : cause.kind === 'unsupported' ? `stopped at t = ${t_s} s after the step`
      : cause.event?.reasonId === 'layer-lost' && cause.event.volumeId === 'OP01.S.20VA002' ? `E-6 layer-lost at 20VA002 at t = ${t_s} s after the step to ${end} (W2-31; CR-46)` : undefined

/** One end: the kernel's run, the event that stopped its start (nothing ran), or the owner's ruling not to run it (D2-56), with its timing. */
export interface Rc52EndOutcome { readonly end: Rc52End; readonly run: Rc52EndRun | ValidityEvent | { readonly notRun: Rc52NotRun }; readonly wall_s: number; readonly cpu_s: number }
const ranOf = (o: Rc52EndOutcome): o is Rc52EndOutcome & { run: Rc52EndRun } => 'keys' in o.run
const notRunOf = (o: Rc52EndOutcome): o is Rc52EndOutcome & { run: { notRun: Rc52NotRun } } => 'notRun' in o.run
/** The end's stop as the receipt records it (SR-06, D2-54), or undefined when it ran through or was not run. */
const stopOf = (o: Rc52EndOutcome) => {
  if (notRunOf(o)) return undefined
  const stop: Rc52Stop | undefined = ranOf(o) ? o.run.stopped : { kind: 'validity', event: o.run as ValidityEvent, message: (o.run as ValidityEvent).message, t_s: Number.NaN }
  if (stop === undefined) return undefined
  const t_s = ranOf(o) ? stop.t_s : undefined, wording = rc52StopWording(o.end, stop, t_s)
  return { stop, t_s, reason: `${wording === undefined ? '' : `${wording}: `}${stop.message}` }
}
const keyNames = ['rc52LevelDeviationError_m', 'rc52AlarmLimitExcursionError_count'] as const
const alarmKey = 'rc52AlarmLimitExcursionError_count'

/** The RC-52 keys over the ends: an end stopped or not steady leaves a key absent with its reason. The level key's
 * elements are per end (an end not run is missing at the gate); the alarm key is case-wide over both rate steps
 * (op01-rc-reference-outputs-s2#rc52): one element with no point, the counts summed, absent until both ends ran. An
 * end not run by ruling (D2-56) adds its reason to every absent key and to the alarm key's. */
export const rc52KeysOver = (ends: ReadonlyArray<Rc52EndOutcome>): CaseReceipt['keys'] => {
  const perEnd = ends.filter(o => !notRunOf(o)).map(o => {
    const stop = stopOf(o)
    if (stop === undefined) return { pointId: o.end, keys: (o.run as Rc52EndRun).keys }
    const reason = stop.t_s === undefined ? `at the start: ${stop.reason}` : stop.reason
    return { pointId: o.end, keys: keyNames.map(key => ({ key, status: 'absent' as const, reason })) }
  })
  const notRun = ends.filter(notRunOf).map(o => `${o.end}: ${o.run.notRun.reason}`)
  const joined = perEnd.length > 0 ? rc47KeysOver(perEnd as Parameters<typeof rc47KeysOver>[0]) : keyNames.map(key => ({ key, status: 'absent' as const, reason: notRun.join('; ') }))
  const missing = rc52Ends.flatMap(e => (ends.some(o => o.end === e && !notRunOf(o)) ? [] : [notRun.find(r => r.startsWith(`${e}: `)) ?? `${e} not run`]))
  return joined.map(k => {
    if (k.status === 'absent') return perEnd.length > 0 && notRun.length > 0 ? { ...k, reason: [k.reason, ...notRun].join('; ') } : k
    if (k.key !== alarmKey) return k
    const counts = k.elements.map(e => `${e.fieldLifePoint} ${e.error}`).join(', ')
    if (missing.length > 0) return { key: k.key, status: 'absent' as const, reason: `case-wide over both rate steps: ${missing.join('; ')} (per end: ${counts})` }
    const total = k.elements.reduce((s, e) => s + e.error, 0)
    return { ...k, value: total, elements: [{ error: total }] }
  })
}

/** The receipt fields of RC-52 over its ends (everything but case, pin, commit, pages and commands). */
export const rc52ReceiptFields = (ends: ReadonlyArray<Rc52EndOutcome>) => {
  const runs = ends.filter(ranOf).map(o => ({ ...o, run: o.run }))
  const reports = runs.flatMap(o => o.run.reports), integrator = mergedDiagnostics(reports)
  const total = (f: (r: F2AdvanceReport) => number) => reports.reduce((s, r) => s + f(r), 0)
  const simulated_s = runs.reduce((s, o) => s + o.run.simulated_s, 0), runCpu = runs.reduce((s, o) => s + o.run.phases.find(p => p.phase === 'run')!.cpu_s, 0)
  const perf: CaseReceipt['perf'] = {
    simulated_s, wall_s: ends.reduce((s, o) => s + o.wall_s, 0), cpu_s: ends.reduce((s, o) => s + o.cpu_s, 0), scans: total(r => r.scans), restarts: total(r => r.restarts),
    newtonIterations: integrator?.newtonIterations ?? 0, jacobianRefreshes: integrator === undefined ? 0 : integrator.refreshes.newtonFailed + integrator.refreshes.rateDegraded + integrator.refreshes.event,
    phases: runs.flatMap(o => o.run.phases.map(p => ({ pointId: o.end, ...p }))), ...(simulated_s > 0 ? { integratorBudget_cpu_s_per_s: runCpu / simulated_s } : {}),
  }
  const stopped = ends.flatMap(o => {
    const at = stopOf(o)
    if (at === undefined) return []
    const cause = at.stop.kind === 'validity'
      ? { reasonId: at.stop.event.reasonId, ...(at.stop.event.volumeId === undefined ? {} : { volumeId: at.stop.event.volumeId }), detail: at.stop.event.detail }
      : { reasonId: 'unsupported', unit: at.stop.unit, detail: at.stop.message }
    return [{ pointId: o.end, ...cause, reason: at.reason, ...(at.t_s === undefined ? {} : { t_s: at.t_s }) }]
  })
  const notRun = ends.filter(notRunOf).map(o => ({ pointId: o.end, ruling: o.run.notRun.ruling, reason: o.run.notRun.reason }))
  const logged = loggedStatesOver(runs.map(o => ({ pointId: o.end, loggedStates: o.run.loggedStates })))
  return {
    fidelity: 'F2', keys: measuredKeys(rc52KeysOver(ends), runs.map(o => o.run)), perf, tables: rc47Tables(runs.map(o => o.run.tableSha256)),
    fields: {
      ...(runs.length === 0 ? {} : { boundary: { fidelity: 'F0' as const, nodes: [
        { volumeId: 'OP01.S.20VA002' as const, reason: 'flow across the F0 boundary at 20VA002' as const },
        { volumeId: 'OP01.S.27VG001' as const, reason: 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)' as const },
      ] } }),
      points: runs.map(o => ({ pointId: o.end, steadiness: o.run.steadiness, start: o.run.start })),
      ...(stopped.length > 0 ? { stoppedPoints: stopped } : {}),
      ...(notRun.length > 0 ? { notRunPoints: notRun } : {}),
      ...('loggedStates' in logged ? { loggedStates: { ...logged.loggedStates, scope: { label: 'logged-state scope (Q-LOGSCOPE)' as const, rule: 'D2-48 and D2-51: steady-end states, every D-8 class change per face, one sample of every face at each 60 s window boundary (sampledAt_s), and of the states with a phase β within a factor 10 of a D-8 threshold, per volume per window the first and the one closest to a threshold (near-boundary sample (Q-NEARCOST); a steady solve keeps every such state); counts per reason in rc52.ends[].loggedStates_byReason' } } } : {}),
      rc52: { ends: ends.map(o => (notRunOf(o) ? { end: o.end, notRun: o.run.notRun } : ranOf(o) ? rc52EndRecord(o.run) : { end: o.end, stoppedAtStart: true as const })) },
    },
    diagnostics: { ends: ends.map(o => ({ end: o.end, integrator: ranOf(o) ? mergedDiagnostics(o.run.reports) : undefined, ...(ranOf(o) ? warned(o.run) : {}), wall_s: o.wall_s, cpu_s: o.cpu_s })) },
  }
}

/** One run end's record under `rc52.ends`: its windows, alarms, log and logged-state counts, and its stop (SR-06, D2-54). */
const rc52EndRecord = (run: Rc52EndRun) => ({
  end: run.end, ...(run.stopped === undefined ? {} : { stopped: { kind: run.stopped.kind, t_s: run.stopped.t_s, message: run.stopped.message, ...(run.stopped.kind === 'unsupported' ? { unit: run.stopped.unit } : {}) } }),
  windows: run.windows, alarms: run.alarms, log: run.log, loggedStates_count: run.loggedStates.length,
  loggedStates_byReason: Object.fromEntries([...new Set(run.loggedStates.flatMap(s => s.logged))].map(r => [r, run.loggedStates.filter(s => s.logged.includes(r)).length])),
})
