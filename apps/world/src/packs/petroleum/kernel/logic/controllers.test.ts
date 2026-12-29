// Boundary test of kernel/logic/controllers: the discrete CA law against a hand calculation (back-calculation at both
// output limits), split range, modes and write refusals.
import { describe, expect, test } from 'bun:test'
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import type { Indication, VariableId } from '../measurement/measurement.ts'
import { applyWrite, levelLoop, scanController, startController, trackingHolds, validateWrite, valveDemands } from './controllers.ts'
import { controlNodeScanPeriodAtPin } from './inputs.ts'

const element = (loopTag: string): Record<string, unknown> => ({ ...op01LoopsSeparation.get('loops').find(item => item.loopTag === loopTag)! })
const oilBay: VariableId = 'oilBayLevel.20VA001'
const at = (value: number, variableId: VariableId = oilBay): Indication => ({ tag: '20LT1001', variableId, value, sampled_s: 0 })
const scan = controlNodeScanPeriodAtPin()

describe('CA law, 20LIC1001 at the pin (Kc 3.49 per m, Ti 59 s, scan 0.1 s), set point 1.38 m, start output 0.5', () => {
  // Hand calculation: Kc·Ts/Ti = 3.49 × 0.1 / 59 = 0.005915254237.
  //  1. e = +0.1:  I = 0.5 + 0.000591525 = 0.500591525;  v = 0.349 + I = 0.849591525 = u.
  //  2. e = +0.2:  I = 0.500591525 + 0.001183051 = 0.501774576;  v = 0.698 + I = 1.199774576 → u = 1, I = 1 − 0.698 = 0.302.
  //  3. e =  0  :  I = 0.302;  u = 0.302 (without back-calculation u would be 0.501774576).
  //  4. e = −0.2:  I = 0.302 − 0.001183051 = 0.300816949;  v = −0.698 + I = −0.397183051 → u = 0, I = 0.698.
  //  5. e =  0  :  u = I = 0.698.
  const steps: ReadonlyArray<{ pv: number; output: number; integral: number }> = [
    { pv: 1.48, output: 0.849591525, integral: 0.500591525 },
    { pv: 1.58, output: 1, integral: 0.302 },
    { pv: 1.38, output: 0.302, integral: 0.302 },
    { pv: 1.18, output: 0, integral: 0.698 },
    { pv: 1.38, output: 0.698, integral: 0.698 },
  ]
  const loop = levelLoop(element('20LIC1001'), oilBay)
  const state = startController(loop, 1.38, 0.5, at(1.38))
  test('pin tuning is the one the hand calculation uses', () => {
    expect([loop.proportionalGain_si, loop.integralTime_s, scan, loop.action]).toEqual([3.49, 59, 0.1, 'direct'])
    expect(state).toEqual({ loopTag: '20LIC1001', mode: 'auto', setPoint: 1.38, output: 0.5, integral: 0.5 })
  })
  steps.forEach((step, k) => test(`scan ${k + 1}: pv ${step.pv} m → output ${step.output}`, () => {
    scanController(loop, state, at(step.pv), scan)
    expect(state.output).toBeCloseTo(step.output, 8)
    expect(state.integral).toBeCloseTo(step.integral, 8)
  }))
  test('reverse action flips the sign of the error', () => {
    const reverse = levelLoop({ ...element('20LIC1001'), action: 'reverse' }, oilBay)
    const s = startController(reverse, 1.38, 0.5, at(1.38))
    scanController(reverse, s, at(1.48), scan)
    expect(s.output).toBeCloseTo(1 - 0.849591525, 8)
  })
  test('the indication of another variable is refused', () => expect(() => scanController(loop, state, at(1.38, 'level.20VA001'), scan)).toThrow(/^unsupported/))
})

describe('split range of 20LIC1002 (A 0–0.1, B 0.1–1)', () => {
  const loop = levelLoop(element('20LIC1002'), 'interfaceLevel.20VA001')
  const cases: ReadonlyArray<{ output: number; a: number; b: number }> = [
    { output: 0, a: 0, b: 0 }, { output: 0.05, a: 0.5, b: 0 }, { output: 0.1, a: 1, b: 0 }, { output: 0.55, a: 1, b: 0.5 }, { output: 1, a: 1, b: 1 },
  ]
  for (const c of cases) test(`output ${c.output}`, () => {
    const d = valveDemands(loop, c.output)
    expect(d.map(item => item.valveTag)).toEqual(['20LV1002A', '20LV1002B'])
    expect(d[0]!.demand_fraction).toBeCloseTo(c.a, 12)
    expect(d[1]!.demand_fraction).toBeCloseTo(c.b, 12)
  })
  test('a single loop has one leg over the whole output', () => expect(valveDemands(levelLoop(element('20LIC1001'), oilBay), 0.3)).toEqual([{ valveTag: '20LV1001', demand_fraction: 0.3 }]))
})

describe('loop elements refused', () => {
  const cases: ReadonlyArray<{ name: string; element: Record<string, unknown> }> = [
    { name: 'trackingTriggers (20PIC1001)', element: element('20PIC1001') },
    { name: 'derivative action', element: { ...element('20LIC1001'), derivativeTime_s: 5 } },
    { name: 'integral time absent', element: { ...element('20LIC1001'), integralTime_s: undefined } },
    { name: 'not CA', element: { ...element('20LIC1001'), template: 'CB' } },
    { name: 'a cascade leg', element: { ...element('20LIC1002'), splitRange: [{ cascadeToLoopTag: 'X', outputStart_fraction: 0, outputEnd_fraction: 1 }] } },
  ]
  for (const c of cases) test(c.name, () => expect(() => levelLoop(c.element, oilBay)).toThrow(/^unsupported/))
})

describe('writes: modes bumpless both ways, refusals', () => {
  const loop = levelLoop(element('20LIC1001'), oilBay)
  test('manual at output 0 holds; auto restarts from the held output', () => {
    const state = startController(loop, 1.38, 0.5, at(1.38))
    applyWrite(loop, state, { kind: 'mode', mode: 'manual', output: 0 }, at(1.38))
    scanController(loop, state, at(1.6), scan)
    expect([state.mode, state.output]).toEqual(['manual', 0])
    applyWrite(loop, state, { kind: 'mode', mode: 'auto' }, at(1.48))
    expect(state.output).toBe(0)
    scanController(loop, state, at(1.48), scan)
    expect(state.output).toBeCloseTo(0.000591525, 8) // only the integral step Kc·Ts/Ti·e moves it
  })
  const refusals: ReadonlyArray<{ name: string; command: Parameters<typeof validateWrite>[1]; reasonId: string }> = [
    { name: 'a set point outside the loop\'s range', command: { kind: 'set-point', value: 99 }, reasonId: 'out-of-range' },
    { name: 'a valve command', command: { kind: 'valve', position: 'open' }, reasonId: 'mode-not-allowed' },
    { name: 'output with auto', command: { kind: 'mode', mode: 'auto', output: 0.2 }, reasonId: 'mode-not-allowed' },
    { name: 'output above 1', command: { kind: 'mode', mode: 'manual', output: 1.5 }, reasonId: 'out-of-range' },
    { name: 'output NaN', command: { kind: 'mode', mode: 'manual', output: Number.NaN }, reasonId: 'out-of-range' },
  ]
  for (const c of refusals) test(c.name, () => expect(validateWrite(loop, c.command)).toMatchObject({ ok: false, reasonId: c.reasonId }))
  test('a mode the loop lacks', () => expect(validateWrite(levelLoop({ ...element('20LIC1001'), modes: ['auto'] }, oilBay), { kind: 'mode', mode: 'manual' })).toMatchObject({ ok: false, reasonId: 'mode-not-allowed' }))
  test('manual with an output in range is accepted', () => expect(validateWrite(loop, { kind: 'mode', mode: 'manual', output: 0 })).toEqual({ ok: true }))
})

describe('cascade and tracking', () => {
  const variable = 'level.x' as const, seen = (value: number) => ({ tag: 'x', variableId: variable, value, sampled_s: 0 })
  test('20LIC5001: cascade only with an external set point; it follows that, and auto goes back to its own', () => {
    const loop = levelLoop((op01LoopsHubInlet.get('loops') as ReadonlyArray<{ loopTag: string }>).find(l => l.loopTag === 'OP01.S.20LIC5001') as never, variable), state = startController(loop, 0.9, 0.5, seen(0.9))
    expect(validateWrite(loop, { kind: 'mode', mode: 'cascade' })).toMatchObject({ ok: false, reasonId: 'mode-not-allowed' })
    applyWrite(loop, state, { kind: 'external-set-point', value: 0.75 }, seen(0.9))
    scanController(loop, state, seen(0.9), 0.1); expect(state.output).toBe(0.5)
    applyWrite(loop, state, { kind: 'mode', mode: 'cascade' }, seen(0.9))
    expect(state.output).toBe(0.5) // bumpless
    scanController(loop, state, seen(0.9), 0.1)
    expect(state.output).toBeCloseTo(0.5 + 20 * 0.1 / 274 * 0.15, 10) // the integral step on the external set point
    applyWrite(loop, state, { kind: 'mode', mode: 'auto' }, seen(0.9))
    const held = state.output; scanController(loop, state, seen(0.9), 0.1)
    expect([state.setPoint, state.output]).toEqual([0.9, expect.closeTo(held, 12)])
  })
  const machine = { tracking: { ...levelLoop(element('20LIC3001'), variable).tracking!, law: 'floor', output_fraction: 0.5, invalidHolds: true, triggers: ['K.tripStatus', { not: 'K.BCH' }] } } as const
  test.each([
    ['running', { 'K.tripStatus': false, 'K.BCH': true }, false], ['tripped', { 'K.tripStatus': true, 'K.BCH': true }, true],
    ['standing', { 'K.tripStatus': false, 'K.BCH': false }, true], ['its status unread', { 'K.tripStatus': false }, true],
  ] as ReadonlyArray<readonly [string, Record<string, boolean>, boolean]>)('a pressure loop tracks with its machine %s', (_, status, holds) => expect(trackingHolds(machine.tracking, tag => status[tag])).toBe(holds))
  test('the floor lifts the output in auto and in manual and lets control open further; a force holds it; neither steps on release', () => {
    const own = levelLoop(element('20LIC3001'), variable), floor = { ...own, ...machine }, state = startController(floor, 1, 0.2, seen(1))
    scanController(floor, state, seen(1), 0.1, true); expect(state.output).toBe(0.5)
    scanController(floor, state, seen(1), 0.1, false); expect(state.output).toBeCloseTo(0.5, 12)
    scanController(floor, state, seen(1.05), 0.1, true); expect(state.output).toBeGreaterThan(0.5)
    applyWrite(floor, state, { kind: 'mode', mode: 'manual', output: 0.1 }, seen(1))
    scanController(floor, state, seen(1), 0.1, true); expect(state.output).toBe(0.5)
    const forced = startController(own, 1, 0.7, seen(1))
    scanController(own, forced, seen(1.1), 0.1, true); expect(forced.output).toBe(0)
    scanController(own, forced, seen(1.1), 0.1, false); expect(forced.output).toBeLessThan(0.05)
  })
})
