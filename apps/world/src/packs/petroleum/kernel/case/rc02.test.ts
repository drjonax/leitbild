// Boundary tests of the RC-02 keys: one F0 field per point, judged by the gate rules against op01-rc-reference-outputs
// (every gated item has its element); plateau equals RC-01 exactly; imposed recycle elements make the rate reported.
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01S1Gates } from '../../blocks/op01-s1-gates.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { referenceLookup } from '../../gates/references.ts'
import { judgeKey, type Fence } from '../../gates/rules.ts'
import { fieldFromPlatforms } from './field.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { caseMassView, rc01Keys } from './rc01.ts'
import { rc02EnvelopeElements, rc02EnvelopeKey, rc02EnvelopeSampled, rc02Keys, rc02Points, type EnvelopeOutcome } from './rc02.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'

const feedAt = (fieldLifePoint: string) => ({ streamId: 'wells-inlet', fieldLifePoint })
const flowsAt = (fieldLifePoint: string) => {
  const field = fieldFromPlatforms([{ plantId: 'p', process: 's1-train', ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { ...feedAt(fieldLifePoint), rate: 'hot-reference' } }] }], { alarmIds: [], propertyTable: loadPropertyTable() })
  field.advance(0.1)
  return field.truth('p').flows!
}
const views = rc02Points().map(point => caseMassView(flowsAt(point), feedAt(point)))
const keys = rc02Keys(views)
const parsed = caseReceiptSchema.shape.keys.parse(keys)
const fence: Fence = { contract: key => key in op01S1Gates.meta.keys, has: key => op01S1Gates.has(key as never), value: key => op01S1Gates.require(key as never, 'test') }
const refs = referenceLookup(op01RcReferenceOutputs, 'RC-02', 'op01-s1-gates')
const entry = (key: string) => {
  const found = parsed.find(k => k.key === key)!
  if (found.status !== 'measured') throw new Error(`${key} is not measured`)
  return found
}

describeCase('RC-02 over early, plateau and late', () => {
  test('the points are early, plateau and late; the keys parse with the receipt schema unchanged', () => {
    expect(rc02Points()).toEqual(['early', 'plateau', 'late'])
    expect(parsed as unknown).toEqual(keys)
  })
  test.each([
    ['rc02MassClosureError_fraction', { early: 3, plateau: 3, late: 3 }, 'green-ref'],
    ['rc02MassRateError_fraction', { early: 34, plateau: 29, late: 34 }, 'reported'],
  ] as const)('%s: one element per gated item, carrying its point; judged %s', (key, counts, status) => {
    const { elements, value } = entry(key)
    for (const [point, count] of Object.entries(counts)) expect(elements.filter(e => e.fieldLifePoint === point).length).toBe(count)
    expect(value).toBe(Math.max(...elements.map(e => e.error)))
    expect(judgeKey(fence, refs, key, entry(key)).status).toBe(status)
  })
  test('the five recycle streams are imposed at early and late, and nothing else', () => {
    const imposed = entry('rc02MassRateError_fraction').elements.filter(e => e.imposed === true).map(e => `${e.element}@${e.fieldLifePoint}`).sort()
    const valves = ['20FV4001', '23FV1001', '23FV2001', '23FV3001', '27FV1001']
    expect(imposed).toEqual(['early', 'late'].flatMap(point => valves.map(valve => `${valve}-recycle@${point}`)).sort())
  })
  // Fails under the table K (D-17): 20VA004-water at early, a solved element (not imposed), has a mass-rate error of
  // 0.1098 against the reference tolerance 0.1. Status risk reported to the owner, 11 Dec 2026. test.failing flips to a
  // failure, to be made a plain test again, when the element comes inside.
  test.failing('with the imposed marks removed, every solved element is inside its reference tolerance', () => {
    const solved = { ...entry('rc02MassRateError_fraction'), elements: entry('rc02MassRateError_fraction').elements.map(({ imposed: _, ...e }) => e) }
    expect(judgeKey(fence, refs, 'rc02MassRateError_fraction', solved).status).toBe('green-ref')
  })
  test('at plateau the elements equal RC-01 exactly', () => {
    const rc01 = rc01Keys(caseMassView(flowsAt('plateau'), feedAt('plateau')))
    const at = (key: string) => entry(key).elements.filter(e => e.fieldLifePoint === 'plateau')
    for (const [rc01Key, rc02Key] of [['rc01MassClosureError_fraction', 'rc02MassClosureError_fraction'], ['rc01MassRateError_fraction', 'rc02MassRateError_fraction']] as const) {
      const expected = rc01.find(k => k.key === rc01Key)!
      if (expected.status !== 'measured') throw new Error(`${rc01Key} is not measured`)
      expect(at(rc02Key)).toEqual([...expected.elements])
    }
  })
  test('pressure, temperature and the envelope count stay absent; the envelope names its F1 unit', () => {
    const absent = keys.filter(k => k.status === 'absent')
    expect(absent.map(k => k.key)).toEqual(['rc02PressureError_Pa', 'rc02TemperatureError_K', 'rc02EnvelopeError_count'])
    expect((absent.find(k => k.key === 'rc02EnvelopeError_count') as { reason: string }).reason).toContain('case-RC-02-envelope-F1')
  })
  test('views at other points than the case\'s are refused', () => {
    expect(() => rc02Keys(views.slice(0, 2))).toThrow('unsupported: RC-02 runs at early, plateau, late')
  })
})

// The F1 envelope count (unit 3b) on synthetic runs: the three 20VA001 levels and the booster flow from summaries; the
// booster is sampled from the LP liquid outlet's network flow where 20FV4001 is shut (plateau), imposed where it is open
// (early, late).
describeCase('the RC-02 envelope on F1', () => {
  const lpLiquid = (point: string) => op01HotReference.get('streams').find(s => s.streamId === '20VA003-liquid' && s.fieldLifePoint === point)!
  // Synthetic summaries: the oil bay at `bay`, the booster at its sampled value with the LP outlet's hot-reference moles
  // times `boosterScale`, every other level inside.
  const run = (point: string, bay: number, boosterScale: number): EnvelopeOutcome => ({
    fieldLifePoint: point, volumeId: '20VA001',
    summaries: rc02EnvelopeSampled('20VA001', point).map(v => {
      const outside = (value: number) => value > v.envelope!.high || value < v.envelope!.low
      const flags = { max: 0, maxAt_s: 0, min: 0, minAt_s: 0, crossings: {} }
      if ('variableId' in v) return { variableId: v.variableId, ...flags, outsideEnvelope: v.variableId === 'oilBayLevel.20VA001' && outside(bay) }
      const s = lpLiquid(point)
      return { streamId: v.streamId, ...flags, outsideEnvelope: outside(v.scale_per_mol_per_s * molarFlowOf(s.massFlow_kg_per_s, s.moleFraction_mol_per_mol, molarMassesAtPin()) * boosterScale) }
    }),
  })
  test('the envelope sampled at a point: 20VA001 level, interface and oil bay, with their alarm limits', () => {
    // SE-33: the booster flow is sampled every scan where it is measured (plateau), not at early or late (imposed).
    expect(rc02EnvelopeSampled('20VA001', 'plateau').filter(v => 'streamId' in v).map(v => 'streamId' in v && v.streamId)).toEqual(['20VA003-liquid'])
    expect(['early', 'late'].flatMap(point => rc02EnvelopeSampled('20VA001', point).filter(v => 'streamId' in v))).toEqual([])
    expect(rc02EnvelopeSampled('20VA001', 'plateau').flatMap(v => ('variableId' in v ? [[v.variableId, v.envelope]] : []))).toEqual([['level.20VA001', { low: 1.46, high: 2.21 }], ['interfaceLevel.20VA001', { low: 0.38, high: 1.19 }], ['oilBayLevel.20VA001', { low: 0.9, high: 1.85 }]])
  })
  test.each([
    ['all inside: 0, reported (imposed elements)', 1.38, 1, 0, 'reported'],
    ['the oil bay above its LAH at every point: 3', 1.9, 1, 3, 'reported'],
    ['the plateau booster flow below its minimum (×0.3): 1', 1.38, 0.3, 1, 'reported'],
  ] as const)('%s', (_, bay, scale, count, status) => {
    const key = rc02EnvelopeKey(rc02Points().map(point => run(point, bay, scale)))
    expect(key).toMatchObject({ status: 'measured', value: count })
    const elements = (key as { elements: ReadonlyArray<{ element?: string; fieldLifePoint?: string; imposed?: boolean }> }).elements
    expect(elements.filter(e => !e.imposed).map(e => `${e.element}@${e.fieldLifePoint}`)).toEqual(['20LT1004@early', '20LT1005@early', '20LT1006@early', '20LT1004@plateau', '20LT1005@plateau', '20LT1006@plateau', '20FIC4001@plateau', '20LT1004@late', '20LT1005@late', '20LT1006@late'])
    expect(judgeKey(fence, refs, 'rc02EnvelopeError_count', caseReceiptSchema.shape.keys.element.parse(key)).status).toBe(status)
  })
  test('a refused point leaves the key absent with its reason (20LV1002A/B at late, parked)', () => {
    const outcomes = rc02Points().map(point => (point === 'late' ? { fieldLifePoint: point, refused: 'unsupported: 20LV1002A and 20LV1002B share the aqueous outlet flow at late' } : run(point, 1.38, 1)))
    expect(rc02EnvelopeKey(outcomes)).toEqual({ key: 'rc02EnvelopeError_count', status: 'absent', reason: 'the F1 run is refused at late: unsupported: 20LV1002A and 20LV1002B share the aqueous outlet flow at late' })
    expect(rc02EnvelopeElements(run('plateau', 1.38, 1) as Parameters<typeof rc02EnvelopeElements>[0])).toHaveLength(24)
  })
})
