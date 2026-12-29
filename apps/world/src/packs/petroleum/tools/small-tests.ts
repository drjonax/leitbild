// The small tests of the solver's edges (testing only; the owner's step 2 of 29 Dec 2026), on the plants of
// small-plants.ts. A test that ends with a stop is a result, not a failure: the message is recorded.
// Usage (from apps/world): bun run src/packs/petroleum/tools/small-tests.ts [test ...] [options]; no name runs all, --list names them.
//   --newton <f>       the Newton limit times f (1, 10, 100)
//   --cells <n>        seabed cells (3);  --riser-cells <n>  cells per riser (2);  each spool is one cell
//   --steps <1|2>      steps per scan (2: BDF1 then BDF2; 1: BDF1)
//   --scan <s>         scan period (0.1); the logic is read at it and the solver restarts at it
//   --calm-step <s>    in the calm stretches only: step length, a whole number of scans; one BDF1 step (--steps 1) or two
//                      halves (--steps 2), the logic read at its end
//   --low-drop <Pa>    TRIAL: the links' small-drop limit Δp_reg in place of the page's 5 Pa
//   --blend-donor <Pa> TRIAL: within this pressure difference the line's end links carry both sides' fluid at once, smoothly
//   --step <s>         TRIAL: in calm stretches, found by the solver itself, one step over several scans, at most s seconds; the logic
//                      still scans every period, and the step ends where anything changes
//   --step-error <s>   TRIAL: the error a long step may have, seconds of the feed (0.05)
//   --flash <f>        TRIAL: the flash limit times f (1); inside it a flash still goes on to round-off
//   --warn-freezing    TRIAL: the freezing rule warns once and the run goes on
//   --refresh-link     TRIAL: a slow Newton whose worst rows are at one link rebuilds only that link's two volumes' columns first
//   --trace <file>     every scan's readings, as CSV
//   --max-cpu <s>      a test that has used this much computing time is cut and reported as such (300)
//   --json <file>      the results as JSON;  --quiet  one line per test
// Speed is simulated seconds per second of this process's CPU, for busy and calm stretches apart; the start isn't in it.
import { writeFileSync } from 'node:fs'
import { setTrialDonorBlend, setTrialLowDropLimit } from '../kernel/equipment/low-drop.ts'
import { createBdf2Integrator, trialLongStepDefaults, type Bdf2Options, type F2AdvanceReport, type F2Integrator } from '../kernel/network/integrator-f2.ts'
import { op01SHubInlet } from '../blocks/op01-s-hub-inlet.ts'
import type { AbsentLayer } from '../kernel/network/field.ts'
import { setTrialFreezingWarnings } from '../kernel/properties/freezing.ts'
import { molarMassesAtPin } from '../kernel/properties/molar-mass.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { UnsupportedError } from '../kernel/unsupported.ts'
import { buildSmallPlant, hubLoops, hubValves, type PlantEvent, type SmallPlant, type TestLimit } from './small-plants.ts'

type Kind = 'busy' | 'calm'
interface SmallTest {
  readonly what: string
  readonly line: boolean
  readonly limits: ReadonlyArray<TestLimit>
  readonly script: ReadonlyArray<{ readonly at_s: number; readonly act: (plant: SmallPlant) => void }>
  /** Consecutive stretches, each to `to_s`. */
  readonly stretches: ReadonlyArray<{ readonly kind: Kind; readonly to_s: number }>
  /** What has to be true at the end for the test to have shown its edge. */
  readonly shows: string
}

const hub = 'OP01.S.20VA005', source = 'OP01.CG.production-manifold'
const level = (key: 'levelAlarmLow_m' | 'levelTripLow_m' | 'levelAlarmHigh_m'): number => op01SHubInlet.get(key)
const levelLimits: ReadonlyArray<TestLimit> = [
  { id: 'hub level low', variableId: `level.${hub}`, direction: 'low', limit: level('levelAlarmLow_m') },
  { id: 'hub level low-low', variableId: `level.${hub}`, direction: 'low', limit: level('levelTripLow_m'), trip: p => p.close(hubValves.oil) },
]
const tests: Readonly<Record<string, SmallTest>> = {
  'valve-shuts': {
    what: 'the inlet valve 20XV5003 shuts on a flowing line; the pressure rises and trips the feed; the flow in the line dies out', line: true,
    limits: [{ id: 'source pressure high', variableId: `pressure.${source}`, direction: 'high', limit: 5.1e6 }, { id: 'source pressure high-high', variableId: `pressure.${source}`, direction: 'high', limit: 5.3e6, trip: p => p.feed(0) }, ...levelLimits], // xbuild:literal test values
    script: [{ at_s: 10, act: p => p.close(hubValves.inlet) }], // xbuild:literal test value
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 130 }, { kind: 'calm', to_s: 300 }], shows: 'zero flow through a shut valve', // xbuild:literal test values
  },
  'control-valve-shuts': {
    what: 'as valve-shuts, but the inlet choke 20HV5001 is driven shut over its stroke', line: true,
    limits: [{ id: 'source pressure high', variableId: `pressure.${source}`, direction: 'high', limit: 5.1e6 }, { id: 'source pressure high-high', variableId: `pressure.${source}`, direction: 'high', limit: 5.3e6, trip: p => p.feed(0) }, ...levelLimits], // xbuild:literal test values
    script: [{ at_s: 10, act: p => p.inletChoke(0) }], // xbuild:literal test value
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 130 }, { kind: 'calm', to_s: 300 }], shows: 'a control valve at its closed stop', // xbuild:literal test values
  },
  'pipe-dries-out': {
    what: 'the feed changes to warm dry gas at twice the rate; the liquid is swept out and the rest boils off', line: true, limits: levelLimits,
    script: [{ at_s: 10, act: p => p.feed(2, true) }], // xbuild:literal test values
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 600 }, { kind: 'calm', to_s: 1200 }], shows: 'line cells without liquid', // xbuild:literal test values
  },
  'vessel-blows-down': {
    what: 'the slug catcher is shut in and blown down to the flare', line: false,
    limits: [{ id: 'hub pressure low', variableId: `pressure.${hub}`, direction: 'low', limit: 3.5e6 }, { id: 'hub pressure below 7 bar', variableId: `pressure.${hub}`, direction: 'low', limit: 7e5 }, ...levelLimits], // xbuild:literal test values
    script: [{ at_s: 10, act: p => { p.feed(0); for (const loop of hubLoops) p.manual(loop); for (const v of [hubValves.oil, hubValves.water, hubValves.gas]) p.close(v); p.blowdown(0.6) } }], // xbuild:literal test values
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 310 }, { kind: 'calm', to_s: 900 }], shows: 'a vessel at the flare pressure', // xbuild:literal test values
  },
  'flow-reverses': {
    what: 'the feed stops and the source is vented, so the line and the hub flow back; the vent is shut again', line: true, limits: levelLimits,
    script: [{ at_s: 10, act: p => { p.feed(0); p.manual(hubLoops[0]); p.vent(0.4) } }, { at_s: 70, act: p => p.vent(0) }], // xbuild:literal test values
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 130 }, { kind: 'calm', to_s: 300 }], shows: 'negative flow in the line, then equal pressures', // xbuild:literal test values
  },
  'line-restarts': {
    what: 'the line is shut in at the hub with the feed stopped, stands, and starts again', line: true,
    limits: [{ id: 'source pressure high-high', variableId: `pressure.${source}`, direction: 'high', limit: 5.6e6, trip: p => p.feed(0) }, ...levelLimits], // xbuild:literal test value
    script: [{ at_s: 10, act: p => { p.feed(0); p.close(hubValves.inlet) } }, { at_s: 310, act: p => p.open(hubValves.inlet) }, { at_s: 320, act: p => p.feed(0.5) }, { at_s: 380, act: p => p.feed(1) }], // xbuild:literal test values
    stretches: [{ kind: 'calm', to_s: 10 }, { kind: 'busy', to_s: 70 }, { kind: 'calm', to_s: 310 }, { kind: 'busy', to_s: 500 }, { kind: 'calm', to_s: 900 }], shows: 'flow back at the start\'s rate', // xbuild:literal test values
  },
}

export interface SmallTestOptions { readonly newton: number; readonly cells: number; readonly riserCells: number; readonly steps: 1 | 2; readonly scan_s: number; readonly calmStep_s?: number | undefined; readonly maxCpu_s: number; readonly lowDrop_Pa?: number | undefined; readonly blendDonor_Pa?: number | undefined; readonly warnFreezing?: boolean | undefined; readonly trace?: string | undefined; readonly flash?: number | undefined; readonly step_s?: number | undefined; readonly stepError_s?: number | undefined; readonly refreshLink?: boolean | undefined }
class TooSlow extends Error {}
interface Work { simulated_s: number; cpu_s: number; steps: number; newtonIterations: number; jacobianBuilds: number; linkRebuilds: number; longSteps: number; cutSteps: number; repeatedSteps: number; nearLimit: number; evaluations: number }
const noWork = (): Work => ({ simulated_s: 0, cpu_s: 0, steps: 0, newtonIterations: 0, jacobianBuilds: 0, linkRebuilds: 0, longSteps: 0, cutSteps: 0, repeatedSteps: 0, nearLimit: 0, evaluations: 0 })
export interface SmallTestResult {
  readonly test: string; readonly what: string; readonly shows: string; readonly options: SmallTestOptions
  readonly finished: boolean; readonly stop?: { readonly t_s: number; readonly reason: string; readonly message: string } | undefined
  readonly simulated_s: number; readonly end_s: number; readonly start_cpu_s: number
  /** Largest over the run: what the plant holds against its start and all that crossed its edge. */
  readonly mass_fraction: number; readonly energy_K: number
  readonly work: Readonly<Record<Kind, Work>>; readonly states: number
  readonly samples: ReadonlyArray<Readonly<Record<string, number>>>; readonly events: ReadonlyArray<PlantEvent>; readonly absentLayers: ReadonlyArray<AbsentLayer>; readonly droppedPhases: ReadonlyArray<string>
  readonly frozen?: { readonly t_s: number; readonly message: string } | undefined
}

const cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1e6 } // xbuild:literal microseconds
const round = (x: number, digits = 4) => (x === 0 ? 0 : Number(x.toPrecision(digits))) // xbuild:literal report digits

/** Two integrators behind one: the calm one takes the longer step in calm stretches. */
const switching = (busy: F2Integrator, calm: F2Integrator, isCalm: () => boolean): F2Integrator => ({ ...busy, advance: (system, from, to) => (isCalm() ? calm : busy).advance(system, from, to) })

export const runSmallTest = (name: string, options: SmallTestOptions): SmallTestResult => {
  const test = tests[name]
  if (test === undefined) throw new Error(`no small test ${name}; there are ${Object.keys(tests).join(', ')}`)
  let kind: Kind = 'busy'
  setTrialLowDropLimit(options.lowDrop_Pa)
  setTrialDonorBlend(options.blendDonor_Pa)
  let frozen: { readonly t_s: number; readonly message: string } | undefined
  let freezingAt = (): number => 0
  setTrialFreezingWarnings(options.warnFreezing === true ? message => { frozen ??= { t_s: freezingAt(), message } } : undefined)
  const start0 = cpu()
  const plant = buildSmallPlant({ line: test.line, seabedCells: options.cells, riserCells: options.riserCells, newtonFactor: options.newton, flashFactor: options.flash, limits: test.limits, integrator: newton => {
    const at = (scanPeriod_s: number) => createBdf2Integrator({ scanPeriod_s, stepsPerScan: options.steps, newton, trialRefreshLink: options.refreshLink, trialLongStep: options.step_s === undefined ? undefined : { maximum_s: options.step_s, ...trialLongStepDefaults, ...(options.stepError_s === undefined ? {} : { error_s: options.stepError_s }) } } satisfies Bdf2Options)
    const busy = at(options.scan_s)
    return options.calmStep_s === undefined ? busy : switching(busy, at(options.calmStep_s), () => kind === 'calm')
  } })
  freezingAt = () => plant.field.time_s()
  const start_cpu_s = cpu() - start0, { field } = plant, M = molarMassesAtPin()
  const kg = (mol: ArrayLike<number>) => { let s = 0; for (let i = 0; i < mol.length; i++) s += mol[i]! * M[i]!; return s }

  // What crossed the edge, by the steps' own formulas (BDF1 first in a scan, then BDF2), so that the balance error is
  // the solver's alone. A new integrator needs its own line here.
  const y0 = field.system.state(), c0 = plant.contents(y0), kelvin = plant.heatCapacity_J_per_K()
  let crossed = { kg: 0, J: 0, in: 0 }, before = crossed, rate = { kg: 0, J: 0 }, t = 0, t0 = 0, inScan = 0, mass_fraction = 0, energy_J = 0
  field.watch({
    accepted: (t_s, y) => {
      const e = plant.edge(), h = t_s - t, now = crossed
      rate = { kg: kg(e.mol_per_s), J: e.W }; t0 = t
      const step = (a: number, b: number, q: number) => (inScan === 0 ? a + h * q : (4 * a - b + 2 * h * q) / 3) // xbuild:literal BDF2
      crossed = { kg: step(now.kg, before.kg, rate.kg), J: step(now.J, before.J, rate.J), in: now.in + h * Math.abs(rate.kg) }
      before = now; t = t_s; inScan++
      const c = plant.contents(y)
      mass_fraction = Math.max(mass_fraction, Math.abs(kg(c.mol) - kg(c0.mol) - crossed.kg) / (kg(c0.mol) + crossed.in))
      energy_J = Math.max(energy_J, Math.abs(c.J - c0.J - crossed.J))
    },
    scan: t_s => { inScan = 0; t = t_s },
    // A long step (BDF1) that ends at a scan inside it: the same rate, over the shorter time.
    cut: (t_s, y) => {
      const h = t_s - t0, c = plant.contents(y)
      crossed = { kg: before.kg + h * rate.kg, J: before.J + h * rate.J, in: before.in + h * Math.abs(rate.kg) }
      t = t_s
      mass_fraction = Math.max(mass_fraction, Math.abs(kg(c.mol) - kg(c0.mol) - crossed.kg) / (kg(c0.mol) + crossed.in))
      energy_J = Math.max(energy_J, Math.abs(c.J - c0.J - crossed.J))
    },
  })

  const traced: string[] = []
  if (options.trace !== undefined) field.watch({ scan: t_s => { const now = plant.read(); if (traced.length === 0) traced.push(['t_s', ...Object.keys(now)].join()); traced.push([t_s.toFixed(1), ...Object.values(now)].join()) } }) // xbuild:literal report digits

  const end_s = test.stretches.at(-1)!.to_s, work: Record<Kind, Work> = { busy: noWork(), calm: noWork() }
  const samples: Array<Record<string, number>> = []
  const sample = () => { samples.push(Object.fromEntries([['t_s', round(field.time_s(), 6)], ...Object.entries(plant.read()).map(([k, v]) => [k, round(v)] as const)])) } // xbuild:literal report digits
  sample()
  let stop: SmallTestResult['stop'], done = 0
  try {
    for (const stretch of test.stretches) {
      kind = stretch.kind
      // One second at a time (or one calm step), so that a stop loses at most that much of the counts.
      const chunk = Math.max(1, kind === 'calm' ? options.calmStep_s ?? 1 : 1, options.step_s ?? 1), from = done, marks = 4, seen = new Set<number>() // xbuild:literal report: samples per stretch
      while (done < stretch.to_s) {
        for (const s of test.script) if (s.at_s === done) s.act(plant)
        const next = Math.min(stretch.to_s, done + chunk, ...test.script.map(a => a.at_s).filter(at => at > done)), before_s = cpu()
        if (work.busy.cpu_s + work.calm.cpu_s > options.maxCpu_s) throw new TooSlow(`cut after ${options.maxCpu_s} s of computing`)
        const report: F2AdvanceReport = field.advance(next)
        const w = work[kind], d = report.diagnostics
        w.simulated_s += next - done; w.cpu_s += cpu() - before_s; w.steps += report.steps; w.newtonIterations += d.newtonIterations; w.jacobianBuilds += d.jacobianBuilds; w.linkRebuilds += d.linkRebuilds ?? 0; w.longSteps += d.longSteps?.taken ?? 0; w.cutSteps += d.longSteps?.cut ?? 0; w.repeatedSteps += d.longSteps?.repeated ?? 0; w.nearLimit += d.longSteps?.nearLimit ?? 0; w.evaluations += d.residualEvaluations
        done = next
        const mark = Math.floor((done - from) / (stretch.to_s - from) * marks)
        if (mark > 0 && !seen.has(mark)) { seen.add(mark); sample() }
      }
    }
  } catch (error) {
    if (!(error instanceof ValidityEvent || error instanceof UnsupportedError || error instanceof TooSlow)) throw error
    stop = { t_s: round(field.time_s(), 6), reason: error instanceof ValidityEvent ? error.reasonId : error instanceof TooSlow ? 'too-slow' : 'unsupported', message: error.message } // xbuild:literal report digits
    sample()
  }
  if (options.trace !== undefined) writeFileSync(options.trace, `${traced.join('\n')}\n`)
  return { test: name, what: test.what, shows: test.shows, options, finished: stop === undefined, stop, simulated_s: field.time_s(), end_s, start_cpu_s, mass_fraction, energy_K: energy_J / kelvin, work, states: field.system.size, samples, events: plant.events, absentLayers: field.absentLayers(), droppedPhases: field.droppedPhases(), frozen }
}

const speed = (w: Work) => (w.cpu_s > 0 ? round(w.simulated_s / w.cpu_s, 3) : NaN) // xbuild:literal report digits
export const describeResult = (r: SmallTestResult, quiet: boolean): string => {
  const head = `${r.test}: ${r.finished ? `finished, ${r.end_s} s` : `STOPPED at ${r.stop!.t_s} of ${r.end_s} s: ${r.stop!.reason}`}; mass ${r.mass_fraction.toExponential(1)}, energy ${r.energy_K.toExponential(1)} K; simulated s per computing s: busy ${speed(r.work.busy)}, calm ${speed(r.work.calm)}`
  if (quiet) return head
  const lines = [head, `  ${r.what}`, ...(r.stop === undefined ? [] : [`  stop: ${r.stop.message}`])]
  for (const k of ['busy', 'calm'] as const) { const w = r.work[k]; lines.push(`  ${k}: ${w.simulated_s} s in ${round(w.cpu_s, 3)} s, ${w.steps} steps, ${w.newtonIterations} Newton iterations, ${w.jacobianBuilds} Jacobians${w.linkRebuilds > 0 ? ` and ${w.linkRebuilds} at one link` : ''}${w.longSteps > 0 ? `, ${w.longSteps} long steps (${w.cutSteps} cut, ${w.repeatedSteps} repeated, ${w.nearLimit} times too near a limit)` : ''}, ${w.evaluations} evaluations`) } // xbuild:literal report digits
  lines.push(`  start: ${round(r.start_cpu_s, 3)} s, ${r.states} states`) // xbuild:literal report digits
  for (const e of r.events) lines.push(`  ${e.t_s.toFixed(1).padStart(8)} s  ${e.kind.padEnd(7)}  ${e.what}`) // xbuild:literal report width
  for (const a of r.absentLayers) lines.push(`  ${a.t_s.toFixed(1).padStart(8)} s  absent   ${a.phase} in ${a.volumeId} (${a.reason})`) // xbuild:literal report width
  if (r.droppedPhases.length > 0) lines.push(`  INVALID RUN, phases dropped from the balance: ${r.droppedPhases.join(', ')}`)
  if (r.frozen !== undefined) lines.push(`  ${r.frozen.t_s.toFixed(1).padStart(8)} s  warning  freezing: ${r.frozen.message}`) // xbuild:literal report width
  const keys = Object.keys(r.samples[0]!)
  lines.push(`  ${keys.join(' | ')}`, ...r.samples.map(s => `  ${keys.map(k => s[k]).join(' | ')}`))
  return lines.join('\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2), names: string[] = [], given = new Map<string, string>(), flags = new Set(['--quiet', '--list', '--refresh-link', '--warn-freezing'])
  const known = new Set(['--newton', '--cells', '--riser-cells', '--steps', '--scan', '--calm-step', '--max-cpu', '--low-drop', '--blend-donor', '--step', '--step-error', '--trace', '--flash', '--json', ...flags])
  for (let i = 0; i < args.length; i++) { const a = args[i]!; if (!a.startsWith('--')) names.push(a); else if (!known.has(a)) throw new Error(`unknown option ${a}`); else given.set(a, flags.has(a) ? '' : args[++i]!) }
  if (given.has('--list')) { for (const [name, t] of Object.entries(tests)) console.log(`${name}: ${t.what}; shows ${t.shows}`); process.exit(0) }
  const number = (flag: string, otherwise: number) => { const v = given.has(flag) ? Number(given.get(flag)) : otherwise; if (!(v > 0)) throw new Error(`${flag} ${given.get(flag)}`); return v }
  const options: SmallTestOptions = { newton: number('--newton', 1), cells: number('--cells', 3), riserCells: number('--riser-cells', 2), steps: number('--steps', 2) as 1 | 2, scan_s: number('--scan', 0.1), maxCpu_s: number('--max-cpu', 300), ...(given.has('--low-drop') ? { lowDrop_Pa: number('--low-drop', 1) } : {}), ...(given.has('--flash') ? { flash: number('--flash', 1) } : {}), ...(given.has('--step') ? { step_s: number('--step', 1), stepError_s: number('--step-error', trialLongStepDefaults.error_s) } : {}), ...(given.has('--trace') ? { trace: given.get('--trace')! } : {}), ...(given.has('--warn-freezing') ? { warnFreezing: true } : {}), ...(given.has('--blend-donor') ? { blendDonor_Pa: number('--blend-donor', 1) } : {}), ...(given.has('--refresh-link') ? { refreshLink: true } : {}), ...(given.has('--calm-step') ? { calmStep_s: number('--calm-step', 1) } : {}) } // xbuild:literal the defaults of the tests
  const results = (names.length === 0 ? Object.keys(tests) : names).map(name => { const r = runSmallTest(name, options); console.log(describeResult(r, given.has('--quiet'))); return r })
  if (given.has('--json')) await Bun.write(given.get('--json')!, JSON.stringify(results, undefined, 1))
}
