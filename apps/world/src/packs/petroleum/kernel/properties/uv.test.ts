// UV and PS at their boundary: an ideal-gas face double (hand case of OE-03 with u = h − p v: V = nRT/p, U = n(M c_p
// (T − T₀) − R T), S = n M (c_p ln(T/T₀) − (R/M) ln(p/p₀))), then a round trip on the S2 face at the line-arrival state.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import type { FaceField, PropertyFace } from './face.ts'
import { molarMassesAtPin } from './molar-mass.ts'
import { loadPropertyTableS2, s2PropertyFace } from './table-s2/adapter.ts'
import { collectPresenceMismatches, createPresenceLog, createStateLog, solvePS, solveUV, stateAtPT, type LoggedState } from './uv.ts'
import { splitPhases } from './node-split.ts'
import { presenceOf } from './freezing.ts'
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
/** The one split at (p, T) and each phase's D-8 class (D2-70: no phase leaves the split). */
const d8 = (face: PropertyFace, x: Float64Array, p: number, T: number) => {
  const split = splitPhases(x, face.ksetAt(p, T)), n = x.reduce((a, b) => a + b, 0)
  return { split, absent: split.phases.map((_, j) => split.amounts[j]! > 0 && presenceOf(split.amounts[j]! / n) === 'absent') }
}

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

describe('D2-70 (amends D2-27): a D-8-absent phase keeps its moles and its V and U; D-8 decides presence only', () => {
  // Methane, water and Na+ on a gas–aqueous double: aqueous K against the gas 1e9 for water, 1e-3 for methane, so the
  // aqueous β follows the water; Na+ is an ion carried by the aqueous phase. The aqueous phase is a dense liquid (ρ 1000
  // kg/m3, h 4000 J/(kg K) above T₀), so dropping its moles from V or U, or moving them to the gas, shows as a step.
  const [water, sodium] = [components.indexOf('water'), components.indexOf('Na+')]
  const feed = (w: number, na = 0) => { const n = Float64Array.from(N); n[water] = w; n[sodium] = na; return n }
  const flags = (f: 'present' | 'incipient') => [f, f, f, f] as const
  const faceWith = (table: 'present' | 'incipient'): PropertyFace => ({
    ...idealGas,
    ksetAt: (_, T) => ({ outletIds: ['gas', 'aqueous'], phases: ['gas', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e9 : i === sodium ? 0 : 1e-3))], carried: new Map([[sodium, 1]]), familyId: 'ideal', cell: [0, 0], ions: [sodium], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    presenceAt: () => ({ familyId: 'ideal', cell: [0, 0], corners: { gas: flags('present'), oil: ['stable-absent', 'stable-absent', 'stable-absent', 'stable-absent'], aqueous: flags(table) } }),
    propertyAt: (phase, field, p, T) => {
      if (phase !== 'aqueous') return idealGas.propertyAt(phase, field, p, T)
      // An incipient-only cell: no weighted corner carries the aqueous phase as present (stencil.ts presentBlend).
      if (table === 'incipient') throw new ValidityEvent('presence-mismatch', 'no weighted corner of cell [0,0, ideal] carries aqueous as present')
      return ({ density_kg_per_m3: 1000, enthalpy_J_per_kg: 4000 * (T - T0), entropy_J_per_kg_K: 4000 * Math.log(T / T0) } as Record<string, number>)[field]!
    },
  })
  const n = (x: Float64Array) => x.reduce((a, b) => a + b, 0)
  const beta = (w: number) => { const s = splitPhases(feed(w), faceWith('present').ksetAt(5e6, 300)); return s.amounts[1]! / n(feed(w)) }
  // The water at which the aqueous β crosses the D-8 absent threshold (bisection on the split, the class from presenceOf).
  const threshold = (() => {
    let [lo, hi] = [1e-6, 1e-3]
    for (let k = 0; k < 200; k++) { const m = (lo + hi) / 2; if (d8(faceWith('present'), feed(m), 5e6, 300).absent[1]) lo = m; else hi = m }
    return [lo, hi] as const
  })()
  const VU = (w: number) => { const at = stateAtPT(faceWith('present'), feed(w), 5e6, 300, false); return { V: at.V_m3, U: at.H_J - 5e6 * at.V_m3, nRT: n(feed(w)) * R * 300 } }
  test('the fixture: a D-8-absent aqueous β (0 < β ≤ 1e-6) at w = 1e-5, a boundary one at w = 0.1, the threshold bracketed', () => {
    expect(beta(1e-5) > 0 && beta(1e-5) <= 1e-6).toBe(true)
    expect(beta(0.1) > 1e-6 && beta(0.1) < 0.005).toBe(true)
    expect(d8(faceWith('present'), feed(threshold[0]), 5e6, 300).absent).toEqual([false, true])
    expect(d8(faceWith('present'), feed(threshold[1]), 5e6, 300).absent).toEqual([false, false])
  })
  // Continuity across β = 1e-6 at fixed (p, T): the change of V and U over a water step that straddles the threshold is
  // the smooth slope's (the same step wholly below and wholly above), not a step (D2-27's removal stepped both).
  const dw = 0.1 * threshold[0]
  test.each([
    ['straddling', threshold[0] - dw / 2],
    ['wholly below', threshold[0] - 2 * dw],
    ['wholly above', threshold[1] + dw],
  ])('V and U over a water step %p the threshold change at the smooth slope', (_, w0) => {
    const [a, b] = [VU(w0), VU(w0 + dw)]
    const [below0, below1] = [VU(threshold[0] - 2 * dw), VU(threshold[0] - dw)]
    const slopeV = (below1.V - below0.V) / below0.V, slopeU = (below1.U - below0.U) / below0.nRT
    expect(Math.abs((b.V - a.V) / a.V - slopeV)).toBeLessThanOrEqual(1e-3 * Math.abs(slopeV))
    expect(Math.abs((b.U - a.U) / a.nRT - slopeU)).toBeLessThanOrEqual(1e-3 * Math.abs(slopeU))
  })
  test('presence: the kept absent phase is not reported, its D-8 class is logged (removed), and a table mismatch is logged, never raised', () => {
    const { value, mismatches, states } = collectPresenceMismatches(() => stateAtPT(faceWith('present'), feed(1e-5), 5e6, 300, false))
    expect(value.phases.map(p => p.phase)).toEqual(['gas'])
    expect(value.split.phases).toEqual(['gas'])
    expect(states.map(s => s.split.map(x => [x.phase, x.removed === true]))).toEqual([[['gas', false], ['aqueous', true]]])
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
  test.each([
    ['water only', 1e-5, 0],
    ['an ion only the absent aqueous phase carries', 1e-5, 1e-9],
  ])('moles: %p — every phase keeps its moles (Σ = N to 1e-12), the ion stays in the absent aqueous phase, nothing refused', (_, w, na) => {
    const x = feed(w, na), { split, absent } = d8(faceWith('present'), x, 5e6, 300)
    expect(split.phases).toEqual(['gas', 'aqueous'])
    expect(absent).toEqual([false, true])
    x.forEach((v, i) => expect(Math.abs(split.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    expect(split.moles[1]![sodium]).toBe(na)
    expect(split.moles[0]![sodium]).toBe(0)
    // The reported state leaves the absent phase's moles out: they stay in the inventory, drawn by no vessel outlet.
    const at = stateAtPT(faceWith('present'), x, 5e6, 300, false)
    expect(at.split.moles.length).toBe(1)
    x.forEach((v, i) => expect(Math.abs(at.split.moles[0]![i]! + split.moles[1]![i]! - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    // D2-71: the held split (what a line cell donates) is the whole split, Σ = N, with the absent phase at the properties
    // V and U read (its V and U are the state's less the reported phases').
    expect(at.held.phases.map(p => p.phase)).toEqual(['gas', 'aqueous'])
    x.forEach((v, i) => expect(Math.abs(at.held.split.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    expect(Math.abs(at.held.phases.reduce((sum, p) => sum + p.moles * p.molarVolume_m3_per_mol, 0) - at.V_m3)).toBeLessThanOrEqual(1e-12 * at.V_m3)
    expect(Math.abs(at.held.phases.reduce((sum, p) => sum + p.moles * p.molarEnthalpy_J_per_mol, 0) - at.H_J)).toBeLessThanOrEqual(1e-12 * Math.abs(at.H_J))
  })
  test.each([
    ['D-8 absent (w = 1e-5)', 1e-5, /D-8 absent/],
    ['D-8 boundary (w = 0.1)', 0.1, /D-8 boundary/],
  ])('a kept phase no weighted corner carries as present raises presence-mismatch with its class: %p', (_, w, cls) => {
    let raised: unknown
    try { stateAtPT(faceWith('incipient'), feed(w), 5e6, 300, false) } catch (error) { raised = error }
    expect(raised instanceof ValidityEvent && raised.reasonId === 'presence-mismatch' && cls.test(raised.detail)).toBe(true)
  })
})

describe('D2-70: the reference phase D-8 absent keeps its moles; K is not re-based (Q-REBASE)', () => {
  // Gas reference; oil K (against the gas) 0.3 methane, 1e3 TEG, 1e-2 water; aqueous K 1e-3, 1e-3, 100. At 42.261 mol
  // methane, 100 TEG and 50 water the gas β is 5e-7 (D-8 absent).
  const [water, teg] = [components.indexOf('water'), components.indexOf('TEG')]
  const n = new Float64Array(components.length); n[methane] = 42.261020533884476; n[teg] = 100; n[water] = 50
  const all = ['present', 'present', 'present', 'present'] as const
  const face: PropertyFace = {
    ...idealGas,
    ksetAt: (_, T) => ({ outletIds: ['gas', 'oil', 'aqueous'], phases: ['gas', 'oil', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e-2 : i === teg ? 1e3 : 0.3)), Float64Array.from(components, (_, i) => (i === water ? 100 : 1e-3))], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    presenceAt: () => ({ familyId: 'ideal', cell: [0, 0], corners: { gas: all, oil: all, aqueous: all } }),
  }
  test('the split is the first split: gas absent and kept with its moles, Σ = N to 1e-12, the mismatch logged', () => {
    const raw = splitPhases(n, face.ksetAt(5e6, 300))
    const beta = raw.amounts[0]! / n.reduce((a, b) => a + b, 0)
    expect(beta > 0 && beta <= 1e-6).toBe(true)
    const s = d8(face, n, 5e6, 300)
    expect(s.split.phases).toEqual(['gas', 'oil', 'aqueous'])
    expect(s.absent).toEqual([true, false, false])
    n.forEach((v, i) => expect(Math.abs(s.split.moles.reduce((sum, m) => sum + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    // The logged split (stateAtPT) is that split: the gas flagged removed at its β, oil and aqueous reported.
    const { value: at, mismatches, states } = collectPresenceMismatches(() => stateAtPT(face, n, 5e6, 300, false))
    expect(at.split.phases).toEqual(['oil', 'aqueous'])
    at.split.moles.forEach((m, j) => expect(Array.from(m)).toEqual(Array.from(raw.moles[j + 1]!)))
    expect(states.map(x => x.split.map(y => [y.phase, y.beta, y.removed === true]))).toEqual([[['gas', beta, true], ['oil', raw.amounts[1]! / n.reduce((a, b) => a + b, 0), false], ['aqueous', raw.amounts[2]! / n.reduce((a, b) => a + b, 0), false]]])
    expect(mismatches.map(m => m.phases.map(x => [x.phase, x.split, x.table]))).toEqual([[['gas', 'absent', 'present']]])
  })
})

describe('D-31 on the S2 route: no present corner of any family carries a null h or s (a kept absent phase cannot meet one)', () => {
  test('every carried (cell, phase) of every family reads h and s at mid-cell without null-caloric-value', () => {
    const table = loadPropertyTableS2(), { pressure_Pa: P, temperature_K: Tg } = table.grid
    const hits: string[] = []
    for (const familyId of [...new Set(table.volumeFamilies.map(v => v.familyId)), ...table.families.map(f => f.familyId)]) {
      const face = s2PropertyFace(table, components, table.volumeFamilies[0]!.volumeId, familyId)
      for (let i = 0; i + 1 < P.length; i++) for (let j = 0; j + 1 < Tg.length; j++) {
        const [p, T] = [Math.sqrt(P[i]! * P[i + 1]!), (Tg[j]! + Tg[j + 1]!) / 2]
        for (const phase of ['gas', 'oil', 'aqueous'] as const) for (const field of ['enthalpy_J_per_kg', 'entropy_J_per_kg_K'] as const) {
          try { face.propertyAt(phase, field, p, T) } catch (error) { if (error instanceof ValidityEvent && error.reasonId === 'null-caloric-value') hits.push(`${familyId} [${i},${j}] ${phase} ${field}`) }
        }
      }
    }
    expect(hits).toEqual([])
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
