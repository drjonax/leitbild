// The F2 integrator at its boundary: colouring of a banded pattern, and the BDF1-then-BDF2 recurrence per scan on a
// linear stiff chain (hand case: y' = −λ y gives y₁ = y₀/(1 + λh), y₂ = (4/3 y₁ − 1/3 y₀)/(1 + 2/3 λh)), Jacobian
// reuse across scans, the E-1 and E-12 counts, E-2 at a valve's stops, and the refusal (Newton failing after a refresh).
import { describe, expect, test } from 'bun:test'
import { chokeTravelDerivative, travelAtScan, type Choke } from '../equipment/choke.ts'
import { lowDropFlow } from '../equipment/low-drop.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { UnsupportedError } from '../unsupported.ts'
import { travelStops } from './subsystem-f2.ts'
import { colourColumns, colouredJacobian, createBdf2Integrator, type ImplicitKernelSystem, type JacobianPattern } from './integrator-f2.ts'

const banded = (size: number, half: number): JacobianPattern => {
  const columnStart = new Int32Array(size + 1), rows: number[] = []
  for (let j = 0; j < size; j++) { for (let i = Math.max(0, j - half); i <= Math.min(size - 1, j + half); i++) rows.push(i); columnStart[j + 1] = rows.length }
  return { size, columnStart, rows: Int32Array.from(rows) }
}

describe('colourColumns', () => {
  test.each([[10, 0, 1], [10, 1, 3], [20, 2, 5]])('a band of %p columns, half-width %p, takes %p colours', (size, half, colours) => {
    const c = colourColumns(banded(size, half))
    expect(c.colours).toBe(colours)
    for (let j = 0; j + half + 1 < size; j++) for (let k = j + 1; k <= j + 2 * half; k++) expect(c.colourOf[j]).not.toBe(c.colourOf[k])
  })
})

/** y_i' = −λ_i (y_i − y_{i−1}) (y_{−1} = 0): lower bidiagonal, stiff when λ h ≫ 1. */
const chain = (lambda: ReadonlyArray<number>, extra: Partial<ImplicitKernelSystem> = {}) => {
  const n = lambda.length
  let y = Float64Array.from(lambda, () => 1)
  const scans: number[] = []
  const system: ImplicitKernelSystem = {
    size: n, state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
    derivative: (_, x, dy) => { for (let i = 0; i < n; i++) dy[i] = -lambda[i]! * (x[i]! - (i === 0 ? 0 : x[i - 1]!)) },
    evaluate: () => {}, scan: t => { scans.push(t) },
    pattern: () => banded(n, 1), scale: () => new Float64Array(n).fill(1),
    donorSides: () => new Int8Array(0), endStops: () => [], phaseState: () => [],
    ...extra,
  }
  return { system, scans, y: () => y }
}
const newton = { tolerance: 1e-12, maxIterations: 4, contractionLimit: 0.5 }

describe('createBdf2Integrator', () => {
  test('one scan of two steps is BDF1 then BDF2 (hand recurrence), the scan at its end', () => {
    const lambda = 1000, h = 0.05
    const { system, scans, y } = chain([lambda])
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.1)
    const y1 = 1 / (1 + lambda * h)
    const y2 = (4 / 3 * y1 - 1 / 3) / (1 + 2 / 3 * lambda * h)
    expect(y()[0]).toBeCloseTo(y2, 12)
    expect(scans).toEqual([0.1])
    expect([report.diagnostics.bdf1Steps, report.diagnostics.bdf2Steps, report.scans, report.steps]).toEqual([1, 1, 1, 2])
  })

  test('the Jacobian is built once and reused across scans; history restarts at each scan', () => {
    const { system, y } = chain([2, 50, 400])
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 1)
    expect(report.scans).toBe(10)
    expect(report.diagnostics.jacobianBuilds).toBe(1)
    expect(report.diagnostics.jacobianReuses).toBe(19)
    expect([report.diagnostics.bdf1Steps, report.diagnostics.bdf2Steps]).toEqual([10, 10])
    let hand = 1
    for (let k = 0; k < 10; k++) { const y1 = hand / (1 + 2 * 0.05); hand = (4 / 3 * y1 - 1 / 3 * hand) / (1 + 2 / 3 * 2 * 0.05) }
    expect(y()[0]).toBeCloseTo(hand, 11) // the restarted recurrence; BDF1 at each scan costs accuracy (|y − e^-2| ≈ 0.009)
  })

  // repin-2 (case-RC-47's perf counters: restarts 1800, newtonIterations 0 over three 60 s points). restarts counts the
  // history discards, one per scan (10 per simulated second at 0.1 s, the CDR estimate's 10 restarts per second), so a
  // 60 s point gives 600; newtonIterations counts Newton updates, so a start already at the step equation's root
  // (RC-47's steady start, maxRelativeChange 0) gives 0 with one residual per step plus one per Jacobian colour.
  test('counters over 60 s: restarts one per scan; Newton updates 0 at a fixed point, more than 0 off it', () => {
    const integrate = (start: number) => {
      const { system } = chain([2, 50, 400])
      system.setState(Float64Array.from([start, start, start]))
      return createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 60)
    }
    const still = integrate(0), moving = integrate(1)
    for (const report of [still, moving]) expect([report.scans, report.restarts, report.steps, report.diagnostics.bdf1Steps]).toEqual([600, 600, 1200, 600])
    expect([still.diagnostics.newtonIterations, still.diagnostics.residualEvaluations, still.diagnostics.jacobianBuilds]).toEqual([0, 1200 + 3 + 1, 1])
    expect(moving.diagnostics.newtonIterations).toBeGreaterThan(0)
  })

  test('E-1 and E-12 are counted between accepted steps, never located', () => {
    let k = 0
    const { system } = chain([1], {
      donorSides: () => Int8Array.of(k % 3 === 0 ? 1 : -1, 1),
      phaseState: () => [{ volumeId: 'cell-1', phases: k++ % 4 < 2 ? ['gas', 'oil'] : ['gas'], gasVolumeFraction: 0.7, lineCell: true }],
    })
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.4)
    expect(report.diagnostics.phaseAppearance).toEqual([{ volumeId: 'cell-1', count: 3 }])
    expect(report.diagnostics.minimumGasFraction).toBe(0.7)
    expect(report.diagnostics.donorSwitches.drift).toBe(0)
    expect(report.diagnostics.donorSwitches.convective).toBeGreaterThan(0)
  })

  test('Newton failing after a refresh raises integrator-not-converged', () => {
    const { system } = chain([1], { derivative: (_, x, dy) => { dy[0] = Math.sign(x[0]! - 0.5) * 1e6 } })
    let raised: unknown
    try { createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.1) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('integrator-not-converged')
  })

  test.each([
    ['an event function', { events: () => new Float64Array(1) }, 'event location'],
  ])('%s is refused in RC-47', (_, extra, message) => {
    const { system } = chain([1], extra)
    expect(() => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.1)).toThrow(message)
  })

  test('E-2: a valve shuts, rests at 0 and opens again; the Jacobian is new at each change, the run goes on', () => {
    const choke = { tag: 'V', strokeTime_s: 60, positionerTimeConstant_s: 0.1 } as Choke
    let y = Float64Array.of(0.01), demand = 0
    const { system } = chain([1], {
      state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
      derivative: (_, x, dy) => { dy[0] = chokeTravelDerivative(choke, demand, x[0]!) }, endStops: x => travelStops(['V'], [0], x),
      scan: () => { y[0] = travelAtScan(choke, demand, y[0]!, 0.1) },
    })
    const run = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton })
    const shutting = run.advance(system, 0, 2)
    expect([y[0], shutting.diagnostics.refreshes.event]).toEqual([0, 1])
    demand = 1
    const opening = run.advance(system, 2, 3)
    expect(y[0]).toBeCloseTo(1 / 60, 12)
    expect(opening.diagnostics.refreshes.event).toBe(1)
  })

  test('checkpoint is parked', () => {
    expect(() => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).checkpoint()).toThrow('unsupported')
  })

  test('SE-04, NUM-02: each accepted step is handed to the system once, at its end time and state, before the scan', () => {
    const calls: Array<readonly [number, number]> = [], { system, scans } = chain([1000], {})
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance({ ...system, accepted: (t, y) => { calls.push([t, y[0]!]) }, scan: t => { scans.push(t); calls.push([t, Number.NaN]) } }, 0, 0.2)
    expect(calls.length).toBe(report.steps + report.scans)
    expect(calls.map(([t]) => Math.round(t * 1e6) / 1e6)).toEqual([0.05, 0.1, 0.1, 0.15, 0.2, 0.2])
    expect(Number.isNaN(calls[2]![1])).toBe(true) // the scan after the scan interval's two steps
  })
})

describe('D2-33: Newton trial iterates outside a law’s domain are backtracked, never accepted', () => {
  // y' = −λ y, one BDF1 step to y* = 1/(1 + λh) = 1/6; the model refuses (a validity event) at states below 0.9
  // `faults` times, as a face read outside the table at an iterate.
  const run = (faults: number, below = 0.9, error: () => Error = () => new ValidityEvent('outside-table', 'pressure_Pa below the grid')) => {
    let left = faults
    const { system, y } = chain([50], { derivative: (_, x, dy) => { if (x[0]! < below && left-- > 0) throw error(); dy[0] = -50 * x[0]! } })
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 1, newton }).advance(system, 0, 0.1)
    return { y: y()[0]!, damped: report.diagnostics.dampedIterates }
  }
  test('one refused iterate: the update is halved, the step converges to the same y*', () => {
    const r = run(1)
    expect(r.y).toBeCloseTo(1 / 6, 12)
    expect(r.damped).toBe(1)
  })
  test('refused down to the damping floor: the iterate’s own error stands', () => expect(() => run(1000, 0.9999)).toThrow('outside-table'))
  const reverse = () => new UnsupportedError('plan-RC-13 (link reverse flow)', 'a reverse drop')
  test('a trial reversal (an unbuilt law at the iterate) is backtracked to the accepted step', () => {
    const r = run(1, 0.9, reverse)
    expect(r.y).toBeCloseTo(1 / 6, 12)
    expect(r.damped).toBe(1)
  })
  test('an accepted state needing the unbuilt law stops at the floor and names its unit', () => {
    let raised: unknown
    try { run(1000, 0.9999, reverse) } catch (error) { raised = error }
    expect((raised as UnsupportedError).unit).toBe('plan-RC-13 (link reverse flow)')
  })
  test('an error that is not a domain refusal is never damped', () => expect(() => run(1, 0.9, () => new Error('boom'))).toThrow('boom'))
  // λh = 2: y₁ = 1/3, BDF2's extrapolated predictor 2y₁ − y₀ = −1/3 is outside the model's domain (y ≥ 0, as a link's
  // Δp > 0); the step starts from y₁ and is accepted at the hand value y₂ = (4/9 − 1/3)/(1 + 4/3) = 1/21.
  test('a BDF2 predictor outside the domain: the step starts from y and is accepted (counted, the hand y₂)', () => {
    const { system, y } = chain([40], { derivative: (_, x, dy) => { if (x[0]! < 0) throw new ValidityEvent('outside-table', 'below the grid'); dy[0] = -40 * x[0]! } })
    const report = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.1)
    expect(y()[0]).toBeCloseTo(1 / 21, 12)
    expect([report.diagnostics.bdf2Steps, report.diagnostics.predictorFallbacks, report.diagnostics.dampedIterates]).toEqual([1, 1, 0])
  })
})

describe('CR-50: a link carried from beyond Δp_reg lands on zero and takes the slope there', () => {
  // One link's difference d, fed and drained at a flow that holds 9 Pa: d' = K (√9 − W(d)), W = √d above Δp_reg = 5 Pa and
  // the page's cubic below. From 86 Pa the first update lands on zero. With the slope from beyond Δp_reg kept there, the
  // iterates go back and forth between zero and tens of pascals and never settle (RC-14's stop at 2 373.45 s).
  test.each([86, 37, 1000])('from %p Pa one long step settles at the root of the step equation', (start: number) => {
    const K = 1e5, root = 9, h = 0.1
    let y = Float64Array.of(start), last = start
    const flow = (d: number) => Math.sign(d) * lowDropFlow(Math.abs(d), Math.sqrt)
    const { system } = chain([1], {
      state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
      derivative: (_, x, dy) => { last = x[0]!; dy[0] = K * (Math.sqrt(root) - flow(x[0]!)) },
      scale: () => Float64Array.of(K), linkDrops: () => [{ drop_Pa: last, limit_Pa: 5 }],
    })
    const { diagnostics } = createBdf2Integrator({ scanPeriod_s: h, stepsPerScan: 1, newton }).advance(system, 0, h)
    expect(diagnostics.shortenedToZero).toBeGreaterThan(0)
    // the step's own equation, d − start = K h (√9 − √d)
    expect(Math.abs((y[0]! - start) / (K * h) - (Math.sqrt(root) - Math.sqrt(y[0]!)))).toBeLessThan(1e-11)
  })

  // Inside Δp_reg an update may carry the link over zero. The side it comes to has its own slope, here 50 against 1: with
  // the first side's slope kept, the next update goes back, the refresh comes there, and the step never ends (the small
  // tests flow-reverses and valve-shuts, at the line's departure link).
  test('an update over zero inside Δp_reg takes the slope of the side it came to', () => {
    const K = 1e5, h = 0.1
    let y = Float64Array.of(-0.03), last = y[0]!
    const { system } = chain([1], {
      state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
      derivative: (_, x, dy) => { last = x[0]!; dy[0] = K * (1 - (last > 0 ? 50 * last : last)) },
      scale: () => Float64Array.of(K), linkDrops: () => [{ drop_Pa: last, limit_Pa: 5 }],
    })
    const { diagnostics } = createBdf2Integrator({ scanPeriod_s: h, stepsPerScan: 1, newton }).advance(system, 0, h)
    expect(y[0]!).toBeCloseTo(0.02, 5)
    expect(diagnostics.jacobianBuilds).toBe(2)
  })

  // The two sides' fluids give two slopes, here 1 and 3. The probe is 0.1 Pa and the iterate 0.03 Pa from zero (as in
  // RC-14 at 2 373.7 s): a probe over zero would mix them.
  test.each([[0.03, 1, 1], [-0.03, 3, 1], [0.03, 1, -1], [-0.03, 3, -1]] as const)('at %p Pa the probe stays on its side: slope %p', (at, slope, direction) => {
    let last = 0
    const J = colouredJacobian(1, (x, out) => { last = x[0]!; out[0] = last > 0 ? last : 3 * last }, Float64Array.of(at), banded(1, 0), colourColumns(banded(1, 0)), () => 0.1 * direction, () => [{ drop_Pa: last, limit_Pa: 5 }])
    expect(J[0]).toBeCloseTo(slope, 12)
  })

  // A substance the line's cell hardly holds cannot be probed downwards (flow-reverses stopped on it at 93.7 s).
  test('where the probe behind leaves the domain, the forward one is shortened to stay on its side', () => {
    let last = 0
    const J = colouredJacobian(1, (x, out) => {
      if (x[0]! < 0) throw new ValidityEvent('outside-table', 'below zero')
      last = 0.03 - x[0]!; out[0] = last > 0 ? last : 3 * last
    }, Float64Array.of(0), banded(1, 0), colourColumns(banded(1, 0)), () => 0.1, () => [{ drop_Pa: last, limit_Pa: 5 }])
    expect(J[0]).toBeCloseTo(-1, 12)
  })
})

describe('TRIAL trialLongStep: one step over several scans', () => {
  // y' = −0.01 y, and from the scan at 5.3 s on (a trip) y' = −1.
  const run = (long: boolean) => {
    let y = Float64Array.of(100), tripped = false
    const scans: number[] = [], cuts: Array<readonly [number, number]> = []
    const { system } = chain([1], {
      state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
      derivative: (_, x, dy) => { dy[0] = tripped ? -1 : -0.01 * x[0]! },
      scale: () => Float64Array.of(1), scan: t => { scans.push(t); if (t > 5.25) tripped = true },
      discrete: () => ({ state: String(tripped), moving: false }), cut: (t, at) => { cuts.push([t, at[0]!]) },
    })
    const integrator = createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 1, newton, ...(long ? { trialLongStep: { maximum_s: 1, error_s: 0.05, calmScans: 10, limitWithin_s: 10 } } : {}) })
    // Called in uneven pieces, as a runner does: a piece that ends one scan after a long step costs no calm.
    let steps = 0
    for (const [from, to] of [[0, 1.1], [1.1, 4], [4, 10]] as const) steps += integrator.advance(system, from, to).steps
    return { y: y[0]!, scans, cuts, steps }
  }
  test('the logic still scans every period, the step ends at the scan that changes something, and far fewer steps are taken', () => {
    const [fine, long] = [run(false), run(true)]
    expect(long.scans).toHaveLength(100)
    long.scans.forEach((t, k) => expect(t).toBeCloseTo(fine.scans[k]!, 9))
    expect(long.cuts.map(c => c[0].toFixed(1))).toEqual(['5.3'])
    expect(long.steps).toBeLessThan(45)
    expect(Math.abs(long.y - fine.y)).toBeLessThan(0.02)
  })
  test('a value near a limit, or that a long step would take across one, is followed in short steps', () => {
    // y' = −0.01 y from 100; the limit 95 is crossed at 5.13 s.
    const at = (limits: ReadonlyArray<number>, rate = 0.01, [from, to] = [4.65, 5.65]) => {
      let y = Float64Array.of(100)
      const steps: number[] = []
      const { system } = chain([1], {
        state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) }, derivative: (_, x, dy) => { dy[0] = -rate * x[0]! }, scale: () => Float64Array.of(1),
        accepted: t => { steps.push(t) }, discrete: () => ({ state: '', moving: false }), distances: () => limits.map(limit => ({ variableId: 'y', value: y[0]!, limit })),
      })
      createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 1, newton, trialLongStep: { maximum_s: 1, error_s: 0.05, calmScans: 10, limitWithin_s: 10 } }).advance(system, 0, 10)
      return steps.filter(t => t > from && t < to)
    }
    expect(at([95]).length).toBeGreaterThanOrEqual(10)
    expect(at([]).length).toBeLessThan(4)
    // As near, but so slow that the limit is 15 s or more away: long steps.
    expect(at([99.75], 0.0001, [5, 10]).length).toBeLessThan(10)
  })
  test('a step that a loose limit ends with a nearly absent substance below zero is solved again to the strict one', () => {
    // The second of two substances, 1e-6 of 1000 mol, decays at 40 1/s: BDF2 starts from an extrapolation below zero,
    // which the loose limit takes as solved.
    const run = (strict?: number) => {
      let y = Float64Array.of(1000, 1e-6)
      const { system } = chain([1, 1], {
        state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) }, derivative: (_, x, dy) => { dy[0] = 0; dy[1] = -40 * x[1]! },
        substances: [{ key: {}, volumeId: 'v', at: 0, nc: 2 }],
      })
      createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { ...newton, tolerance: 3.3e-5, ...(strict === undefined ? {} : { strict }) } }).advance(system, 0, 0.1)
      return y[1]!
    }
    expect(() => run()).toThrow('negative-amount')
    expect(run(1e-12)).toBeGreaterThan(0)
  })
  test('a swing that crosses a limit again at its next peak does so with long steps allowed', () => {
    // A swing of 5 s about 0, at rest at its first peak; the limit is passed again at the second.
    const over = (limits: ReadonlyArray<number>) => {
      let y = Float64Array.of(1, 0), scans = 0
      const w = 2 * Math.PI / 5
      const { system } = chain([1, 1], {
        state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) }, derivative: (_, x, dy) => { dy[0] = w * x[1]!; dy[1] = -w * x[0]! },
        scan: t => { if (t > 4 && y[0]! >= 0.8) scans++ }, discrete: () => ({ state: '', moving: false }), distances: () => limits.map(limit => ({ variableId: 'y', value: y[0]!, limit })),
      })
      createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton, trialLongStep: { maximum_s: 1, error_s: 0.05, calmScans: 10, limitWithin_s: 10 } }).advance(system, 0, 6)
      return scans
    }
    expect(over([0.8])).toBeGreaterThan(0)
    expect(over([])).toBe(0)
  })
  test('a new integrator with the saved calm takes the same steps to the same bits; without it, others', () => {
    const run = (saving: 'none' | 'calm' | 'matrix') => {
      const { system, y } = chain([0.01, 0.02], { discrete: () => ({ state: '', moving: false }) })
      const make = () => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton, trialLongStep: { maximum_s: 1, error_s: 0.05, calmScans: 10, limitWithin_s: 10 } }), first = make()
      first.advance(system, 0, 3)
      let next = first
      if (saving !== 'none') { const saved = structuredClone(first.saveState()); next = make(); next.loadState(saving === 'calm' ? saved : { entries: saved.entries, fresh: saved.fresh }) }
      return { taken: next.advance(system, 3, 8).diagnostics.longSteps!.taken, y: [...y()] }
    }
    expect(run('calm')).toEqual(run('none'))
    expect(run('matrix').y).not.toEqual(run('none').y)
  })
})
