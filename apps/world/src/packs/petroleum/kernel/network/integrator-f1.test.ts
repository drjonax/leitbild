// Boundary test of kernel/network/integrator-f1.ts: f1-scan-rk4 on linear test systems with known solutions, one RK4
// step per 0.1 s scan, restarted at every scan; boundary steps on the grid; pace independence. Systems are test doubles.
import { describe, expect, test } from 'bun:test'
import { assertOnScanGrid, createScanRk4Integrator } from './integrator-f1.ts'
import type { KernelSystem } from './integrator.ts'

const linear = (y0: number[], f: (t: number, y: Float64Array, dy: Float64Array) => void) => {
  let y = Float64Array.from(y0)
  const scans: number[] = []
  const system: KernelSystem = { size: y0.length, state: () => y, setState: next => { y = Float64Array.from(next) }, derivative: f, evaluate: () => {}, scan: t => { scans.push(t) } }
  return { system, scans, y: () => Array.from(y) }
}
const decay = (_: number, y: Float64Array, dy: Float64Array) => { dy[0] = -y[0]! }
const oscillator = (_: number, y: Float64Array, dy: Float64Array) => { dy[0] = y[1]!; dy[1] = -y[0]! }
const ramp = (t: number, _: Float64Array, dy: Float64Array) => { dy[0] = t }
const surge = (t: number, _: Float64Array, dy: Float64Array) => { dy[0] = t >= 0.5 ? 1 : 0 }
// RK4 on y' = λy multiplies by R(λh) = 1 + λh + (λh)²/2 + (λh)³/6 + (λh)⁴/24 per step: at h = 0.1, R(−0.1) = 0.9048375.
const R = (z: number) => 1 + z + z * z / 2 + z ** 3 / 6 + z ** 4 / 24

const cases: ReadonlyArray<readonly [string, typeof decay, number[], number, number[], number, number]> = [
  ['decay y\' = −y: ten scans are R(−0.1)^10 exactly', decay, [1], 1, [R(-0.1) ** 10], 1, 1e-15],
  // Global error of RK4 on y' = −y to t = 1: about (h⁵/120)·(t/h)·e^−1 = 3.1e-7 at h = 0.1, 16 times less at h = 0.05.
  ['decay y\' = −y: within 4e-7 of e^−1 (fourth order)', decay, [1], 1, [Math.exp(-1)], 1, 4e-7],
  ['decay at two substeps: within 4e-7/16 of e^−1', decay, [1], 1, [Math.exp(-1)], 2, 2.5e-8],
  ['decay at two substeps per scan: R(−0.05)^20', decay, [1], 1, [R(-0.05) ** 20], 2, 1e-15],
  ['oscillator y\'\' = −y: (cos 1, −sin 1) within 1e-6', oscillator, [1, 0], 1, [Math.cos(1), -Math.sin(1)], 1, 1e-6],
  ['ramp y\' = t: RK4 is exact on a polynomial, y = t²/2', ramp, [0], 1, [0.5], 1, 1e-15],
  ['a step at 0.5 s on the grid: each step sees one value, y(1) = 0.5', surge, [0], 1, [0.5], 1, 1e-15],
]

describe('f1-scan-rk4 on linear systems with known solutions', () => {
  test.each(cases)('%s', (_, f, y0, to, expected, substeps, tolerance) => {
    const run = linear(y0, f)
    const integrator = createScanRk4Integrator({ scanPeriod_s: 0.1, substeps, boundarySteps: [{ kind: 'boundary-step', streamId: 's', t_s: 0.5 }] })
    const report = integrator.advance(run.system, 0, to)
    run.y().forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(tolerance))
    expect(report).toEqual({ steps: 10 * substeps, restarts: 10, scans: 10 })
    expect(run.scans.length).toBe(10)
  })

  test('the step never depends on pace: advancing in pieces off the grid gives the same state', () => {
    const [whole, pieces] = [linear([1, 0], oscillator), linear([1, 0], oscillator)]
    const integrator = createScanRk4Integrator({ scanPeriod_s: 0.1, substeps: 1, boundarySteps: [] })
    integrator.advance(whole.system, 0, 2)
    for (const [from, to] of [[0, 0.35], [0.35, 0.37], [0.37, 1.25], [1.25, 2]] as const) integrator.advance(pieces.system, from, to)
    expect(pieces.y()).toEqual(whole.y())
    expect(pieces.scans).toEqual(whole.scans)
  })

  test('refusals: a boundary step off the grid, a fractional substep count, event functions, the F1 checkpoint', () => {
    expect(() => assertOnScanGrid([{ kind: 'boundary-step', streamId: 's', t_s: 10.05 }], 0.1)).toThrow('unsupported')
    expect(() => assertOnScanGrid([{ kind: 'boundary-step', streamId: 's', t_s: 40 }, { kind: 'scan', t_s: 10.1 }], 0.1)).not.toThrow()
    expect(() => createScanRk4Integrator({ scanPeriod_s: 0.1, substeps: 1.5, boundarySteps: [] })).toThrow('unsupported')
    const integrator = createScanRk4Integrator({ scanPeriod_s: 0.1, substeps: 1, boundarySteps: [] })
    expect(() => integrator.advance({ ...linear([1], decay).system, events: () => new Float64Array(1) }, 0, 1)).toThrow('unsupported')
    expect(() => integrator.checkpoint()).toThrow('RC-40')
    expect(integrator.id).toBe('f1-scan-rk4')
    expect(integrator.fidelity).toBe('F1')
  })
})
