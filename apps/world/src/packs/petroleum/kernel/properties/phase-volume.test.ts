// Boundary test of kernel/properties/phase-volume.ts: liquid molar volumes bilinear in (ln p, T) on a family face, over
// the corners that carry the phase (phase-properties#phase-properties-at-runtime). The 2 × 2 face is a test double.
import { describe, expect, test } from 'bun:test'
import { boundaryLiquidPhases, phaseMolarVolumesAt } from './phase-volume.ts'
import { boundaryRecord, caloricFields, familyOfVolume, loadPropertyTable, TableValueRefused, type TableFamily } from './table-reader.ts'
import { ValidityEvent } from './validity.ts'

const grid = { pressure_Pa: [1e6, 4e6], temperature_K: [300, 400] }
const caloric = Object.fromEntries(caloricFields.map(field => [field, [[1, 1], [1, 1]]]))
const face = (patch: { stableAbsent?: number[][]; oilV?: (number | null)[][]; cellEvent?: number } = {}): TableFamily => ({
  familyId: 'f', components: ['a'], moleFraction_mol_per_mol: [1],
  nodes: {
    lnK: { oil: [], aqueous: [] }, lnKVsOil: { aqueous: [] }, belowFreezingAqueous: [[0, 0], [0, 0]], validityEvent: [[0, 0], [0, 0]],
    stableAbsent: patch.stableAbsent ?? [[0, 0], [0, 0]],
    presence: { gas: [[1, 1], [1, 1]], oil: [[1, 1], [1, 1]], aqueous: [[1, 1], [1, 1]] },
    props: {
      gas: caloric, oil: { ...caloric, molarVolume_m3_per_mol: patch.oilV ?? [[1e-4, 2e-4], [3e-4, 4e-4]] },
      aqueous: { ...caloric, density_kg_per_m3: [[1000, 900], [1100, 1000]] },
    },
  } as unknown as TableFamily['nodes'],
  lnKExtrapolated: [],
  cells: { held: [[0]], forcedHold: [[0]], extrapolated: [[0]], validityEvent: [[patch.cellEvent ?? 0]], validityEventReason: { '0,0': 'node flash failed' } },
})
const outcome = (run: () => { oil_m3_per_mol: number; aqueous_m3_per_mol: number }): string | readonly [number, number] => {
  try { const v = run(); return [v.oil_m3_per_mol, v.aqueous_m3_per_mol] } catch (error) {
    if (error instanceof TableValueRefused) return 'refused'
    return error instanceof ValidityEvent ? `validity ${error.reasonId}` : String(error)
  }
}

// Hand cases: at (2e6 Pa, 350 K) the weights are u = ln 2 / ln 4 = 1/2 and w = 1/2, so every corner weighs 1/4.
// Oil: (1 + 2 + 3 + 4)/4 · 1e-4 = 2.5e-4. Aqueous ρ = (1000 + 900 + 1100 + 1000)/4 = 1000, v̄ = 0.018/1000 = 1.8e-5.
// With the oil absent at corner [1][1] (bit 2): (1 + 2 + 3)/3 · 1e-4 = 2e-4, the aqueous unchanged.
const cases: ReadonlyArray<readonly [string, TableFamily, number, number, string | readonly [number, number]]> = [
  ['a node reads its own value', face(), 1e6, 300, [1e-4, 0.018 / 1000]],
  ['the cell centre in (ln p, T) is the corner mean', face(), 2e6, 350, [2.5e-4, 1.8e-5]],
  ['a stable-absent corner is left out and the weights renormalised', face({ stableAbsent: [[0, 0], [0, 2]] }), 2e6, 350, [2e-4, 1.8e-5]],
  ['a null at a carrying corner is refused', face({ oilV: [[1e-4, null], [3e-4, 4e-4]] }), 2e6, 350, 'refused'],
  ['a NaN at a carrying corner is refused', face({ oilV: [[1e-4, Number.NaN], [3e-4, 4e-4]] }), 2e6, 350, 'refused'],
  ['a null at a stable-absent corner is not read', face({ stableAbsent: [[0, 2], [0, 0]], oilV: [[1e-4, null], [3e-4, 4e-4]] }), 1e6, 300, [1e-4, 1.8e-5]],
  ['a state above the grid raises outside-table', face(), 5e6, 350, 'validity outside-table'],
  ['a validity-event cell raises', face({ cellEvent: 8 }), 2e6, 350, 'validity validity-event-cell'],
]

describe('liquid molar volumes on a family face', () => {
  test.each(cases)('%s', (_, family, p, T, expected) => {
    const found = outcome(() => phaseMolarVolumesAt(family, grid, p, T, 0.018))
    if (typeof expected === 'string') expect(found).toBe(expected)
    else {
      expect(found[0] as number).toBeCloseTo(expected[0], 15)
      expect(found[1] as number).toBeCloseTo(expected[1], 15)
    }
  })

  test('the table at the pin: 20VA001 oil at 4.0 MPa and 353.15 K gives the HP page plateau density 767.0 kg/m3 within 1 %', () => {
    const table = loadPropertyTable()
    const record = boundaryRecord(table, 'wells-inlet', 'plateau')
    const { oil, aqueous } = boundaryLiquidPhases(table, record)
    const family = familyOfVolume(table, '20VA001')
    const molar = (record.phases as { oil: { molarMass_kg_per_mol: number }; aqueous: { molarMass_kg_per_mol: number } })
    const v = phaseMolarVolumesAt(family, table.layout.grid, 4e6, 353.15, molar.aqueous.molarMass_kg_per_mol)
    expect(molar.oil.molarMass_kg_per_mol / v.oil_m3_per_mol / 767.0).toBeCloseTo(1, 2)
    expect(molar.aqueous.molarMass_kg_per_mol / v.aqueous_m3_per_mol / 976.5).toBeCloseTo(1, 2)
    expect(oil.moleFraction_mol_per_mol.length).toBe(family.components.length)
    expect(aqueous.density_kg_per_m3).toBeGreaterThan(oil.density_kg_per_m3)
  })
})
