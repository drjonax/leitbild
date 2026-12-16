// Boundary tests of kernel/case: the field built from platform instances, writes, the field checkpoint, receipt keys.
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import type { FieldEvent } from '../network/field.ts'
import { fieldFromPlatforms, type PlatformInstance } from './field.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import type { CaseKeyResult } from './keys.ts'

const pah = 'OP01.S.ALM.20VA001-PAH'
const platforms: ReadonlyArray<PlatformInstance> = [
  { plantId: 'plant:rf1-silvia', process: 's1-train', ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { streamId: 'wells-inlet', fieldLifePoint: 'plateau', rate: 'hot-reference' } }] },
  { plantId: 'plant:rf1-carl-gustaf', process: 'none', ports: [] },
]
const silvia = 'plant:rf1-silvia'
const propertyTable = loadPropertyTable()

describeCase('field of platform subnetworks', () => {
  test('the boundary rate is the hot-reference mass flow through the molar masses; flows are in mol/s', () => {
    const field = fieldFromPlatforms(platforms, { alarmIds: [pah], propertyTable })
    field.advance(0.1)
    const flows = field.truth(silvia).flows!
    const M = molarMassesAtPin()
    const wells = op01HotReference.get('streams').find(s => s.streamId === 'wells-inlet' && s.fieldLifePoint === 'plateau')!
    expect(Array.from(flows.entry).reduce((mass, n, i) => mass + n * M[i]!, 0)).toBeCloseTo(wells.massFlow_kg_per_s, 9)
    expect(field.fidelity).toBe('F0')
  })
  test('a write in range is applied at the next scan; refusals carry reason ids', () => {
    const field = fieldFromPlatforms(platforms, { alarmIds: [pah], propertyTable })
    const train = field.get(silvia)
    field.advance(1)
    const loop = field.truth(silvia).loops.find(item => item.loopTag === '20PIC1001')!
    expect(loop.unit).toBe('Pa')
    expect(train.write('20PIC1001', { kind: 'set-point', value: loop.rangeHigh * 2 })).toMatchObject({ ok: false, reasonId: 'out-of-range' })
    expect(train.write('nope', { kind: 'set-point', value: loop.setPoint })).toMatchObject({ ok: false, reasonId: 'unknown-target' })
    expect(field.get('plant:rf1-carl-gustaf').write('20PIC1001', { kind: 'set-point', value: loop.setPoint })).toMatchObject({ ok: false, reasonId: 'no-process' })
    const target = (loop.setPoint + loop.rangeHigh) / 2
    expect(train.write('20PIC1001', { kind: 'set-point', value: target })).toEqual({ ok: true })
    expect(field.truth(silvia).pressures_Pa[loop.volumeId]).toBe(loop.setPoint)
    field.advance(1.1)
    expect(field.truth(silvia).loops.find(item => item.loopTag === '20PIC1001')!.setPoint).toBe(target)
    expect(train.values.read(`pressure.${loop.volumeId}`)).toBe(target)
  })
  test('a restored field continues as the unbroken one (checkpoint holds field time, integrator, inventories, logic)', () => {
    const a = fieldFromPlatforms(platforms, { alarmIds: [pah], propertyTable })
    const eventsA: FieldEvent[] = []
    a.subscribe(event => eventsA.push(event))
    a.advance(1)
    const loop = a.truth(silvia).loops[0]!
    a.get(silvia).write(loop.loopTag, { kind: 'set-point', value: loop.rangeHigh })
    const saved = structuredClone(a.checkpoint())
    expect(saved).toMatchObject({ kind: 'petroleum.field-checkpoint', version: 2, fidelity: 'F0', time_s: 1, properties: { tableId: propertyTable.id, tableSha256: propertyTable.sha256, kset: 'table-per-state' }, integrator: { id: 'f0-scan-grid', state: [] } })
    const b = fieldFromPlatforms(platforms, { alarmIds: [pah], propertyTable, start: saved })
    const eventsB: FieldEvent[] = []
    b.subscribe(event => eventsB.push(event))
    expect(b.checkpoint()).toEqual(saved)
    a.advance(2.5)
    b.advance(2.5)
    for (const plantId of [silvia, 'plant:rf1-carl-gustaf']) {
      const { flows: flowsA, ...restA } = a.truth(plantId)
      const { flows: flowsB, ...restB } = b.truth(plantId)
      expect(restB).toEqual(restA)
      // F0 flows are algebraic; only the solver's warm start differs, so they agree to the fixed-point tolerance.
      for (const [id, flow] of flowsA?.streams ?? []) flow.forEach((value, i) => expect(Math.abs(flowsB!.streams.get(id)![i]! - value)).toBeLessThanOrEqual(1e-6 * Math.abs(value)))
    }
    expect(eventsB).toEqual(eventsA)
    expect(b.checkpoint()).toEqual(a.checkpoint())
  })
})

describeCase('receipt keys', () => {
  test('a measured key with a case-wide imposed element parses with the case receipt schema', () => {
    const measured: CaseKeyResult = { key: 'k', status: 'measured', value: 0.01, elements: [{ element: 'separation', fieldLifePoint: 'plateau', error: 0.01 }, { error: 0, imposed: true }] }
    const parsed: unknown = caseReceiptSchema.shape.keys.parse([measured])
    expect(parsed).toEqual([measured])
  })
})
