// UV and PS at their boundary: an ideal-gas face double (hand case of OE-03 with u = h − p v: V = nRT/p, U = n(M c_p
// (T − T₀) − R T), S = n M (c_p ln(T/T₀) − (R/M) ln(p/p₀))), then a round trip on the S2 face at the line-arrival state.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import type { FaceField, PropertyFace } from './face.ts'
import { molarMassesAtPin } from './molar-mass.ts'
import { loadPropertyTableS2, s2PropertyFace } from './table-s2/adapter.ts'
import { solvePS, solveUV, stateAtPT } from './uv.ts'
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

describe('D2-23: a split phase no table corner carries is a presence mismatch, classed by the CR-33 keys', () => {
  // Methane and water, aqueous K (against the gas) 1e-3 for methane and 1e3 for water: both phases; the face double
  // carries no aqueous corner.
  const water = components.indexOf('water')
  const mixed = Float64Array.from(N); mixed[water] = 1
  const twoPhase: PropertyFace = {
    ...idealGas,
    ksetAt: (_, T) => ({ outletIds: ['gas', 'aqueous'], phases: ['gas', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e3 : 1e-3))], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    propertyAt: (phase, field, p, T) => {
      if (phase === 'aqueous') throw new ValidityEvent('presence-mismatch', 'no weighted corner of cell [0,0, ideal] carries aqueous as present')
      return idealGas.propertyAt(phase, field, p, T)
    },
  }
  test('raised with the phase β and its D-8 class, never kept or dropped', () => {
    let raised: unknown
    try { stateAtPT(twoPhase, mixed, 5e6, 300, false) } catch (error) { raised = error }
    const event = raised as ValidityEvent
    if (!(event instanceof ValidityEvent)) return expect(String(raised)).toBe('a presence-mismatch event')
    expect([event.reasonId, event.volumeId]).toEqual(['presence-mismatch', 'ideal'])
    expect(event.detail).toMatch(/aqueous β [0-9.e-]+ at \(5000000 Pa, 300 K\), D-8 (present|boundary|absent) \(op01-property-method#presencePresentBeta_mol_per_mol/)
  })
})
