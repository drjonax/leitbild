// Boundary test of kernel/equipment/valve.ts: positioner lag then stroke-rate limit (valves-and-actuators, Control
// valves), linear held-drop flow (Liquid flow at Δp_s and ρ₁ held, W-17). The synthetic valve is a test double.
import { describe, expect, test } from 'bun:test'
import { heldDropFlow, heldDropValve, valveTravelDerivative, type HeldDropValve, type ValveTravel } from './valve.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'

const valve: HeldDropValve = { tag: 'XV', phase: 'oil', positionerTimeConstant_s: 0.5, strokeTimeOpen_s: 4, strokeTimeClose_s: 10, referenceFlow_m3_per_s: 0.1, referenceOpening_fraction: 0.5 }
const closedAtPoint: HeldDropValve = { ...valve, referenceOpening_fraction: 0 }
/** The value, or the refusal's reason in brackets: `unsupported (W-17)` names the wiki item it cites. */
const outcome = (run: () => unknown): unknown => {
  try { return run() } catch (error) { return String(error).startsWith('Error: unsupported:') ? `unsupported${String(error).includes('W-17') ? ' (W-17)' : ''}` : String(error) }
}

// Hand values: dh*/dt = (h_d − h*)/τ_p; dh/dt = clip((h* − h)/Δt, −1/T_close, 1/T_open).
const travel: ReadonlyArray<readonly [string, number, ValveTravel, number, unknown]> = [
  ['the lag moves h* toward the demand', 1, { hStar: 0, h: 0 }, 0.1, { hStar: 2, h: 0 }],
  ['opening is limited to 1/T_open', 1, { hStar: 1, h: 0 }, 0.1, { hStar: 0, h: 0.25 }],
  ['closing is limited to 1/T_close', 0, { hStar: 0, h: 1 }, 0.1, { hStar: 0, h: -0.1 }],
  ['inside the limits travel follows h* over Δt', 0.505, { hStar: 0.505, h: 0.5 }, 0.1, { hStar: 0, h: 0.05 }],
  ['no motion past the closed end', 0, { hStar: -0.25, h: 0 }, 0.1, { hStar: 0.5, h: 0 }],
  ['a demand outside [0, 1] is refused', 1.5, { hStar: 0, h: 0 }, 0.1, 'unsupported'],
]
const flow: ReadonlyArray<readonly [string, HeldDropValve, number, unknown]> = [
  ['linear: Q = Q_ref·h/h_ref', valve, 0.25, 0.05],
  ['at the reference opening Q = Q_ref', valve, 0.5, 0.1],
  ['a closed valve passes nothing', closedAtPoint, 0, 0],
  ['a valve closed at the point has no capacity (W-17)', closedAtPoint, 0.1, 'unsupported (W-17)'],
  ['travel past an end is refused', valve, 1.01, 'unsupported'],
]

describe('control valve travel and held-drop flow', () => {
  test.each(travel)('%s', (_, demand, at, step, expected) => {
    const found = outcome(() => valveTravelDerivative(valve, demand, at, step))
    if (typeof expected === 'string') expect(found).toBe(expected)
    else { expect((found as ValveTravel).hStar).toBeCloseTo((expected as ValveTravel).hStar, 12); expect((found as ValveTravel).h).toBeCloseTo((expected as ValveTravel).h, 12) }
  })
  test.each(flow)('%s', (_, v, h, expected) => {
    const found = outcome(() => heldDropFlow(v, h))
    if (typeof expected === 'string') expect(found).toBe(expected)
    else expect(found as number).toBeCloseTo(expected as number, 12)
  })

  test('the page case: a step 0 → 1 with τ_p 0.5 s and a 4 s stroke reaches 95 % travel at 3.80 s', () => {
    const dt = 0.001
    let at: ValveTravel = { hStar: 0, h: 0 }
    let t = 0
    while (at.h < 0.95) {
      const d = valveTravelDerivative(valve, 1, at, dt)
      at = { hStar: at.hStar + dt * d.hStar, h: at.h + dt * d.h }
      t += dt
    }
    expect(t).toBeCloseTo(3.8, 2)
  })

  test('the blocks at the pin: 20LV1001 at plateau passes the 20VA001-oil stream at its opening; others refused', () => {
    const table = loadPropertyTable()
    const oil = heldDropValve('20VA001', '20LV1001', 'plateau', table)
    const stream = op01HotReference.get('streams').find(s => s.streamId === '20VA001-oil' && s.fieldLifePoint === 'plateau')!
    expect(oil.referenceOpening_fraction).toBe(0.782388)
    // The HP page's plateau oil density, 767.0 kg/m3, gives the stream's volume flow within 1 %.
    expect(oil.referenceFlow_m3_per_s / (stream.oilMassFlow_kg_per_s / 767.0)).toBeCloseTo(1, 2)
    expect(heldDropFlow(oil, oil.referenceOpening_fraction)).toBe(oil.referenceFlow_m3_per_s)
    expect(heldDropValve('20VA001', '20LV1002B', 'plateau', table).referenceOpening_fraction).toBe(0)
    // At late life both water valves are open: C 2.8e-5 and 0.0051 m² at openings 1 and 0.794536 share the stream.
    const [small, large] = ['20LV1002A', '20LV1002B'].map(tag => heldDropValve('20VA001', tag, 'late', table))
    expect(small!.referenceFlow_m3_per_s / large!.referenceFlow_m3_per_s).toBeCloseTo(2.8e-5 / (0.0051 * 0.794536), 12)
    expect(outcome(() => heldDropValve('20VA001', '20PV1001', 'plateau', table))).toBe('unsupported')
    expect(outcome(() => heldDropValve('20VA002', '20LV2001', 'plateau', table))).toBe('unsupported')
  })
})
