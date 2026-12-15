// The S2 table module (D2-04) at its boundary: the typed loader checks its payload hash, and the shaped families
// carry exactly the receipt's counts that op01-property-method-s2#phasePresenceCells states.
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { loadPhasePropertiesTableS2, phasePropertiesTableS2Meta, phasePropertiesTableS2Receipt } from '../blocks/phase-properties-table-s2.ts'
import { op01PropertyMethodS2 } from '../blocks/op01-property-method-s2.ts'
import { loadShapedTableS2, sha256Hex } from '../blocks/reader.ts'

describe('blocks/phase-properties-table-s2', () => {
  const families = loadPhasePropertiesTableS2()
  const counts = op01PropertyMethodS2.get('phasePresenceCells')
  const sum = (f: (family: (typeof families)[number]) => number) => families.reduce((total, family) => total + f(family), 0)

  test('receipt id and table hash are the block\'s and the receipt\'s', () => {
    expect(phasePropertiesTableS2Receipt.receiptId).toBe(String(op01PropertyMethodS2.get('propertyTableReceipt')))
    expect(phasePropertiesTableS2Meta.tableSha256).toBe(phasePropertiesTableS2Receipt.tableSha256)
  })

  test('cell lists and flags match op01-property-method-s2#phasePresenceCells', () => {
    expect(sum(f => f.cells.held.length)).toBe(counts.heldCells_count)
    expect(sum(f => f.cells.extrapolatedCorners.length)).toBe(counts.extrapolatedCorners_count)
    expect(sum(f => f.cells.validityEvent.length)).toBe(counts.validityEventCells_count)
    expect(sum(f => Object.values(f.presence).reduce((n, codes) => n + codes.filter(code => code === -1).length, 0))).toBe(counts.stableAbsentFlags_count)
  })

  test('a node without a value has no row; nothing is filled', () => {
    for (const family of families) for (const phase of ['gas', 'oil', 'aqueous'] as const) {
      family.presence[phase].forEach((code, n) => expect(family.props[phase].rowOf[n]! >= 0).toBe(code === 1))
    }
  })

  test('the loader refuses a payload whose sha256 differs', () => {
    expect(() => loadShapedTableS2(phasePropertiesTableS2Meta.payloadSha256, '[]')).toThrow(/sha256/)
    expect(loadShapedTableS2(sha256Hex('[]'), '[]')).toEqual([])
  })

  test('sha256Hex is FIPS 180-4', () => {
    const text = 'abcé'.repeat(40)
    expect(sha256Hex(text)).toBe(createHash('sha256').update(text).digest('hex'))
  })
})
