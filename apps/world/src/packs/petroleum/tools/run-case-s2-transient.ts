// The S2 transient cases in the headless runner (LB; interface by SE, xbuild 2026-12-12-s2, unit `interfaces-rc53`; REL
// plan-rc53-rc13-rc14: one dispatcher for the two cases of the same shape, start, arming at t = 0⁺, run to an end rule).
// `--case RC-53` runs kernel/case/rc53.ts at rf1; `--case RC-14 --point RC-50[,rf1]` runs kernel/case/rc14.ts per point
// (REL: RC-50 first) with the owner's end rule (D2-58, Q-PLAN14-6 (a), D2-65 amended: n = rc14FallScans, the band of
// Q-CASE14-2, D2-68: `rc52RelativeChangeLimit` × p) and the cap (D2-67: `rc14Cap`, D2-41's 3 600 s). No smoke or n override
// (REL case-rc53-rc14). `--trace-out <path>` (D2-68): 13PT0011's samples after the last closure are appended to a CSV
// (pointId,t_s,p_Pa; every scan) at each 60 s window, so a run the CPU guard kills leaves its trace. Each point's records go
// into one receipt in RC-52's pattern: keys over the points, perf per phase (integratorBudget from the run alone, SE-R07;
// on RC-14 from rf1 when it ran, RC-13 blocked), the F0 boundary at 20VA002 as context (D2-40), the start residual,
// the safety record (nodes, latches, elements, not-evaluated rows, injections, end), the logged states (D2-48), and a
// stop per point (Rc52Stop's shape, SR-06, D2-54). A validity event or an unsupported at a point's start stops that point
// only (D2-34, D2-54): its keys absent with the stop's reason, the other points run.
import { appendFileSync, writeFileSync } from 'node:fs'
import { cpuUsage } from 'node:process'
import type { CaseReceipt } from '../gates/receipt.ts'
import type { Rc47PointInput } from '../kernel/case/rc47.ts'
import { rc14Arming, rc14Band, rc14Cap, rc14EndRule, rc14KeyNames, rc14KeysOver, rc14Points, runRc14Point, type Rc14Point, type Rc14PointRun, type Rc14Testing, type Rc14TraceSink } from '../kernel/case/rc14.ts'
import { rc53Arming, runRc53, type Rc53Run } from '../kernel/case/rc53.ts'
import type { CaseKeyResult } from '../kernel/case/keys.ts'
import type { SafetyArming } from '../kernel/logic/safety-node.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { MS_PER_S } from '../runtime/clock.ts'
import { UnsupportedError } from '../kernel/unsupported.ts'
import { compileRc47, loggedStatesOver, measuredKeys, rc47Tables, warned } from './run-case-rc47.ts'
import { mergedDiagnostics } from './run-case-rc52.ts'
import { cpuSeconds, type CaseOutcome } from './run-case.ts'

export type TransientCaseId = 'RC-53' | 'RC-14'

/** One point's run, either case (RC-53's single point is `rf1`). */
export type TransientPointRun = (Rc53Run & { readonly pointId: 'rf1' }) | Rc14PointRun
/** A point a validity event (D2-34) or an unsupported (D2-54) stopped at its start: no run there, its keys absent with
 * the stop's reason. */
export interface TransientStartStop { readonly pointId: string; readonly keys: ReadonlyArray<CaseKeyResult>; readonly startStop: ValidityEvent | UnsupportedError }
const ran = (r: TransientPointRun | TransientStartStop): r is TransientPointRun => !('startStop' in r)
const rc53KeyNames = ['rc53ReceivingPressureExceedanceError_Pa', 'rc53SifResponseExceedanceError_s', 'rc53CheckError_count'] as const

/** D2-34, D2-54: the start-stopped point's record, every key of the case absent with the stop's text. */
export const startStopOf = (caseId: TransientCaseId, pointId: string, event: ValidityEvent | UnsupportedError): TransientStartStop =>
  ({ pointId, startStop: event, keys: (caseId === 'RC-53' ? rc53KeyNames : rc14KeyNames).map(key => ({ key, status: 'absent' as const, reason: `stopped at the start: ${event.message}` })) })

/** How the dispatcher runs a case: its admitted points (the first the default) and a point runner. */
export interface TransientCase {
  readonly caseId: TransientCaseId
  readonly points: ReadonlyArray<string>
  readonly runPoint: (input: Omit<Rc47PointInput, 'pointId'>, pointId: string, cpu_s: () => number) => TransientPointRun
}

/** D2-68: the `--trace-out` sidecar: the file is created with its header now, and each point's samples appended as its
 * run streams them. */
export const traceSidecar = (path: string): ((pointId: string) => Rc14TraceSink) => {
  writeFileSync(path, 'pointId,t_s,p_Pa\n')
  return pointId => samples => appendFileSync(path, samples.map(([t, p]) => `${pointId},${t},${p}\n`).join(''))
}

/** The case's entry: RC-53 at rf1; RC-14 with the ruled cap (D2-67), the owner's end rule with the ruled band (D2-68)
 * and, given `traceOut`, the trace sidecar. */
export const transientCase = (caseId: TransientCaseId, options: { readonly traceOut?: string | undefined; readonly testing?: Rc14Testing | undefined } = {}): TransientCase => {
  if (caseId === 'RC-53') return { caseId, points: ['rf1'], runPoint: (input, _, cpu_s) => ({ ...runRc53(input, cpu_s), pointId: 'rf1' as const }) }
  const cap = rc14Cap(), rule = rc14EndRule(rc14Band()), sidecar = options.traceOut === undefined ? undefined : traceSidecar(options.traceOut)
  return { caseId, points: rc14Points, runPoint: (input, pointId, cpu_s) => runRc14Point(input, pointId as Rc14Point, cpu_s, cap, rule, sidecar?.(pointId), options.testing) }
}

const injections = (arming: SafetyArming) => [
  ...arming.failures.map(f => ({ kind: 'signal-held' as const, target: f.tag, from_s: f.from_s, label: f.label })),
  ...arming.received.map(r => ({ kind: 'received-stuck' as const, target: `${r.nodeId} ${r.lbTag}`, from_s: r.from_s, label: r.label })),
  ...arming.commands.map(c => ({ kind: 'command' as const, target: c.causeId, from_s: c.at_s })),
]

/** The receipt's S2 fields over the points (fidelity F2, perf with phases, boundary, start, safety, loggedStates,
 * stoppedPoints) and the keys (RC-53: its own; RC-14: `rc14KeysOver`). */
export const transientReceiptFields = (caseId: TransientCaseId, all: ReadonlyArray<TransientPointRun | TransientStartStop>, timing: ReadonlyArray<{ readonly wall_s: number; readonly cpu_s: number }> = all.map(() => ({ wall_s: 0, cpu_s: 0 }))) => {
  const runs = all.filter(ran), reports = runs.flatMap(r => r.reports), integrator = mergedDiagnostics(reports), total = (f: (r: typeof reports[number]) => number) => reports.reduce((s, r) => s + f(r), 0)
  const runPhase = (r: TransientPointRun) => r.phases.find(p => p.phase === 'run')!
  const budgeted = caseId === 'RC-14' && runs.some(r => r.pointId === 'rf1') ? runs.filter(r => r.pointId === 'rf1') : runs
  const budgetSim = budgeted.reduce((s, r) => s + runPhase(r).simulated_s, 0)
  const perf: CaseReceipt['perf'] = {
    simulated_s: runs.reduce((s, r) => s + r.simulated_s, 0), wall_s: timing.reduce((s, t) => s + t.wall_s, 0), cpu_s: timing.reduce((s, t) => s + t.cpu_s, 0), scans: total(r => r.scans), restarts: total(r => r.restarts),
    newtonIterations: integrator?.newtonIterations ?? 0, jacobianRefreshes: integrator === undefined ? 0 : integrator.refreshes.newtonFailed + integrator.refreshes.rateDegraded + integrator.refreshes.event,
    phases: runs.flatMap(r => r.phases.map(p => ({ pointId: r.pointId, ...p }))), ...(budgetSim > 0 ? { integratorBudget_cpu_s_per_s: budgeted.reduce((s, r) => s + runPhase(r).cpu_s, 0) / budgetSim } : {}),
  }
  const arming = caseId === 'RC-53' ? rc53Arming() : rc14Arming()
  const stoppedPoints = all.flatMap((r): NonNullable<CaseReceipt['stoppedPoints']> => {
    if (!ran(r)) {
      const e = r.startStop
      const cause = e instanceof UnsupportedError ? { reasonId: 'unsupported', unit: e.unit, detail: e.message } : { reasonId: e.reasonId, ...(e.volumeId === undefined ? {} : { volumeId: e.volumeId }), detail: e.detail }
      return [{ pointId: r.pointId, ...cause, reason: `stopped at the start: ${e.message}`, t_s: 0 }]
    }
    const s = r.stopped
    if (s === undefined) return []
    const cause = s.kind === 'validity' ? { reasonId: s.event.reasonId, ...(s.event.volumeId === undefined ? {} : { volumeId: s.event.volumeId }), detail: s.event.detail } : { reasonId: s.kind, unit: s.unit, detail: s.message }
    return [{ pointId: r.pointId, ...cause, reason: `stopped at t = ${s.t_s} s: ${s.message}`, ...(Number.isFinite(s.t_s) ? { t_s: s.t_s } : {}) }]
  })
  const logged = loggedStatesOver(runs.map(r => ({ pointId: r.pointId, loggedStates: r.loggedStates })))
  const keys = measuredKeys((caseId === 'RC-53' ? all[0]!.keys : rc14KeysOver(all as ReadonlyArray<Pick<Rc14PointRun, 'pointId' | 'keys'>>)) as CaseReceipt['keys'], runs)
  return {
    fidelity: 'F2', keys, perf, tables: rc47Tables(runs.map(r => r.tableSha256)),
    fields: {
      boundary: { fidelity: 'F0' as const, nodes: [{ volumeId: 'OP01.S.20VA002' as const, reason: 'flow across the F0 boundary at 20VA002' as const }] },
      ...(all.length === 1 && runs.length === 1 ? { start: runs[0]!.start } : {}),
      safety: { points: runs.map(r => ({ pointId: r.pointId, nodes: r.safety.nodes, injections: injections(arming), ...('end' in r && r.end !== undefined ? { end: { rule: `${r.end.rule.kind} (D2-58, D2-65 amended)`, fallScans: r.end.rule.fallScans, band: { ...r.end.rule.band }, confirmedBy: r.end.confirmedBy, source: r.end.rule.source, t_s: r.end.t_s } } : {}) })) },
      ...(stoppedPoints.length > 0 ? { stoppedPoints } : {}),
      ...('loggedStates' in logged ? { loggedStates: { ...logged.loggedStates, scope: { label: 'logged-state scope (Q-LOGSCOPE)' as const, rule: 'D2-48 and D2-51: steady-end states, every D-8 class change per face, one sample of every face at each 60 s window boundary and at the run end (sampledAt_s)' } } } : {}),
      [caseId === 'RC-53' ? 'rc53' : 'rc14']: { points: runs.map(r => ({ pointId: r.pointId, simulated_s: r.simulated_s, start: r.start, valves: r.safety.valves, log: r.log, ...('trace' in r && r.trace !== undefined ? { trace: r.trace } : {}) })) },
    },
    diagnostics: { points: all.map((r, k) => ({ pointId: r.pointId, ...(ran(r) ? { integrator: mergedDiagnostics(r.reports), ...warned(r) } : {}), ...timing[k] })) },
  }
}

/** Run the case's points on the connected RF-1 scenario (compileRc47), each timed; a stop ends its point only, a
 * validity event or an unsupported at a point's start included (D2-34, D2-54); any other error propagates. */
export const transientOutcome = async (scenario: { items: unknown[]; config: unknown }, entry: TransientCase, points: ReadonlyArray<string>): Promise<CaseOutcome> => {
  if (points.some(p => !entry.points.includes(p))) throw new Error(`unsupported: --point ${points.join(',')} for ${entry.caseId}; it admits ${entry.points.join(', ')}`)
  const { waivers, ...compiled } = await compileRc47(scenario)
  const runs: Array<TransientPointRun | TransientStartStop> = [], timing: Array<{ wall_s: number; cpu_s: number }> = []
  for (const pointId of points) {
    const cpu0 = cpuUsage(), wall0 = performance.now()
    try { runs.push(entry.runPoint(compiled, pointId, () => cpuSeconds({ user: 0, system: 0 }))) } catch (error) {
      if (!(error instanceof ValidityEvent || error instanceof UnsupportedError)) throw error
      runs.push(startStopOf(entry.caseId, pointId, error))
    }
    timing.push({ wall_s: (performance.now() - wall0) / MS_PER_S, cpu_s: cpuSeconds(cpu0) })
  }
  const { fidelity, keys, perf, tables, fields, diagnostics } = transientReceiptFields(entry.caseId, runs, timing)
  return { runs: [], end_s: perf.simulated_s, keys, diagnostics, receipt: { fidelity, perf, tables, fields: { waivers, ...fields } } }
}
