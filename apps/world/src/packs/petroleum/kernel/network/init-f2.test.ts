// init-f2 at its boundary on a steady-system double (hand case): two volumes in series, y0' = u − k y0², y1' = k y0² − c y1,
// and one opening closing y1 at its target p* (row (y1 − p*)/p*). Steady: y1 = p*, u = c p*, y0 = √(c p*/k).
import { describe, expect, test } from 'bun:test'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported, type UnsupportedError } from '../unsupported.ts'
import { initF2, leadCriterionLabel, steadySolve, type SteadySystem } from './init-f2.ts'

const k = 0.5, c = 2, target = 2
const double = (guess: readonly [number, number], opening: number): SteadySystem => {
  let y = Float64Array.of(...guess), u = Float64Array.of(opening)
  const f = (x: Float64Array, uu: Float64Array, dy: Float64Array) => { dy[0] = uu[0]! - k * x[0]! ** 2; dy[1] = k * x[0]! ** 2 - c * x[1]! }
  return {
    size: 2, state: () => Float64Array.from(y), setState: next => { y = Float64Array.from(next) },
    derivative: (_, x, dy) => f(x, u, dy), evaluate: () => {}, scan: () => { throw new Error('no scans in the short integration') },
    pattern: () => ({ size: 2, columnStart: Int32Array.of(0, 2, 3), rows: Int32Array.of(0, 1, 1) }), scale: () => Float64Array.of(1, 1),
    donorSides: () => new Int8Array(0), endStops: () => [], phaseState: () => [],
    openings: [{ valveTag: 'XV', target: { kind: 'pressure', volumeId: 'V1', ref: 'op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=rf1].pressure_Pa' } }],
    steadyResidual: (x, uu, r) => { f(x, uu, r); r[2] = (x[1]! - target) / target },
    startGuess: (_, out) => { out.set(guess) }, openingGuess: () => Float64Array.from(u), applyOpenings: next => { u = Float64Array.from(next) },
    openingPattern: () => [[1]], rowOwner: i => `V${i}.N[0]`, hotReferenceCheck: x => [{ element: 'V1', relativeError: x[1]! / target - 1 }],
  }
}
const settings = { tolerance: 1e-12, maxIterations: 50, contractionLimit: 0.5, minimumDamping_fraction: 2 ** -6, preIntegration_s: 3 }

describe('initF2 and steadySolve', () => {
  test.each([[[1, 1], 1], [[3, 0.5], 6], [[0.5, 4], 0.2]] as const)('from y %p, opening %p: the hand steady state', (guess, opening) => {
    const start = initF2(double(guess, opening), 'rf1', settings)
    expect(start.y0[1]).toBeCloseTo(target, 10)
    expect(start.y0[0]).toBeCloseTo(Math.sqrt((c * target) / k), 10)
    expect(start.openings).toEqual([{ valveTag: 'XV', opening_fraction: expect.closeTo(c * target, 10) }])
    expect(start.residual.maxScaled).toBeLessThanOrEqual(settings.tolerance)
    expect(start.residual.hotReferenceCheck[0]!.relativeError).toBeCloseTo(0, 10)
    expect(start.controllerOutputs).toEqual([])
  })

  test('steadySolve from a steady y keeps it and records D2-07 (i)', () => {
    const system = double([2, 2], c * target)
    const { start, record } = steadySolve(system, Float64Array.of(2, 2), settings)
    expect(record).toEqual(expect.objectContaining({ label: leadCriterionLabel, method: 'steady-solve', steady: true, newtonTolerance: settings.tolerance }))
    expect(start.y0[1]).toBeCloseTo(target, 12)
  })

  test('no iterations allowed and no short integration: start-not-converged names the worst row', () => {
    let raised: unknown
    try { initF2(double([1, 1], 1), 'rf1', { ...settings, maxIterations: 0, preIntegration_s: 0 }) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('start-not-converged')
    expect((raised as ValidityEvent).message).toContain('V')
  })

  test('NUM-02: the converged start and a converged steady solve are handed to the system, nothing else', () => {
    const seen: number[][] = [], system = { ...double([1, 1], 1), converged: (y: Float64Array, u: Float64Array) => { seen.push([...y, ...u]) } }
    initF2(system, 'rf1', settings)
    steadySolve(system, Float64Array.of(2, 2), settings)
    expect(seen.length).toBe(2)
    for (const z of seen) expect([z[0]!, z[1]!, z[2]!].map((v, i) => v / [Math.sqrt((c * target) / k), target, c * target][i]! - 1).every(e => Math.abs(e) < 1e-9)).toBe(true)
  })

  test('D2-33: a trial past the unbuilt law is backtracked; the solve converges to the steady state', () => {
    // Opening 6 overshoots: trials with u > 6 refuse once each (a reverse drop at the iterate), never accepted.
    const system = double([3, 0.5], 6)
    let refusals = 0
    const refusing = { ...system, steadyResidual: (x: Float64Array, u: Float64Array, r: Float64Array) => { if (u[0]! > 6 && refusals++ < 3) unsupported('plan-RC-13 (link reverse flow)', 'a reverse drop'); system.steadyResidual(x, u, r) } }
    const start = initF2(refusing, 'rf1', { ...settings, preIntegration_s: 0 })
    expect(start.y0[1]).toBeCloseTo(target, 10)
  })
  test('D2-33: an accepted state needing the unbuilt law stops at the floor and names its unit', () => {
    const system = double([1, 1], 1)
    const refusing = { ...system, steadyResidual: (x: Float64Array, u: Float64Array, r: Float64Array) => { if (u[0]! > 1.5) unsupported('plan-RC-13 (link reverse flow)', 'a reverse drop'); system.steadyResidual(x, u, r) } }
    let raised: unknown
    try { initF2(refusing, 'rf1', { ...settings, preIntegration_s: 0 }) } catch (error) { raised = error }
    expect((raised as UnsupportedError).unit).toBe('plan-RC-13 (link reverse flow)')
  })
})
