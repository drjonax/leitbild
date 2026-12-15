// The F2 integrator at its boundary: colouring of a banded pattern, and the BDF1-then-BDF2 recurrence per scan on a
// linear stiff chain (hand case: y' = −λ y gives y₁ = y₀/(1 + λh), y₂ = (4/3 y₁ − 1/3 y₀)/(1 + 2/3 λh)), Jacobian
// reuse across scans, the E-1 and E-12 counts, and the refusals (Newton failing after a refresh, E-2 in RC-47).
import { describe, expect, test } from 'bun:test'
import { ValidityEvent } from '../properties/validity.ts'
import { UnsupportedError } from '../unsupported.ts'
import { colourColumns, createBdf2Integrator, type ImplicitKernelSystem, type JacobianPattern } from './integrator-f2.ts'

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
    ['E-2 at a valve stop', { endStops: () => [{ valveTag: '20LV5001', stop: 'closed' as const }] }, 'case-RC-53'],
    ['an event function', { events: () => new Float64Array(1) }, 'event location'],
  ])('%s is refused in RC-47', (_, extra, message) => {
    const { system } = chain([1], extra)
    expect(() => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton }).advance(system, 0, 0.1)).toThrow(message)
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
