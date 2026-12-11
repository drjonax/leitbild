// Boundary tests of the RC-02 keys: one F0 field per point, judged by the gate rules against op01-rc-reference-outputs
// (every gated item has its element); plateau equals RC-01 exactly; imposed recycle elements make the rate reported.
import { describe, expect, test } from 'bun:test'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01S1Gates } from '../../blocks/op01-s1-gates.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { referenceLookup } from '../../gates/references.ts'
import { judgeKey, type Fence } from '../../gates/rules.ts'
import { fieldFromPlatforms } from './field.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { caseMassView, rc01Keys } from './rc01.ts'
import { rc02Keys, rc02Points } from './rc02.ts'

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
const refs = referenceLookup(op01RcReferenceOutputs, 'RC-02')
const entry = (key: string) => {
  const found = parsed.find(k => k.key === key)!
  if (found.status !== 'measured') throw new Error(`${key} is not measured`)
  return found
}

describe('RC-02 over early, plateau and late', () => {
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
