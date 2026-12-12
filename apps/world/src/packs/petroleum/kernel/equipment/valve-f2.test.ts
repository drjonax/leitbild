// Boundary test of the F2 outlets of kernel/equipment/valve.ts: held-drop liquid (W-17) by hand on the 20LV5001 row,
// the D2-14 direction-only element (closing at Δp ≤ 0, reopening at 1000 Pa, switch count, reverse-blocked flag), the
// 20PV5001 gas link by the IEC gas form on its row, and the MP gas link refused for its absent coefficients (20XV2004).
// The upstream state and face are test doubles.
import { describe, expect, test } from 'bun:test'
import type { FlashState } from '../properties/uv.ts'
import { iecGasFlow } from './choke.ts'
import { directionOnlyLabel, directionOnlySetting, directionOnlyUpdate, gasLinkFlow, heldDropLiquid, heldDropLiquidFlow, type DirectionOnlyCheck, type GasLink } from './valve.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const check: DirectionOnlyCheck = { valveTag: 'OP01.S.20NRV5001', label: directionOnlyLabel, setting: directionOnlySetting }
const pv: GasLink = { linkId: '20PV5001', elements: ['OP01.S.20PV5001', 'OP01.S.20NRV5001'], downstream: 'f0-held', check }
const mp: GasLink = { linkId: 'mp-gas', elements: ['s2s3-mp-sep', '20XV2004', '20NRV2001'], downstream: 'f0-held' }
const upstream = { state: { pressure_Pa: 4.43e6, temperature_K: 278, phases: [{ phase: 'gas', massDensity_kg_per_m3: 45 }] } as unknown as FlashState, face: { gasGammaAt: () => ({ gamma: 1.5 }) } as never }
const open = { open: true, switches: 0, reverseBlocked: false }

describe('F2 outlets', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['held drop: Q = C f(h) √(Δp_s0/ρ), linear 20LV5001', () => heldDropLiquidFlow(heldDropLiquid('OP01.S.20LV5001', 2.96e6), 0.4, 700), 0.00075 * 0.4 * Math.sqrt(2.96e6 / 700)],
    ['held drop: the MP oil valve row 20LV2001', () => heldDropLiquid('OP01.S.20LV2001', 1e5).flowCoefficientMax_m2, 0.0079],
    ['held drop: label', () => heldDropLiquid('OP01.S.20LV5002', 1e5).label, 'held-drop (W-17)'],
    ['check: open stays open at a positive drop', () => directionOnlyUpdate(check, open, 4.43e6, 4.0e6), open],
    ['check: closes at Δp = 0, one switch, reverse blocked', () => directionOnlyUpdate(check, open, 4.0e6, 4.0e6), { open: false, switches: 1, reverseBlocked: true }],
    ['check: stays closed below the reopen drop', () => directionOnlyUpdate(check, { open: false, switches: 1, reverseBlocked: true }, 4.0e6 + 999, 4.0e6).open, false],
    ['check: reopens at 1000 Pa, second switch', () => directionOnlyUpdate(check, { open: false, switches: 1, reverseBlocked: true }, 4.0e6 + 1000, 4.0e6), { open: true, switches: 2, reverseBlocked: true }],
    ['20PV5001 link: IEC gas form on its row (C 0.013, x_T 0.7)', () => gasLinkFlow(pv, 0.6, upstream, 4.0e6, open), iecGasFlow(0.013 * 50 ** -0.4, 0.7, 1.5, 4.43e6, 45, 0.43e6 / 4.43e6)],
    ['20PV5001 link: nothing while the check is closed', () => gasLinkFlow(pv, 0.6, upstream, 4.0e6, { ...open, open: false }), 0],
    ['20PV5001 link: a reversed drop behind the check passes nothing', () => gasLinkFlow(pv, 0.6, upstream, 4.5e6, open), 0],
    ['MP gas link: 20XV2004 has no coefficient at the pin', () => outcome(() => gasLinkFlow(mp, 1, upstream, 1.4e6)), 'unsupported'],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 12) : expect(run()).toEqual(expected))
})
