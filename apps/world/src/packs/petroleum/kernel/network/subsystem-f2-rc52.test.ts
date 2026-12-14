// RC-52 additions at their boundaries on the S2 table at rf1. Carl-Gustaf with 8 producer slots, P05 to P08 off line
// (D2-42): every slot resolves by `wellAtPoint` at rf1, openings only for the start's producers, no source off line; a
// step brings producers on line at P01's travel and demand (all rates then equal P01's) or takes them off (travel kept),
// and `keep` puts the on-line set back. Silvia's held-p draw (D2-40), hand case: an inflow of k mol/s of 20VA002's own
// gas phase (its composition and molar enthalpy) is drawn at exactly k; its reverse is refused.
import { describe, expect, test } from 'bun:test'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { wellAtPoint } from '../equipment/well.ts'
import { drawPhase } from '../inventory/inventory-f2.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT } from '../properties/uv.ts'
import { UnsupportedError } from '../unsupported.ts'
import { directionOnlyHoldLabel, heldPressureDraw, heldPressureRate, mpHoldNext, type MpHoldMode } from './subsystem-f2-silvia-held.ts'
import { faceOf, molesOf, negate } from './subsystem-f2.ts'
import { createCarlGustafF2 } from './subsystem-f2-cg.ts'

const table = loadPropertyTableS2()
const flash = { tolerance: 1e-14, maxIterations: 30 }
const cg = (online: ReadonlyArray<boolean>) => {
  const part = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: online.length, online }, { table, pointId: 'rf1', flash, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y)
  part.setState(y)
  part.evaluate(0, y)
  return { part, y }
}
const four = [true, true, true, true]

describe('Carl-Gustaf producer slots (D2-42, RC-49 placement)', () => {
  test('P05 to P08 resolve at rf1; only the start\'s producers have openings and sources', () => {
    for (const k of [5, 6, 7, 8]) expect(wellAtPoint(`OP01.CG.P0${k}`, 'rf1').chokeTag).toContain(`0${k}`)
    const { part } = cg([...four, false, false, false, false])
    expect(part.steady.openings.map(o => o.valveTag)).toEqual(['P01', 'P02', 'P03', 'P04'].map(p => wellAtPoint(`OP01.CG.${p}`, 'rf1').chokeTag))
    expect(part.steady.wells!().map(w => w.wellId)).toEqual(['P01', 'P02', 'P03', 'P04'].map(p => `OP01.CG.${p}`))
    expect(part.steady.balance().flows.length).toBe(4)
  })
  test('on line at P01\'s travel and demand; off line keeps its travel; keep puts the set back', () => {
    const { part, y } = cg([...four, false, false, false, false])
    const travels = (x: Float64Array) => Array.from(x.subarray(x.length - 8))
    y[y.length - 8] = 0.31 // P01's travel moved off the start guess: the copy must take it, not the guess
    part.setState(y)
    const restore = part.steady.keep()
    part.steady.step!({ kind: 'producers', online: Array(8).fill(true) }, y)
    part.evaluate(0, y)
    expect(travels(y).slice(4)).toEqual([0.31, 0.31, 0.31, 0.31])
    const rates = part.steady.wells!()
    expect(rates.length).toBe(8)
    for (const w of rates.slice(4)) expect(w.rate_Sm3_per_s).toBe(rates[0]!.rate_Sm3_per_s)
    restore()
    part.evaluate(0, y)
    expect(part.steady.wells!().length).toBe(4)
    const two = cg(four), before = travels(two.y)
    two.part.steady.step!({ kind: 'producers', online: [true, true, false, false] }, two.y)
    two.part.evaluate(0, two.y)
    expect(two.part.steady.wells!().length).toBe(2)
    expect(travels(two.y).slice(-4)).toEqual(before.slice(-4))
  })
  test('P01 off line is refused (its travel is the one copied)', () => {
    expect(() => cg([false, true])).toThrow(UnsupportedError)
  })
})

describe('heldPressureDraw (D2-40, MP p held (W2-23))', () => {
  const streams = ['20VA002-gas', '20VA002-oil', '20VA002-water'].map(id => (op01FieldHotReference.get('fieldStreams') as ReadonlyArray<{ streamId: string; pointId: string; massFlow_kg_per_s: number; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).find(s => s.streamId === id && s.pointId === 'rf1')!)
  const face = faceOf(table, 'OP01.S.20VA002'), N = streams.map(s => molesOf(s.massFlow_kg_per_s, s.moleFraction_mol_per_mol)).reduce((a, b) => a.map((v, i) => v + b[i]!))
  const state = stateAtPT(face, N, streams[0]!.pressure_Pa, streams[0]!.temperature_K, false), U = state.H_J - state.pressure_Pa * state.V_m3
  const gas = (k: number) => { const g = negate(drawPhase(state, 'gas', 1)); return { component_mol_per_s: g.component_mol_per_s.map(v => k * v), enthalpy_W: k * g.enthalpy_W } }
  test.each([0.5, 2, 7])('an inflow of %p mol/s of its own gas is drawn at that rate', k => {
    expect(heldPressureDraw(face, N, U, state.V_m3, state, gas(k), flash) / k - 1).toBeCloseTo(0, 6)
  })
  test('a draw below zero is refused (no reverse law on the MP gas link)', () => {
    expect(() => heldPressureDraw(face, N, U, state.V_m3, state, gas(-1), flash)).toThrow(UnsupportedError)
  })
  test('D2-66: the signed rate is the draw bit for bit where it is ≥ 0, and below 0 where the hold needs an inflow', () => {
    expect(Object.is(heldPressureRate(face, N, U, state.V_m3, state, gas(2), flash), heldPressureDraw(face, N, U, state.V_m3, state, gas(2), flash))).toBe(true)
    expect(heldPressureRate(face, N, U, state.V_m3, state, gas(-1), flash) + 1).toBeCloseTo(0, 6)
  })
})

describe('D2-66 direction-only MP hold: the switch rule on accepted states (Q-RC53-HOLD)', () => {
  const sp = 1.47e6
  /** Accepted states (p, the hold's rate there), walked through the rule; each switch noted with its state's index. */
  const walk = (states: ReadonlyArray<readonly [number, number]>) => {
    let mode: MpHoldMode = 'held'
    const switches: Array<[number, MpHoldMode]> = [], asked: number[] = []
    states.forEach(([p, r], k) => { const next = mpHoldNext(mode, p, sp, () => { asked.push(k); return r }); if (next.mode !== mode) switches.push([k, next.mode]); mode = next.mode })
    return { mode, switches, asked }
  }
  test('hold → float → hold: floats when the hold needs inflow, holds again only back at the set point with an outflow ≥ 0', () => {
    const w = walk([[sp, 3], [sp, 0], [sp, -14.4], [sp - 50, -10], [sp - 80, 2], [sp - 10, 4], [sp + 1, 5], [sp + 1, 1]])
    expect(w.switches).toEqual([[2, 'floating'], [6, 'held']])
    expect(w.mode).toBe('held')
  })
  test('no chatter: a rate turning ≥ 0 below the set point does not switch; the rate is asked only where it decides', () => {
    const w = walk([[sp, -1], [sp - 5, 1], [sp - 4, -1], [sp - 3, 1], [sp - 2, 2]])
    expect(w.switches).toEqual([[0, 'floating']])
    expect(w.asked).toEqual([0])
  })
  test('at the set point with the hold still needing inflow it stays floating', () => {
    expect(walk([[sp, -1], [sp, -0.5], [sp + 2, -0.1]]).switches).toEqual([[0, 'floating']])
  })
  test('the label (D2-66)', () => expect(directionOnlyHoldLabel).toBe('MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)'))
})
