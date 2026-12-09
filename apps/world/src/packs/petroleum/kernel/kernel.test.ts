// Boundary tests of the L0 kernel: K-set, online split, integrator grid, network fixed point, subsystem writes.
import { describe, expect, test } from 'bun:test'
import { fieldFromPlatforms } from './case/field.ts'
import { rc01Diagnostics } from './case/rc01.ts'
import { frozenKSet } from './properties/k-set.ts'
import { splitOnline } from './properties/split.ts'
import { createScanGridIntegrator } from './network/integrator.ts'
import { trainInputsAtPin } from './network/inputs.ts'
import { solveNetwork } from './network/solve.ts'
import { assembleTrain } from './network/topology.ts'

// Hand case: two phases over three components plus one carried ion (index 3), compositions chosen by the test.
const gas = { outletId: 'g', gas: true, moleFraction: [0.8, 0.15, 0.05, 0] }
const liquid = { outletId: 'l', gas: false, moleFraction: [0.1, 0.3, 0.5, 0.1] }

describe('frozen K-set and online split', () => {
  test('a feed mixed from the reference phases splits back into them', () => {
    const kset = frozenKSet([gas, liquid])
    expect([...kset.carried]).toEqual([[3, 1]])
    for (const [a, b] of [[0.7, 0.3], [0.2, 0.8], [0.5, 0.5]] as const) {
      const feed = Float64Array.from(gas.moleFraction, (x, i) => a * x + b * liquid.moleFraction[i]!)
      const split = splitOnline(feed, kset)
      expect(split.amounts[0]!).toBeCloseTo(a, 9)
      expect(split.amounts[1]!).toBeCloseTo(b, 9)
    }
  })
  test('a feed outside the two-phase region leaves by one phase only', () => {
    const kset = frozenKSet([gas, liquid])
    const split = splitOnline(Float64Array.from([1, 0, 0, 0]), kset)
    expect(split.amounts[1]!).toBeLessThanOrEqual(0)
    expect([...split.moles[0]!]).toEqual([1, 0, 0, 0])
  })
  test('every split node of the S1 train reproduces its hot-reference phases from a mixed feed', () => {
    const inputs = trainInputsAtPin('wells-inlet')
    const train = assembleTrain(inputs)
    const x = (id: string) => inputs.streams.find(s => s.streamId === id)!.moleFraction_mol_per_mol
    for (const node of train.nodes) {
      const weights = node.outlets.map((_, j) => 1 / (j + 2))
      const feed = new Float64Array(inputs.components.length)
      node.outlets.forEach((outlet, j) => x(outlet.streamId).forEach((value, i) => { feed[i]! += weights[j]! * value }))
      const split = splitOnline(feed, node.kset)
      weights.forEach((w, j) => expect(split.amounts[j]!).toBeCloseTo(w, 6))
    }
  })
})

describe('network and integrator', () => {
  test('the L0 network closes in moles and holds the hot-reference compositions', () => {
    const inputs = trainInputsAtPin('wells-inlet')
    const flows = solveNetwork(assembleTrain(inputs), 1)
    const d = rc01Diagnostics(flows, inputs.streams)
    expect(d.molarClosure_fraction).toBeLessThan(1e-6)
    expect(d.compositionDeviation_mol_per_mol).toBeLessThan(1e-5)
    expect(d.zeroFlowStreams).toContain('23VG001-liquid')
  })
  test('the scan grid steps on whole multiples of the period across a pause', () => {
    const at: number[] = []
    const system = { differentialSize: 0, evaluate: () => {}, scan: (t: number) => { at.push(t) } }
    const integrator = createScanGridIntegrator(0.5)
    integrator.advance(system, 0, 1.2)
    integrator.advance(system, 1.2, 2)
    expect(at).toEqual([0.5, 1, 1.5, 2])
  })
})

describe('field of subsystems', () => {
  const platforms = [
    { plantId: 'plant:rf1-silvia', process: 's1-train' as const, ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { streamId: 'wells-inlet' } }] },
    { plantId: 'plant:rf1-carl-gustaf', process: 'none' as const, ports: [] },
  ]
  test('a set-point write in range is applied at the next scan; one outside is refused', () => {
    const field = fieldFromPlatforms(platforms, { alarmIds: ['OP01.S.ALM.20VA001-PAH'] })
    const silvia = field.get('plant:rf1-silvia')
    field.advance(1)
    const before = silvia.truth().setPoints_Pa['20PIC1001']!
    expect(silvia.writeSetPoint('20PIC1001', before * 1e9).ok).toBe(false)
    const target = before + (silvia.truth().alarms[0]!.limit - before) / 1e3
    expect(silvia.writeSetPoint('20PIC1001', target)).toEqual({ ok: true })
    expect(silvia.truth().setPoints_Pa['20PIC1001']).toBe(before)
    field.advance(1.1)
    expect(silvia.truth().setPoints_Pa['20PIC1001']).toBe(target)
    expect(field.get('plant:rf1-carl-gustaf').writeSetPoint('20PIC1001', target).ok).toBe(false)
  })
  test('a checkpoint restores time, set points and alarm state', () => {
    const field = fieldFromPlatforms(platforms, { alarmIds: ['OP01.S.ALM.20VA001-PAH'] })
    field.advance(2)
    const saved = field.get('plant:rf1-silvia').checkpoint()
    const restored = fieldFromPlatforms(platforms, { alarmIds: ['OP01.S.ALM.20VA001-PAH'], checkpoints: { 'plant:rf1-silvia': saved } })
    expect(restored.get('plant:rf1-silvia').checkpoint()).toEqual(saved)
  })
})

test('a scan due exactly at the end of an advance is run despite floating-point rounding', () => {
  const at: number[] = []
  const integrator = createScanGridIntegrator(0.1)
  integrator.advance({ differentialSize: 0, evaluate: () => {}, scan: (t: number) => { at.push(t) } }, 10, 10.1)
  expect(at.length).toBe(1)
})
