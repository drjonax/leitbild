// Boundary tests of kernel/network: the F0 network fixed point, the scan-grid integrator, one integrator per field.
import { describe, expect, test } from 'bun:test'
import { splitOnline } from '../properties/split.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import { createField, type FieldEvent } from './field.ts'
import { trainInputsAt } from './inputs.ts'
import { createScanGridIntegrator } from './integrator.ts'
import { solveNetwork } from './solve.ts'
import { logicInputsAt } from '../logic/inputs.ts'
import { pressureHolds } from '../logic/pressure-holds.ts'
import { createIdleSubsystem, createTrainSubsystem, type PlatformSubsystem } from './subsystem.ts'
import { assembleTrain } from './topology.ts'

const inputs = trainInputsAt('wells-inlet', 'plateau')
const sum = (values: ArrayLike<number>) => Array.from(values).reduce((total, value) => total + value, 0)

describe('F0 network', () => {
  test('every split node reproduces its hot-reference phases from a mixed feed', () => {
    const x = (id: string) => inputs.streams.find(s => s.streamId === id)!.moleFraction_mol_per_mol
    for (const node of assembleTrain(inputs).nodes) {
      const weights = node.outlets.map((_, j) => 1 / (j + 2))
      const feed = new Float64Array(inputs.components.length)
      node.outlets.forEach((outlet, j) => x(outlet.streamId).forEach((value, i) => { feed[i]! += weights[j]! * value }))
      const split = splitOnline(feed, node.kset)
      weights.forEach((w, j) => expect(split.amounts[j]!).toBeCloseTo(w, 6))
    }
  })
  test('the network closes in moles, scales with the entry and holds the hot-reference compositions', () => {
    const M = molarMassesAtPin()
    const scale = 1234.5
    const flows = solveNetwork(assembleTrain(inputs), scale)
    const out = sum([...flows.boundaries.values()].map(sum))
    expect(Math.abs(sum(flows.entry) - out) / sum(flows.entry)).toBeLessThan(1e-6)
    expect(sum(Array.from(flows.entry, (n, i) => n * M[i]!)) / scale).toBeCloseTo(sum(inputs.streams.find(s => s.streamId === 'wells-inlet')!.moleFraction_mol_per_mol.map((x, i) => x * M[i]!)), 12)
    // Regression check: each carried stream's composition against op01-hot-reference#streams.
    for (const element of inputs.streams) {
      const flow = flows.streams.get(element.streamId)
      if (flow === undefined || element.massFlow_kg_per_s === 0) continue
      flow.forEach((value, i) => expect(Math.abs(value / sum(flow) - element.moleFraction_mol_per_mol[i]!)).toBeLessThan(1e-5))
    }
    expect(sum(flows.streams.get('23VG001-liquid')!)).toBe(0)
  })
})

describe('F0 recycle edges at early and late life (imposed total, composition from the tap; owner Q7)', () => {
  const M = molarMassesAtPin()
  const mass = (flow: Float64Array) => sum(Array.from(flow, (n, i) => n * M[i]!))
  const run = (point: string) => {
    const at = trainInputsAt('wells-inlet', point)
    const entry = at.streams.find(s => s.streamId === 'wells-inlet')!
    const scale = entry.massFlow_kg_per_s / sum(entry.moleFraction_mol_per_mol.map((x, i) => x * M[i]!))
    const train = assembleTrain(at)
    return { at, train, flows: solveNetwork(train, scale) }
  }
  const runs = { early: run('early'), late: run('late') }
  test.each([
    ['20FV4001', '20VA003-liquid', '20VA003'], ['23FV1001', '23VG001-gas', '23VG001'], ['23FV2001', '23VG002-gas', '23VG002'],
    ['23FV3001', '23VG003-gas', '23VG003'], ['27FV1001', '27VG001-gas', '27VG001'],
  ])('%s is drawn from %s and returned to %s at its imposed total, at the tap\'s composition', (valve, from, to) => {
    for (const { at, train, flows } of Object.values(runs)) {
      const edge = train.edges.find(item => item.valveTag === valve)!
      const stream = at.streams.find(s => s.streamId === `${valve}-recycle`)!
      expect([edge.id, edge.from, edge.to, edge.flow.kind]).toEqual([`${valve}-recycle`, from, to, 'imposed'])
      expect(edge.flow.rate_mol_per_s * sum(stream.moleFraction_mol_per_mol.map((x, i) => x * M[i]!)) / sum(stream.moleFraction_mol_per_mol) / stream.massFlow_kg_per_s).toBeCloseTo(1, 12)
      const recycle = flows.streams.get(edge.id)!
      const tap = flows.streams.get(from)!
      expect(sum(recycle) / edge.flow.rate_mol_per_s).toBeCloseTo(1, 12)
      recycle.forEach((value, i) => expect(Math.abs(value / sum(recycle) - tap[i]! / sum(tap))).toBeLessThan(1e-12))
      expect(Math.abs(mass(recycle) / stream.massFlow_kg_per_s - 1)).toBeLessThan(1e-3)
    }
  })
  test.each(['early', 'late'] as const)('at %s the kernel reports the five edges imposed; machines and the pump carry forward + recycle, headers and the export the forward flow', point => {
    const { at, flows } = runs[point]
    expect(flows.imposed.map(item => item.streamId).sort()).toEqual(['20FV4001', '23FV1001', '23FV2001', '23FV3001', '27FV1001'].map(valve => `${valve}-recycle`))
    const ref = (id: string) => at.streams.find(s => s.streamId === id)!.massFlow_kg_per_s
    for (const id of ['20VA003-liquid', '23VG001-gas', '23VG002-gas', '23VG003-gas', '27VG001-gas']) expect(Math.abs(mass(flows.streams.get(id)!) / ref(id) - 1)).toBeLessThan(1e-4)
    expect(Math.abs(mass(flows.streams.get('23VG001-gas')!) - mass(flows.streams.get('23FV1001-recycle')!) - ref('stage-1-to-stage-2')) / ref('stage-1-to-stage-2')).toBeLessThan(1e-4)
    expect(Math.abs(mass(flows.boundaries.get('export-discharge')!) / ref('gas-export') - 1)).toBeLessThan(1e-4)
    expect(Math.abs(mass(flows.boundaries.get('stabilised-oil')!) / ref('20VA004-oil') - 1)).toBeLessThan(1e-4)
  })
  test('at plateau there is no edge and nothing is imposed', () => {
    expect(assembleTrain(inputs).edges).toEqual([])
    expect(solveNetwork(assembleTrain(inputs), 1).imposed).toEqual([])
  })
  const early = trainInputsAt('wells-inlet', 'early')
  const opening = (tag: string, value: number | undefined) => early.equipment.map(item => (item.tag === tag ? { tag, fieldLifePoint: 'early', valveOpening_fraction: value } : item))
  const stray = { ...early.streams.find(s => s.streamId === '23FV1001-recycle')!, streamId: '99FV9999-recycle', tag: '99FV9999' }
  test.each([
    ['an absent opening, not taken as shut', { ...early, equipment: opening('20FV4001', undefined) }, '20FV4001 opening absent at early'],
    ['a recycle stream at a shut valve', { ...early, equipment: opening('23FV1001', 0) }, 'valve 23FV1001 at opening 0 with a recycle stream'],
    ['an open valve without a recycle stream', { ...early, streams: early.streams.filter(s => s.streamId !== '27FV1001-recycle') }, 'valve 27FV1001 at opening 0.317722 without a recycle stream'],
    ['a recycle valve no machine and no minimum-flow loop routes', { ...early, recycleValveTags: [...early.recycleValveTags, '99FV9999'], streams: [...early.streams, stray] }, 'unsupported: recycle valve 99FV9999 is routed by no machine'],
  ])('refused: %s', (_, at, message) => {
    expect(() => assembleTrain(at)).toThrow(message)
  })
})

describe('scan-grid integrator', () => {
  const recorder = (at: number[]) => ({ size: 0, state: () => new Float64Array(0), setState: () => {}, derivative: () => {}, evaluate: () => {}, scan: (t: number) => { at.push(t) } })
  test.each([
    ['whole multiples across a pause', 0.5, [[0, 1.2], [1.2, 2]], [0.5, 1, 1.5, 2]],
    ['a scan due exactly at the end despite rounding', 0.1, [[10, 10.1]], [10.1]],
  ] as const)('%s', (_, period, spans, expected) => {
    const at: number[] = []
    const integrator = createScanGridIntegrator(period)
    for (const [from, to] of spans) integrator.advance(recorder(at), from, to)
    expect(at.length).toBe(expected.length)
    at.forEach((t, k) => expect(t).toBeCloseTo(expected[k]!, 9))
    expect(integrator.fidelity).toBe('F0')
    expect(integrator.id).toBe('f0-scan-grid')
  })
})

describe('one integrator per field', () => {
  const emitting = (plantId: string, scans: Array<[string, number]>): PlatformSubsystem => ({
    ...createIdleSubsystem(plantId, [{ portId: 'p', kind: 'k', usedInS1: false }]),
    scan: (t, emit) => {
      scans.push([plantId, t])
      emit({ alarmId: `${plantId}-a`, at_s: t, active: true, value: 1, limit: 0 } satisfies AlarmTransition)
    },
  })
  test('two subnetworks see the same scan instants, one report and one field time; every subscriber gets every event', () => {
    const scans: Array<[string, number]> = []
    const field = createField([emitting('a', scans), emitting('b', scans)], [], { integrator: createScanGridIntegrator(0.5) })
    const first: FieldEvent[] = []
    const second: FieldEvent[] = []
    field.subscribe(event => first.push(event))
    field.subscribe(event => second.push(event))
    expect(field.advance(1)).toEqual({ steps: 2, restarts: 0, scans: 2 })
    expect(scans).toEqual([['a', 0.5], ['b', 0.5], ['a', 1], ['b', 1]])
    expect(field.time_s()).toBe(1)
    expect(first.map(event => [event.plantId, event.transition.at_s])).toEqual([['a', 0.5], ['b', 0.5], ['a', 1], ['b', 1]])
    expect(second).toEqual(first)
  })
  test('an edge naming no port is refused; any edge is unsupported in S1', () => {
    const parts = [createIdleSubsystem('a', [{ portId: 'p', kind: 'k', usedInS1: false }]), createIdleSubsystem('b', [{ portId: 'q', kind: 'k', usedInS1: false }])]
    const integrator = createScanGridIntegrator(0.5)
    expect(() => createField(parts, [{ from: { plantId: 'a', portId: 'x' }, to: { plantId: 'b', portId: 'q' } }], { integrator })).toThrow('names a port no subnetwork has')
    expect(() => createField(parts, [{ from: { plantId: 'a', portId: 'p' }, to: { plantId: 'b', portId: 'q' } }], { integrator })).toThrow('unsupported in S1')
  })
  test('a write carries its command id through the queue and the checkpoint to the transitions it causes (LB-13)', () => {
    const logic = logicInputsAt('plateau')
    const loop = pressureHolds(logic.pressureLoops, logic.startSetPoint).find(item => item.loopTag === '20PIC1001')!
    // Test double: the PAH limit at the top of the loop's range, so that a write can cross it.
    const train = createTrainSubsystem({
      plantId: 'p', ports: [], train: assembleTrain(inputs), logic: { ...logic, stackValue: () => loop.rangeHigh },
      alarmIds: ['OP01.S.ALM.20VA001-PAH'], entryScale: 1,
    })
    expect(train.write(loop.loopTag, { kind: 'set-point', value: loop.rangeHigh, commandId: 'command:1' })).toEqual({ ok: true })
    expect(train.checkpoint().logic.queued).toEqual([{ target: loop.loopTag, command: { kind: 'set-point', value: loop.rangeHigh, commandId: 'command:1' } }])
    const transitions: AlarmTransition[] = []
    train.scan(0.5, transition => transitions.push(transition))
    train.scan(1, transition => transitions.push(transition))
    expect(transitions).toEqual([{ alarmId: 'OP01.S.ALM.20VA001-PAH', at_s: 0.5, active: true, value: loop.rangeHigh, limit: loop.rangeHigh, causationId: 'command:1' }])
  })
})
