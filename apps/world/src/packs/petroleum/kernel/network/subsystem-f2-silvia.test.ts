// Silvia's F2 start at its boundary (`createSilviaF2(...).steady.startGuess`, levels read back through `values`) on the
// S2 table: at each point a start level the block holds is read unchanged (the start inventory gives it back); an absent
// one raises unsupported naming key, element and point, never NaN (owner Q-RP3-1 (a); CR-46: 20VA002's interface
// level is absent at RC-49). Expected values come from the block at the pin.
import { describe, expect, test } from 'bun:test'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { solveUV } from '../properties/uv.ts'
import { withWarnings } from '../properties/validity.ts'
import { UnsupportedError } from '../unsupported.ts'
import { components, f2Scales, faceOf } from './subsystem-f2.ts'
import { silvia } from './subsystem-f2-operator.fixture.test.ts'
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

// E-5 where the run goes on (operating-equations, Edges where the run goes on with a warning), at the vessel itself.
describe('20VA002 over its weir', () => {

  const at = (waterTimes: number, bayShare?: number) => {
    const { part } = silvia(), y = part.state(), inv = part.steady.inventories!.find(i => i.volumeId.endsWith(mp))!, nc = inv.nc, o = inv.offset
    const s = solveUV(faceOf(table, inv.volumeId), y.slice(o, o + nc), y[o + nc]!, inv.volume_m3, { pressure_Pa: part.values.read(`pressure.${inv.volumeId}`), temperature_K: 330 }, { tolerance: 1e-12, maxIterations: 60 })
    const layer = (phase: 'oil' | 'aqueous') => s.phases.find(p => p.phase === phase)!
    // More water, and for it half the oil: the layer's moles with their energy.
    for (const [phase, times] of [['aqueous', waterTimes], ['oil', waterTimes === 1 ? 1 : 0.5]] as const) {
      const l = layer(phase)
      s.split.moles[s.split.phases.indexOf(phase)]!.forEach((n, i) => { y[o + i]! += (times - 1) * n })
      y[o + nc]! += (times - 1) * l.moles * (l.molarEnthalpy_J_per_mol - s.pressure_Pa * l.molarVolume_m3_per_mol)
    }
    if (bayShare !== undefined) y[o + nc + 1] = bayShare * layer('oil').moles
    return { part, y, inv, evaluate: () => { part.evaluate(0, y); const dy = new Float64Array(part.size); part.portDerivative(0, y, new Map([['hub-inlet', { component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 }]]), dy); return dy } }
  }
  /** What the two vessels gain against what crosses their edge, each component, mol/s; and the oil outlet's water. */
  const balance = ({ part, evaluate }: ReturnType<typeof at>) => {
    const { value: dy, warnings } = withWarnings(evaluate), nc = components().length, { flows } = part.steady.crossing!()
    const gained = components().map((_, i) => part.steady.inventories!.reduce((sum, inv) => sum + dy[inv.offset + i]!, 0)), crossed = components().map((_, i) => flows.reduce((sum, f) => sum + f.component_mol_per_s[i]!, 0))
    const size = Math.max(...flows.map(f => Math.max(...f.component_mol_per_s.map(Math.abs))))
    return { nc, reasons: warnings.filter(w => w.volumeId?.endsWith(mp)).map(w => w.reasonId), error: Math.max(...gained.map((g, i) => Math.abs(g - crossed[i]!))) / size, waterInOil: -flows[5]!.component_mol_per_s[components().indexOf('water')]! }
  }
  test('water over the crest runs into the bay and leaves with the oil; no mass is lost; the finer settings stop', () => {
    const normal = balance(at(1)), over = at(500), found = balance(over)
    expect([normal.reasons, found.reasons]).toEqual([[], ['water-over-weir']])
    expect(found.waterInOil).toBeGreaterThan(10 * normal.waterInOil)
    for (const b of [normal, found]) expect(b.error).toBeLessThan(1e-12)
    expect(() => at(500).evaluate()).toThrow('water-over-weir')
  })
  test('the oil bay over the crest: a warning, both sides level out, no mass lost; the finer settings stop', () => {
    const flooded = at(1, 0.8), found = balance(flooded)
    expect(found.reasons).toContain('weir-flooded')
    expect(found.error).toBeLessThan(1e-12)
    expect(() => at(1, 0.8).evaluate()).toThrow('weir-flooded')
  })
})
