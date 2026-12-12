// Boundary tests of the property-table reader: hash, parse, receipt record, volume face and boundary records.
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { phasePropertiesTableS1Meta, phasePropertiesTableS1Text } from '../../blocks/phase-properties-table-s1.ts'
import { op01PropertyMethod } from '../../blocks/op01-property-method.ts'
import { ValidityEvent } from './validity.ts'
import { boundaryRecord, familyOfVolume, loadPropertyTable, parseCheckedTable, propertyReceiptRecord, sha256Hex, TableValueRefused, type PropertyTable } from './table-reader.ts'

describe('sha256Hex (FIPS 180-4)', () => {
  test.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ])('vector %p', (text, digest) => {
    expect(sha256Hex(text)).toBe(digest)
  })

  test.each([55, 56, 63, 64, 65, 1000])('agrees with node:crypto at %i bytes (padding edges)', length => {
    const text = 'x'.repeat(length)
    expect(sha256Hex(text)).toBe(createHash('sha256').update(text).digest('hex'))
  })

  // The expected hash is the receipt's, as the generator copied it at the run's pin (fix-pin-s2): no literal to retype
  // at a repin; the table is pinned with the blocks; and the text is still hashed here twice (this reader and node:crypto) against it.
  test('the generated table text hashes to the receipt', () => {
    expect(phasePropertiesTableS1Meta.pin).toBe(op01PropertyMethod.meta.pin)
    expect(propertyReceiptRecord().tableSha256).toBe(phasePropertiesTableS1Meta.tableSha256)
    expect(propertyReceiptRecord().tableSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sha256Hex(phasePropertiesTableS1Text)).toBe(propertyReceiptRecord().tableSha256)
    expect(createHash('sha256').update(phasePropertiesTableS1Text, 'utf8').digest('hex')).toBe(propertyReceiptRecord().tableSha256)
  })
})

describe('property table at the pin', () => {
  test('loads checked by the receipt hash and carries it; parsed once per process (a cost test: the kernel takes the table as an input)', () => {
    const table = loadPropertyTable()
    expect(table.id).toBe(propertyReceiptRecord().receiptId.replace(/^receipt:/, ''))
    expect(table.sha256).toBe(propertyReceiptRecord().tableSha256)
    expect(loadPropertyTable()).toBe(table)
  })

  test('the parsed table is deep-frozen: no consumer can change what every field reads (SE-27)', () => {
    const table = loadPropertyTable()
    const family = table.families[0]!
    expect([table, table.layout.grid.pressure_Pa, family, family.nodes.lnK.oil[0]!, family.cells.validityEventReason].every(Object.isFrozen)).toBe(true)
    expect(() => { (family.nodes.lnK.oil[0] as number[][]).push([]) }).toThrow(TypeError)
    expect(() => { (table.layout.grid.pressure_Pa as number[])[0] = 0 }).toThrow(TypeError)
  })

  test('text whose hash differs from the receipt is refused', () => {
    expect(() => parseCheckedTable(`${phasePropertiesTableS1Text} `, propertyReceiptRecord().tableSha256)).toThrow(/not the receipt's/)
  })

  test('the receipt record is the one op01-property-method names', () => {
    const record = propertyReceiptRecord()
    expect(record.receiptId).toBe(String(op01PropertyMethod.require('propertyTableReceipt', 'test')))
    expect(record.coveredEntries).toEqual(['FL-S1', 'W-S1', 'W-COND'])
  })

  test.each(loadPropertyTable().layout.volumeFamilies.map(row => [row.volumeId, row.familyId]))('volume %s reads family %s', (volumeId, familyId) => {
    expect(familyOfVolume(loadPropertyTable(), volumeId).familyId).toBe(familyId)
  })

  test('a volume with no row, or a row naming no family, raises', () => {
    const table = loadPropertyTable()
    expect(() => familyOfVolume(table, 'no-such-volume')).toThrow(/expected exactly one row of volume no-such-volume/)
    const orphan = { ...table, layout: { ...table.layout, volumeFamilies: [{ volumeId: 'v', familyId: 'no-such-family', note: '' }] } }
    expect(() => familyOfVolume(orphan, 'v')).toThrow(/expected exactly one family no-such-family/)
  })
})

describe('boundaryRecord (D-20, D-23)', () => {
  const table = loadPropertyTable()

  test('the live wells-inlet late record holds no NaN and is returned as the table holds it', () => {
    const record = boundaryRecord(table, 'wells-inlet', 'late')
    expect(record).toBe(table.layout.boundaryDataRecords.find(r => r.streamId === 'wells-inlet' && r.fieldLifePoint === 'late')!)
  })

  test('a synthetic record holding NaN is still refused, naming the fields', () => {
    const nan = { streamId: 's', fieldLifePoint: 'p', pressure_Pa: 1, temperature_K: 1, phases: { gas: { enthalpy_J_per_kg: Number.NaN, x: [0, 1] } } }
    const withNan = { ...table, layout: { ...table.layout, boundaryDataRecords: [nan] as unknown as PropertyTable['layout']['boundaryDataRecords'] } }
    let refused: unknown
    try { boundaryRecord(withNan, 's', 'p') } catch (error) { refused = error }
    expect(refused).toBeInstanceOf(TableValueRefused)
    expect(refused).toBeInstanceOf(ValidityEvent)
    const error = refused as TableValueRefused
    expect(error.reasonId).toBe('table-value-refused')
    expect([...error.fields]).toEqual(['phases.gas.enthalpy_J_per_kg'])
  })

  test('a clean record is returned as the table holds it', () => {
    const record = boundaryRecord(table, 'wells-inlet', 'plateau')
    expect(record).toBe(table.layout.boundaryDataRecords.find(r => r.streamId === 'wells-inlet' && r.fieldLifePoint === 'plateau')!)
  })

  test('a clean synthetic record passes; one NaN anywhere refuses; an unknown record raises', () => {
    const clean = { streamId: 's', fieldLifePoint: 'p', pressure_Pa: 1, temperature_K: 1, phases: { gas: { x: [0, 1] } } }
    const withRecords = (records: unknown[]): PropertyTable => ({ ...table, layout: { ...table.layout, boundaryDataRecords: records as PropertyTable['layout']['boundaryDataRecords'] } })
    expect(boundaryRecord(withRecords([clean]), 's', 'p')).toBe(clean as never)
    const dirty = { ...clean, phases: { gas: { x: [0, Number.NaN] } } }
    expect(() => boundaryRecord(withRecords([dirty]), 's', 'p')).toThrow(/phases\.gas\.x\[1\]/)
    expect(() => boundaryRecord(withRecords([clean]), 's', 'other')).toThrow(/expected exactly one boundary record s at other/)
  })
})
