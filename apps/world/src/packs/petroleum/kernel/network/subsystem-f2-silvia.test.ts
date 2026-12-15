// Silvia's F2 start at its boundary (`createSilviaF2(...).steady.startGuess`, levels read back through `values`) on the
// S2 table: at each point a start level the block holds is read unchanged (the start inventory gives it back); an absent
// one raises unsupported naming key, element and point, never NaN (owner Q-RP3-1 (a); CR-46: 20VA002's interface
// level is absent at RC-49). Expected values come from the block at the pin.
import { describe, expect, test } from 'bun:test'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { UnsupportedError } from '../unsupported.ts'
import { f2Scales } from './subsystem-f2.ts'
import { createSilviaF2 } from './subsystem-f2-silvia.ts'
import { silviaFeedAt } from './subsystem-f2-silvia-held.ts'

type Row = Readonly<Record<string, unknown>>
const table = loadPropertyTableS2()
const flash = { tolerance: 1e-14, maxIterations: 30 }
const feed = { streamId: 'wells-inlet', fieldLifePoint: 'late' }
const [slug, mp] = ['OP01.S.20VA005', 'OP01.S.20VA002'] as const
const block = (tag: string, pointId: string, key: string): unknown => (op01FieldHotReference.get('fieldEquipment') as ReadonlyArray<Row>).find(e => e.tag === tag && e.pointId === pointId)![key]
const started = (pointId: string) => {
  const at = silviaFeedAt(feed, pointId, table)
  const ports = [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, at: { kind: 'node' as const, id: at.node } }, { portId: 'hub-inlet', kind: 'production', usedInS1: false }]
  const part = createSilviaF2({ plantId: 'OP01.S', ports, inletPortId: 'hub-inlet', feed }, { table, pointId, flash, scales: f2Scales(table, pointId, 8, at) })
  part.steady.startGuess(pointId, new Float64Array(part.size))
  return part
}
const outcome = (pointId: string, variableId: string): number | string => {
  try { return started(pointId).values.read(variableId) } catch (e) { return e instanceof UnsupportedError ? e.message : `not unsupported: ${(e as Error).message}` }
}
const absent = (tag: string, pointId: string, key: string) => `unsupported: op01-field-hot-reference#fieldEquipment[tag=${tag},pointId=${pointId}].${key} (absent at the pin) is built in a deepen- unit (E-14: a layer absent at the start)`

describe('Silvia F2 start levels (absent is absent)', () => {
  const present: ReadonlyArray<readonly [string, string, string, string]> = ['rf1', 'RC-48', 'RC-50'].flatMap(p => [
    [p, `interfaceLevel.${mp}`, mp, 'interfaceLevel_m'], [p, `level.${mp}`, mp, 'liquidLevel_m'], [p, `oilBayLevel.${mp}`, mp, 'oilBayLevel_m'],
    [p, `interfaceLevel.${slug}`, slug, 'interfaceLevel_m'], [p, `level.${slug}`, slug, 'liquidLevel_m'],
  ] as const)
  test.each(present)('%s: %s is the block\'s value, read unchanged', (pointId, variableId, tag, key) => {
    const expected = block(tag, pointId, key)
    expect(typeof expected).toBe('number')
    expect(outcome(pointId, variableId) as number).toBeCloseTo(expected as number, 9)
  })
  test('RC-49: 20VA002 interface level is absent at the pin and the start raises unsupported, not NaN', () => {
    expect(block(mp, 'RC-49', 'interfaceLevel_m')).toBeUndefined()
    expect(outcome('RC-49', `interfaceLevel.${mp}`)).toBe(absent(mp, 'RC-49', 'interfaceLevel_m'))
  })
})
