// UV and PS at their boundary: an ideal-gas face double (hand case of OE-03 with u = h − p v: V = nRT/p, U = n(M c_p
// (T − T₀) − R T), S = n M (c_p ln(T/T₀) − (R/M) ln(p/p₀))), then a round trip on the S2 face at the line-arrival state.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import type { FaceField, PropertyFace } from './face.ts'
import { molarMassesAtPin } from './molar-mass.ts'
import { loadPropertyTableS2, s2PropertyFace } from './table-s2/adapter.ts'
import { collectPresenceMismatches, createPresenceLog, createStateLog, d8Split, solvePS, solveUV, stateAtPT, type LoggedState } from './uv.ts'
import { splitPhases } from './node-split.ts'
import { ValidityEvent } from './validity.ts'

const components = op01FluidBasis.get('components') as ReadonlyArray<string>
const R = 8.314
const cp = 2200, T0 = 273.15, p0 = 1e5
const methane = components.indexOf('methane')
const M = molarMassesAtPin()[methane]!
const idealGas: PropertyFace = {
  volumeId: 'ideal', familyId: 'ideal', adapter: 'table-s2', tableSha256: '-', gasConstant_J_per_mol_K: R, fields: new Set<FaceField>(),
  ksetAt: (_, T) => ({ outletIds: ['gas'], phases: ['gas'], reference: 0, K: [Float64Array.from(components, () => 1)], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water: undefined }),
  presenceAt: () => { throw new Error('not read') },
  propertyAt: (_, field, p, T) => ({ compressibility_fraction: 1, enthalpy_J_per_kg: cp * (T - T0), entropy_J_per_kg_K: cp * Math.log(T / T0) - (R / M) * Math.log(p / p0) } as Record<string, number>)[field]!,
  heatCapacityAt: () => { throw new Error('not read') },
  gasGammaAt: () => { throw new Error('not read') },
}
const N = new Float64Array(components.length); N[methane] = 100
const settings = { tolerance: 1e-12, maxIterations: 30 }

describe('solveUV and solvePS on an ideal-gas face', () => {
  test.each([[5e6, 300, 4e6, 280], [2e5, 350, 1e6, 300], [1e7, 260, 9e6, 270]])('(%p Pa, %p K) from the guess (%p, %p)', (p, T, gp, gT) => {
    const V = (100 * R * T) / p
    const U = 100 * (M * cp * (T - T0) - R * T)
    const s = solveUV(idealGas, N, U, V, { pressure_Pa: gp, temperature_K: gT }, settings)
    expect(s.pressure_Pa / p - 1).toBeCloseTo(0, 10)
    expect(s.temperature_K - T).toBeCloseTo(0, 8)
    expect(s.gasVolumeFraction).toBeCloseTo(1, 10)
    const S = 100 * M * (cp * Math.log(T / T0) - (R / M) * Math.log(p / p0))
    expect(solvePS(idealGas, N, S, p, gT, settings).temperature_K - T).toBeCloseTo(0, 8)
  })

  test('not converged within maxIterations raises uv-not-converged at the volume', () => {
    let raised: unknown
    try { solveUV(idealGas, N, 0, 1, { pressure_Pa: 1e6, temperature_K: 300 }, { tolerance: 1e-12, maxIterations: 0 }) } catch (error) { raised = error }
    expect((raised as ValidityEvent).reasonId).toBe('uv-not-converged')
    expect((raised as ValidityEvent).volumeId).toBe('ideal')
  })
})

describe('UV and PS answers do not depend on the start guess (regression: history-dependent f stalled the implicit step)', () => {
  test('two guesses on either side give the same (p, T) to 8 ulps', () => {
    const s = (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).find(x => x.streamId === 'line-arrival' && x.pointId === 'rf1')!
    const face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
    const n = Float64Array.from(s.moleFraction_mol_per_mol, x => x * 1000)
    const at = stateAtPT(face, n, s.pressure_Pa, s.temperature_K, true), settings = { tolerance: 1e-14, maxIterations: 30 }
    const U = at.H_J - s.pressure_Pa * at.V_m3
    const [a, b] = [{ pressure_Pa: 0.97 * s.pressure_Pa, temperature_K: s.temperature_K - 2 }, { pressure_Pa: 1.03 * s.pressure_Pa, temperature_K: s.temperature_K + 2 }].map(g => solveUV(face, n, U, at.V_m3, g, settings))
    expect(Math.abs(a!.pressure_Pa / b!.pressure_Pa - 1)).toBeLessThanOrEqual(8 * Number.EPSILON)
    expect(Math.abs(a!.temperature_K - b!.temperature_K)).toBeLessThanOrEqual(8 * Number.EPSILON * s.temperature_K)
    const [c, d] = [s.temperature_K - 3, s.temperature_K + 3].map(T => solvePS(face, n, at.S_J_per_K, s.pressure_Pa, T, settings))
    expect(Math.abs(c!.temperature_K - d!.temperature_K)).toBeLessThanOrEqual(8 * Number.EPSILON * s.temperature_K)
  })

  // NUM-01: the rf1 line and manifold cross the 4.899 MPa grid line (fix-steady-rc47), where the bilinear route kinks in
  // ln p. Roots on the line and inside the difference stencil around it; guesses below and above; tolerance 1e-14.
  test.each([0, 1e-9, -1e-9, 3e-8, -3e-8, 2e-7, -4e-7])('root at the 4.899 MPa grid line (offset %p) from either side: the same (p, T) to 8 ulps', offset => {
    const s = (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; moleFraction_mol_per_mol: number[] }>).find(x => x.streamId === 'line-arrival' && x.pointId === 'rf1')!
    const table = loadPropertyTableS2(), face = s2PropertyFace(table, components, 'OP01.C.rf1-multiphase-pipeline')
    const line = table.grid.pressure_Pa.find(p => Math.abs(p / 4.899e6 - 1) < 1e-3)!
    const n = Float64Array.from(s.moleFraction_mol_per_mol, x => x * 1000), settings = { tolerance: 1e-14, maxIterations: 30 }
    for (const T of [278.37, 282.44, 285, 288.36]) {
      const p = line * (1 + offset), at = stateAtPT(face, n, p, T, true), U = at.H_J - p * at.V_m3
      const solved = [[0.97, -2], [1.03, 2], [1 - 2e-7, 1e-6], [1 + 2e-7, -1e-6]].map(([f, dT]) => solveUV(face, n, U, at.V_m3, { pressure_Pa: f! * p, temperature_K: T + dT! }, settings))
      for (const x of solved) {
        expect(Math.abs(x.pressure_Pa / solved[0]!.pressure_Pa - 1)).toBeLessThanOrEqual(8 * Number.EPSILON)
        expect(Math.abs(x.temperature_K / solved[0]!.temperature_K - 1)).toBeLessThanOrEqual(8 * Number.EPSILON)
      }
      const [c, d] = [T - 3, T + 3].map(g => solvePS(face, n, at.S_J_per_K, p, g, settings).temperature_K)
      expect(Math.abs(c! / d! - 1)).toBeLessThanOrEqual(8 * Number.EPSILON)
    }
  })
})

describe('UV round trip on the S2 face (line-arrival at rf1, three phases)', () => {
  test('stateAtPT then solveUV recovers (p, T)', () => {
    const s = (op01FieldHotReference.get('fieldStreams' as never) as ReadonlyArray<{ streamId: string; pointId: string; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).find(x => x.streamId === 'line-arrival' && x.pointId === 'rf1')!
    const face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
    const n = Float64Array.from(s.moleFraction_mol_per_mol, x => x * 1000)
    const at = stateAtPT(face, n, s.pressure_Pa, s.temperature_K, false)
    expect(at.phases.map(phase => phase.phase)).toEqual(['gas', 'oil', 'aqueous'])
    const solved = solveUV(face, n, at.H_J - s.pressure_Pa * at.V_m3, at.V_m3, { pressure_Pa: 0.9 * s.pressure_Pa, temperature_K: s.temperature_K - 3 }, { tolerance: 1e-11, maxIterations: 30 })
    expect(solved.pressure_Pa / s.pressure_Pa - 1).toBeCloseTo(0, 8)
    expect(solved.temperature_K - s.temperature_K).toBeCloseTo(0, 6)
  })
})

describe('D2-27: presence by D-8 (CR-33 keys); an absent phase leaves the split, a mismatch is logged', () => {
  // Methane and water; aqueous K against the gas: 1e9 for water, 1e-3 for methane, so the aqueous β follows the water.
  const water = components.indexOf('water')
  const feed = (w: number) => { const n = Float64Array.from(N); n[water] = w; return n }
  const flags = (f: 'present' | 'stable-absent') => [f, f, f, f] as const
  const faceWith = (table: 'present' | 'stable-absent'): PropertyFace => ({
    ...idealGas,
    ksetAt: (_, T) => ({ outletIds: ['gas', 'aqueous'], phases: ['gas', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e9 : 1e-3))], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    presenceAt: () => ({ familyId: 'ideal', cell: [0, 0], corners: { gas: flags('present'), oil: flags('stable-absent'), aqueous: flags(table) } }),
    propertyAt: (phase, field, p, T) => {
      if (phase === 'aqueous' && table === 'stable-absent') throw new ValidityEvent('presence-mismatch', 'no weighted corner of cell [0,0, ideal] carries aqueous as present')
      return idealGas.propertyAt(phase, field, p, T)
    },
  })
  const raw = (w: number) => { const s = splitPhases(feed(w), faceWith('present').ksetAt(5e6, 300)); return s.amounts[1]! / feed(w).reduce((a, b) => a + b, 0) }
  test('the fixture: a D-8-absent aqueous β (0 < β ≤ 1e-6) at w = 1e-5, a boundary one at w = 0.1', () => {
    expect(raw(1e-5) > 0 && raw(1e-5) <= 1e-6).toBe(true)
    expect(raw(0.1) > 1e-6 && raw(0.1) < 0.005).toBe(true)
  })
  test('D-8 absent where the table holds it absent: agrees, leaves the split, nothing logged', () => {
    const { value, mismatches } = collectPresenceMismatches(() => stateAtPT(faceWith('stable-absent'), feed(1e-5), 5e6, 300, false))
    expect(value.phases.map(p => p.phase)).toEqual(['gas'])
    expect(mismatches).toEqual([])
  })
  test('D-8 absent where the table holds it present: logged, not raised, and it leaves the split', () => {
    const { value, mismatches } = collectPresenceMismatches(() => stateAtPT(faceWith('present'), feed(1e-5), 5e6, 300, false))
    expect(value.phases.map(p => p.phase)).toEqual(['gas'])
    expect(mismatches.map(m => [m.volumeId, m.phases.map(x => [x.phase, x.split, x.table])])).toEqual([['ideal', [['aqueous', 'absent', 'present']]]])
    expect(collectPresenceMismatches(() => 0).mismatches).toEqual([]) // nothing carries over between collections
  })
  test('D2-30: one volume and phase at two distinct states logs two states; a repeat of a state logs none', () => {
    const log = createPresenceLog()
    for (const T of [300, 301, 300]) log.add(collectPresenceMismatches(() => stateAtPT(faceWith('present'), feed(1e-5), 5e6, T, false)).mismatches)
    expect(log.states().map(m => m.temperature_K)).toEqual([300, 301])
  })
  test('NUM-02: an evaluation outside a collection logs nothing (a trial state is never counted)', () => {
    stateAtPT(faceWith('present'), feed(1e-5), 5e6, 302, false)
    expect(collectPresenceMismatches(() => stateAtPT(faceWith('present'), feed(1e-5), 5e6, 300, false)).mismatches.map(m => m.temperature_K)).toEqual([300])
  })
  test('the re-split conserves component moles to round-off', () => {
    const n = feed(1e-5), s = d8Split(faceWith('stable-absent'), n, 5e6, 300)
    expect(s.phases).toEqual(['gas'])
    n.forEach((v, i) => expect(Math.abs(s.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(4 * Number.EPSILON * Math.max(v, 1)))
  })
  test('a boundary-class phase no corner carries raises presence-mismatch with its class', () => {
    let raised: unknown
    try { stateAtPT(faceWith('stable-absent'), feed(0.1), 5e6, 300, false) } catch (error) { raised = error }
    expect(raised instanceof ValidityEvent && raised.reasonId === 'presence-mismatch' && /D-8 boundary/.test(raised.detail)).toBe(true)
  })
})

describe('D2-27: the reference phase leaving re-bases K', () => {
  // Gas reference; oil K (against the gas) 0.3 methane, 1e3 TEG, 1e-2 water; aqueous K 1e-3, 1e-3, 100. At 42.261 mol
  // methane, 100 TEG and 50 water the gas β is 5e-7 (D-8 absent), so the gas leaves and K is re-based on the oil.
  const [water, teg] = [components.indexOf('water'), components.indexOf('TEG')]
  const n = new Float64Array(components.length); n[methane] = 42.261020533884476; n[teg] = 100; n[water] = 50
  const all = ['present', 'present', 'present', 'present'] as const
  const face: PropertyFace = {
    ...idealGas,
    ksetAt: (_, T) => ({ outletIds: ['gas', 'oil', 'aqueous'], phases: ['gas', 'oil', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e-2 : i === teg ? 1e3 : 0.3)), Float64Array.from(components, (_, i) => (i === water ? 100 : 1e-3))], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    presenceAt: () => ({ familyId: 'ideal', cell: [0, 0], corners: { gas: all, oil: all, aqueous: all } }),
  }
  test('gas leaves, oil and aqueous stay, component moles conserved to round-off, the mismatch logged', () => {
    const raw = splitPhases(n, face.ksetAt(5e6, 300))
    const beta = raw.amounts[0]! / n.reduce((a, b) => a + b, 0)
    expect(beta > 0 && beta <= 1e-6).toBe(true)
    const { value: s, mismatches } = collectPresenceMismatches(() => d8Split(face, n, 5e6, 300))
    expect(s.phases).toEqual(['oil', 'aqueous'])
    n.forEach((v, i) => expect(Math.abs(s.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    expect(mismatches.map(m => m.phases.map(x => [x.phase, x.split, x.table]))).toEqual([[['gas', 'absent', 'present']]])
  })
})

describe('split at the edge of the negative-flash domain (RC-50, the 20HA5001-outlet c_p read)', () => {
  // The steady 20VA005 condensate at RC-50 (mol/s, as the run drew it) on hub-mixture at (1.47 MPa, 343 K), cell [7,18]:
  // a dry feed (water 1.7e-4, TEG 3.6e-28 of the feed) whose aqueous β the trace of TEG bounds at −3.1e-4.
  const feed = Float64Array.from([0.00919293518035081, 0.43595973849546604, 4.13031029897194, 2.003392721685819, 2.687297802130284, 0.8672157945715674, 1.7832752434246102, 0.8721059687408032, 1.048022323225882, 4.579775957050535, 2.1472291910163945, 1.1702930821761601, 0.4960294844048783, 0.2620942412690748, 0.08156119253845551, 0.017183329851321004, 0.0003487413061010757, 0.0038227683939255908, 0, 8.217301219278244e-27, 0, 0])
  test('the split ends with aqueous absent; gas and oil hold every mole (was split-not-converged after 256 steps)', () => {
    const face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.S.20VA002')
    const s = stateAtPT(face, feed, 1.47e6, 343, false)
    expect(s.phases.map(p => p.phase)).toEqual(['gas', 'oil'])
    feed.forEach((v, i) => expect(Math.abs(s.split.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
  })
})

describe('createStateLog (D2-39): class changes per (volume, family), the latest evaluation, exact repeats merged', () => {
  const at = (volumeId: string, familyId: string, T: number, aqueous: number): LoggedState => ({ volumeId, familyId, pressure_Pa: 5e6, temperature_K: T, moleFraction_mol_per_mol: [1], split: [{ phase: 'gas', beta: 1 - aqueous }, { phase: 'aqueous', beta: aqueous }] })
  test('first state, a D-8 class change and the last evaluation are kept; an oil and a water outlet stay apart', () => {
    const log = createStateLog()
    log.add([at('V', 'oil', 300, 0.5), at('V', 'water', 300, 0.5)])
    log.add([at('V', 'oil', 301, 0.4)]) // same classes: not kept (not the latest at the end)
    log.add([at('V', 'oil', 302, 1e-9)]) // aqueous absent: a class change
    log.add([at('V', 'oil', 303, 1e-9)])
    log.add([at('V', 'oil', 303, 1e-9)]) // an exact repeat of the latest
    expect(log.states().map(s => [s.familyId, s.temperature_K, s.evaluations])).toEqual([['oil', 300, 1], ['water', 300, 1], ['oil', 302, 1], ['oil', 303, 2]])
  })
})
