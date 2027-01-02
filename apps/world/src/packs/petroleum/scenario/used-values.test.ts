// AR-11 V3 by values (code trial row 1): small made-up receipts and blocks.
import { describe, expect, test } from 'bun:test'
import { valueDifferences, type LeafValue, type UsedValue } from './used-values.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { validityRefusals } from './expand.ts'

const fence = 'op01-fluid-catalogue'
const block = { fluids: [{ id: 'A', z: 0.1, designProperties: [{ quantity: 'wax', value: 300, note: 'x' }, { quantity: 'pour', value: 280 }], tags: [] }] }
const flatten = (of: unknown, name: string, path = ''): UsedValue[] => {
  if (Array.isArray(of)) return of.length === 0 ? [{ fence: name, path, value: '[]' }] : of.flatMap((v, k) => flatten(v, name, `${path}[${k}]`))
  if (of !== null && typeof of === 'object') { const e = Object.entries(of); return e.length === 0 ? [{ fence: name, path, value: '{}' }] : e.flatMap(([k, v]) => flatten(v, name, path === '' ? k : `${path}.${k}`)) }
  return [{ fence: name, path, value: of as LeafValue }]
}
const used = flatten(block, fence), wax = [{ fence, path: 'fluids[].designProperties[quantity=wax]' }]
const edit = (change: (copy: any) => void) => { const copy = structuredClone(block); change(copy); return copy }

describe('valueDifferences', () => {
  test.each([
    ['nothing changed', block, []],
    ['a changed wax temperature passes', edit(b => { b.fluids[0].designProperties[0].value = 338.9 }), []],
    ['a changed pour point refuses', edit(b => { b.fluids[0].designProperties[1].value = 281 }), [`${fence}#fluids[0].designProperties[1].value was 280, is 281`]],
    ['the last bit counts: no band', edit(b => { b.fluids[0].z = 0.10000000000000002 }), [`${fence}#fluids[0].z was 0.1, is 0.10000000000000002`]],
    ['an unknown new field refuses', edit(b => { b.fluids[0].extra = 1 }), [`${fence}#fluids[0].extra is new (1)`]],
    ['a missing value refuses', edit(b => { delete b.fluids[0].z }), [`${fence}#fluids[0].z is missing in the block`]],
    ['a filled empty list refuses', edit(b => { b.fluids[0].tags.push('t') }), [`${fence}#fluids[0].tags[0] is new ("t")`, `${fence}#fluids[0].tags is missing in the block`]],
  ] as const)('%s', (_, now, expected) => { expect(valueDifferences(fence, now, used, wax)).toEqual([...expected]) })

  test('a value twice in the receipt refuses, and a bare name on notUsed leaves nothing out', () => {
    expect(valueDifferences(fence, block, [...used, used[0]!], wax)).toEqual([`${fence}#fluids[0].id stands twice in the receipt`])
    expect(valueDifferences(fence, edit(b => { b.fluids[0].designProperties[0].value = 1 }), used, [{ fence, path: 'value' }])).toHaveLength(1)
  })
})

describe('AR-11 V3 with a receipt that lists its values', () => {
  const pin = readScenarioInputs(), element = pin.rf1Instances.find(e => e.fluidId === 'FL-S1')!
  const usedValues = pin.fluidBlocks.flatMap(b => flatten(b.block, b.fence))
  // The hashes are wrong on purpose: with the list, the values decide.
  const receipt: ScenarioInputs['propertyTableReceipt'] = { state: 'present', receiptId: 'receipt:test', coveredEntries: ['FL-S1', 'W-S1', 'W-COND'], consumedBlocks: [], usedValues, notUsed: [{ fence, path: 'fluids[].designProperties[quantity=waxAppearanceTemperatureStockTank]' }] }
  const inputs = (change?: (fluids: any[]) => void): ScenarioInputs => ({ ...pin, propertyTableReceipt: receipt, fluidBlocks: pin.fluidBlocks.map(b => { if (b.fence !== fence || change === undefined) return b; const copy = structuredClone(b.block) as any; change(copy.fluids); return { fence, block: copy } }) })
  test('the same values pass whatever the hashes, a changed wax temperature passes, an unknown field refuses by name', () => {
    expect(validityRefusals(element, inputs())).toEqual([])
    let touched = 0
    expect(validityRefusals(element, inputs(fluids => { for (const f of fluids) for (const p of f.designProperties ?? []) if (p.quantity === 'waxAppearanceTemperatureStockTank') { p.value = 1; p.value_K = 1; touched++ } }))).toEqual([])
    expect(touched).toBeGreaterThan(0)
    const refused = validityRefusals(element, inputs(fluids => { fluids[0].unknownField = 7 }))
    expect(refused.map(r => r.code)).toEqual(['property_receipt_stale'])
    expect(refused[0]!.reason).toContain(`${fence}#fluids[0].unknownField is new (7)`)
  })
  test('without the list the old hash rule stands', () => {
    const { usedValues: _, notUsed: __, ...old } = receipt as Extract<typeof receipt, { state: 'present' }>
    expect(validityRefusals(element, { ...pin, propertyTableReceipt: old }).map(r => r.code)).toEqual(['property_receipt_stale'])
  })
})
