// Boundary test of kernel/equipment/vessel.ts on the HP vessel geometry (op01-s-hp-separator at the pin: D 2.9 m,
// L 9.1 m, weir at 7.0 m, h_w 1.98 m, C_d 0.605, 2:1 heads): OE-05 level ↔ volume with the half-head rule, the OE-07
// weir, and the validity events E-5, E-6 and E-7 at zero gas space.
import { describe, expect, test } from 'bun:test'
import { compartmentLevel, compartmentVolume, vesselGeometry, vesselLevels, type Compartment, type VesselLiquids } from './vessel.ts'
import { ValidityEvent, withWarnings } from '../properties/validity.ts'

const hp = vesselGeometry('20VA001')
const raised = (run: () => unknown): string => {
  try { run() } catch (error) { return error instanceof ValidityEvent ? `validity ${error.reasonId}` : String(error).startsWith('Error: unsupported:') ? 'unsupported' : String(error) }
  return 'none'
}

// Hand cases. At h = R = 1.45 m: A = πR²/2, the two heads hold 2πaR²/3 with a = D/4 = 0.725 m, a compartment half of
// that: separation 7.0·π·1.45²/2 + π·0.725·1.45²/3 = 24.714451 m3, dV/dh = 2·7.0·1.45 + π·0.725·1.45/2 = 21.951300 m2;
// oil bay 2.1·π·1.45²/2 + π·0.725·1.45²/3 = 8.531715 m3. Full (h = D): πD²L/4 + πD³/12 over both = 66.492332 m3.
const volumes: ReadonlyArray<readonly [string, Compartment, number, number, number | undefined]> = [
  ['separation at h = R', 'separation', 1.45, 24.714451257, 21.951299639],
  ['oil bay at h = R', 'oilBay', 1.45, 8.531714799, undefined],
  ['separation at the normal interface 1.06 m', 'separation', 1.06, 16.265493509, 21.083781658],
  ['separation at the normal level 2.065 m', 'separation', 2.065, 37.768478770, 19.737873724],
  ['oil bay at the normal oil-bay level 1.38 m', 'oilBay', 1.38, 7.990079266, undefined],
  ['empty', 'separation', 0, 0, 0],
]

describe('OE-05 on the HP vessel', () => {
  test.each(volumes)('%s', (_, compartment, h, volume, slope) => {
    const found = compartmentVolume(hp, compartment, h)
    expect(found.volume_m3).toBeCloseTo(volume, 8)
    if (slope !== undefined) expect(found.dVdh_m2).toBeCloseTo(slope, 8)
  })

  test('the two compartments full hold the shell and heads, πD²L/4 + πD³/12 = 66.492332 m3', () => {
    expect(compartmentVolume(hp, 'separation', 2.9).volume_m3 + compartmentVolume(hp, 'oilBay', 2.9).volume_m3).toBeCloseTo(66.492332112, 8)
  })

  test('level from volume returns the level within 1e-11 D at 1 % steps of D, and dV/dh matches a central difference', () => {
    for (const compartment of ['separation', 'oilBay'] as const) {
      for (let k = 1; k < 100; k++) {
        const h = 0.029 * k
        expect(Math.abs(compartmentLevel(hp, compartment, compartmentVolume(hp, compartment, h).volume_m3) - h)).toBeLessThan(2.9e-11)
        const e = 1e-6
        const central = (compartmentVolume(hp, compartment, h + e).volume_m3 - compartmentVolume(hp, compartment, h - e).volume_m3) / (2 * e)
        expect(compartmentVolume(hp, compartment, h).dVdh_m2 / central).toBeCloseTo(1, 7)
      }
    }
  })
})

const at = (interfaceLevel: number, level: number, oilBayLevel: number): VesselLiquids => {
  const aqueous = compartmentVolume(hp, 'separation', interfaceLevel).volume_m3
  return { separationAqueous_m3: aqueous, separationOil_m3: compartmentVolume(hp, 'separation', level).volume_m3 - aqueous, oilBay_m3: compartmentVolume(hp, 'oilBay', oilBayLevel).volume_m3 }
}
// Weir hand case at the normal level: b_w = 2√(1.98·0.92) = 2.699333 m, head 0.085 m,
// q = 0.605·(2/3)·√(2·9.80665)·2.699333·0.085^1.5 = 0.119488 m3/s (plateau oil is about 0.118 m3/s).
const levels: ReadonlyArray<readonly [string, VesselLiquids, string | number]> = [
  ['normal levels: free overflow at the OE-07 weir law', at(1.06, 2.065, 1.38), 0.119488014],
  ['liquid below the crest: no overflow', at(1.06, 1.9, 1.38), 0],
  ['interface at the crest: water over the weir (E-5)', at(1.99, 2.2, 1.38), 'validity water-over-weir'],
  ['oil bay at the crest: overflow not free (E-5)', at(1.06, 2.065, 1.98), 'validity weir-not-free'],
  ['no aqueous layer: the interface at the bottom (E-14)', { ...at(1.06, 1.9, 1.38), separationAqueous_m3: 0 }, 0],
  ['an empty oil bay: its level at the bottom', { ...at(1.06, 1.9, 1.38), oilBay_m3: 0 }, 0],
  ['a negative volume is a lost layer (E-6)', { ...at(1.06, 1.9, 1.38), oilBay_m3: -1e-9 }, 'validity layer-lost'],
  ['a full separation section: no gas space (E-7 at zero)', { separationAqueous_m3: 20, separationOil_m3: 40, oilBay_m3: 5 }, 'validity gas-space-lost'],
]

describe('OE-07 levels and weir on the HP vessel', () => {
  test.each(levels)('%s', (_, liquids, expected) => {
    if (typeof expected === 'string') { expect(raised(() => vesselLevels(hp, liquids))).toBe(expected); return }
    const found = vesselLevels(hp, liquids)
    expect(found.weirFlow_m3_per_s).toBeCloseTo(expected, 8)
    expect(found.interfaceLevel_m).toBeCloseTo(compartmentLevel(hp, 'separation', liquids.separationAqueous_m3), 12)
  })

  test('where the run goes on, each of these stops is one warning and the levels stay in the vessel', () => {
    for (const [, liquids, expected] of levels) {
      const { value, warnings } = withWarnings(() => vesselLevels(hp, liquids)), reasons = warnings.map(w => `validity ${w.reasonId}`)
      if (typeof expected === 'string') expect(reasons).toEqual([expected]); else expect(value).toEqual(vesselLevels(hp, liquids))
      for (const h of [value.level_m, value.interfaceLevel_m, value.oilBayLevel_m]) expect(h >= 0 && h <= hp.internalDiameter_m).toBe(true)
    }
  })
  test('over a drowned weir the two sides level out: no flow at equal levels, the same flow both ways', () => {
    const flow = (level: number, bay: number) => withWarnings(() => vesselLevels(hp, at(1.06, level, bay))).value.weirFlow_m3_per_s
    expect(flow(2.2, 2.2)).toBeCloseTo(0, 12)
    expect(flow(2.1, 2.3)).toBeCloseTo(-flow(2.3, 2.1), 8)
    expect(flow(2.3, 2.1)).toBeGreaterThan(0)
  })

  test('another vessel or head type is refused', () => {
    expect(raised(() => vesselGeometry('20VA003'))).toBe('unsupported')
    expect(raised(() => compartmentVolume({ ...hp, headType: 'torispherical' }, 'separation', 1))).toBe('unsupported')
  })
})
