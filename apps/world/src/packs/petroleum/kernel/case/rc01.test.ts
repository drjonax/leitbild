// Boundary tests of the RC-01 mass keys: a two-stream hand case with known molar masses, then the plateau run judged
// by the gate rules against op01-rc-reference-outputs (every gated item has its element).
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01S1Gates } from '../../blocks/op01-s1-gates.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { referenceLookup } from '../../gates/references.ts'
import { judgeKey, type Fence } from '../../gates/rules.ts'
import { fieldFromPlatforms } from './field.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { massFlows } from './mass.ts'
import { boundaryStream, massClosureKey, massRateKey, caseMassView, rc01Keys, type CaseMassView, type ReferenceStream, type Source } from './rc01.ts'

// Hand case: H2 (0.002 kg/mol) and CH4 (0.016 kg/mol); feed 10 + 5 mol/s = 0.02 + 0.08 = 0.1 kg/s; tank splits H2 to
// stream `a` (boundary `top`) and CH4 to stream `b` (boundary `bottom`).
const M = Float64Array.from([0.002, 0.016])
const toy = (b: number[], reference: ReferenceStream[], carriedAs: Record<string, Source[]> = {}, imposed: CaseMassView['imposed'] = []): CaseMassView => ({
  mass: massFlows({
    entry: Float64Array.from([10, 5]),
    streams: new Map([['a', Float64Array.from([10, 0])], ['b', Float64Array.from(b)], ['r', Float64Array.from([0, 2])]]),
    boundaries: new Map([['top', Float64Array.from([10, 0])], ['bottom', Float64Array.from(b)]]),
  }, M),
  entryStreamId: 'feed',
  fieldLifePoint: 'plateau',
  reference,
  systems: [{ system: 'tank', holdsStreams: true, in: [boundaryStream], out: ['a', 'b'] }],
  carriedAs,
  imposed,
})
const ref = (a: number, b: number, extra: ReferenceStream[] = []): ReferenceStream[] =>
  [{ streamId: 'feed', massFlow_kg_per_s: 0.1 }, { streamId: 'a', massFlow_kg_per_s: a }, { streamId: 'b', massFlow_kg_per_s: b }, ...extra]

describeCase('RC-01 mass keys on a hand case', () => {
  const rows: Array<{ name: string; view: CaseMassView; closure: number; rate: number; worst: string }> = [
    { name: 'exact', view: toy([0, 5], ref(0.02, 0.08)), closure: 0, rate: 0, worst: 'feed' },
    { name: 'reference a off by 25 %', view: toy([0, 5], ref(0.025, 0.08)), closure: 0, rate: 0.2, worst: 'a' },
    { name: 'kernel loses 1 mol/s CH4', view: toy([0, 4], ref(0.02, 0.08)), closure: 0.16, rate: 0.2, worst: 'b' },
    { name: 'zero reference flow: over the holding system mass in (0.1)', view: toy([0, 5], ref(0, 0.08)), closure: 0, rate: 0.2, worst: 'a' },
    { name: 'a stream carried as a boundary', view: toy([0, 5], ref(0.02, 0.08, [{ streamId: 'top-line', massFlow_kg_per_s: 0.016 }]), { 'top-line': [{ boundary: 'top' }] }), closure: 0, rate: 0.25, worst: 'top-line' },
    // Recycle r (2 mol/s CH4, 0.032 kg/s) imposed, drawn from b: the line past the tap carries b less r = 0.048 kg/s.
    { name: 'a line past an imposed recycle tap', view: toy([0, 5], ref(0.02, 0.08, [{ streamId: 'r', massFlow_kg_per_s: 0.032 }, { streamId: 'line', massFlow_kg_per_s: 0.04 }]), { line: [{ forward: 'b' }] }, [{ streamId: 'r', drawnFrom: 'b' }]), closure: 0, rate: 0.2, worst: 'line' },
  ]
  for (const row of rows) test(row.name, () => {
    const closure = massClosureKey('closure', row.view)
    const rate = massRateKey('rate', row.view)
    if (closure.status !== 'measured' || rate.status !== 'measured') throw new Error('expected measured keys')
    expect(closure.value).toBeCloseTo(row.closure, 12)
    expect(closure.elements).toEqual([{ element: 'tank', fieldLifePoint: 'plateau', error: closure.value }])
    expect(rate.value).toBeCloseTo(row.rate, 12)
    expect(rate.elements.length).toBe(row.view.reference.length)
    expect(rate.elements.find(e => e.error === rate.value)!.element).toBe(row.worst)
    expect(rate.elements.filter(e => e.imposed === true).map(e => e.element)).toEqual(row.view.imposed.map(r => r.streamId))
  })
  test('a reference stream the kernel does not carry makes the key absent, naming it', () => {
    expect(() => massRateKey('rate', toy([0, 5], ref(0.02, 0.08, [{ streamId: 'ghost', massFlow_kg_per_s: 1 }])))).toThrow('wiring: the kernel does not carry ghost')
  })
  test('a zero-flow stream no stream-holding system releases is refused', () => {
    const view = { ...toy([0, 5], ref(0.02, 0)), systems: [{ system: 'whole', holdsStreams: false, in: [boundaryStream], out: ['a', 'b'] }] }
    expect(() => massRateKey('rate', view)).toThrow('unsupported: zero-flow stream b')
  })
})

describeCase('RC-01 at plateau against the reference outputs', () => {
  const platforms = [{ plantId: 'p', process: 's1-train' as const, ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { streamId: 'wells-inlet', fieldLifePoint: 'plateau', rate: 'hot-reference' as const } }] }]
  const field = fieldFromPlatforms(platforms, { alarmIds: [], propertyTable: loadPropertyTable() })
  field.advance(0.1)
  const keys = rc01Keys(caseMassView(field.truth('p').flows!, { streamId: 'wells-inlet', fieldLifePoint: 'plateau' }))
  const fence: Fence = { contract: key => key in op01S1Gates.meta.keys, has: key => op01S1Gates.has(key as never), value: key => op01S1Gates.require(key as never, 'test') }
  const refs = referenceLookup(op01RcReferenceOutputs, 'RC-01', 'op01-s1-gates')
  const parsed = caseReceiptSchema.shape.keys.parse(keys)
  test('the keys parse with the receipt schema unchanged', () => {
    expect(parsed as unknown).toEqual(keys)
  })
  for (const [key, count] of [['rc01MassClosureError_fraction', 3], ['rc01MassRateError_fraction', 29]] as const) test(`${key}: one element per gated item, green against the reference`, () => {
    const entry = parsed.find(k => k.key === key)!
    expect(entry.status === 'measured' && entry.elements.length).toBe(count)
    expect(judgeKey(fence, refs, key, entry).status).toBe('green-ref')
  })
  test('energy, pressure and temperature stay absent', () => {
    expect(keys.filter(k => k.status === 'absent').map(k => k.key)).toEqual(['rc01EnergyClosureError_fraction', 'rc01PressureError_Pa', 'rc01TemperatureError_K'])
  })
})
