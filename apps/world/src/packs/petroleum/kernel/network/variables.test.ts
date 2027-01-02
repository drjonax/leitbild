// Boundary test of kernel/network/variables: a variable's quantity and unit, and its volume (HF-14).
import { describe, expect, test } from 'bun:test'
import { quantityOf, volumeOf } from './variables.ts'

describe('the quantity and unit of a variable (HF-14)', () => {
  test.each([
    ['pressure.20VA001', { quantity: 'pressure', unit: 'Pa' }],
    ['level.20VA001', { quantity: 'level', unit: 'm' }],
    ['interfaceLevel.20VA001', { quantity: 'level', unit: 'm' }],
    ['oilBayLevel.20VA001', { quantity: 'level', unit: 'm' }],
    ['travel.20LV1001', { quantity: 'travel', unit: '1' }],
    ['oilBayMass.20VA001', { quantity: 'mass', unit: 'kg' }],
    ['temperature.20VA001', { quantity: 'temperature', unit: 'K' }],
    ['volumeFlow.20PA001A', { quantity: 'volume-flow', unit: 'm3/s' }],
    ['pressure', 'unsupported'],
    ['toString.20VA001', 'unsupported'],
  ] as const)('%s', (variableId, expected) => {
    if (expected === 'unsupported') expect(() => quantityOf(variableId)).toThrow(/^unsupported/)
    else expect(quantityOf(variableId)).toEqual(expected)
  })
})

describe('the volume of a variable', () => {
  test('oilBayLevel.20VA001 is on 20VA001', () => expect(volumeOf('oilBayLevel.20VA001')).toBe('20VA001'))
})
