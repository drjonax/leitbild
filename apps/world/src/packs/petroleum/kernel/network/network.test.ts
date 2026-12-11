// Boundary tests of kernel/network: the F0 network fixed point, the scan-grid integrator, one integrator per field.
import { describe, expect, test } from 'bun:test'
import { familyOfVolume } from '../properties/table-reader.ts'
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
  test('every split node reads its volume\'s family face at its hot-reference outlets\' (p, T); each outlet takes its stream\'s phases', () => {
    const train = assembleTrain(inputs)
    for (const node of train.nodes) {
      const { kset } = node.kset
      const outlet = inputs.streams.find(s => s.streamId === node.outlets[0]!.streamId)!
      const { pressure_Pa: P, temperature_K: T } = inputs.propertyTable.layout.grid
      expect(kset.familyId).toBe(familyOfVolume(inputs.propertyTable, node.id).familyId)
      expect(P[kset.cell[0]]! <= outlet.pressure_Pa && outlet.pressure_Pa <= P[kset.cell[0] + 1]! && T[kset.cell[1]]! <= outlet.temperature_K && outlet.temperature_K <= T[kset.cell[1] + 1]!).toBe(true)
    }
    const phases = (id: string) => train.nodes.find(node => node.id === id)!.kset.outletPhases
    expect([phases('20VA001'), phases('20VA003'), phases('20VA004'), phases('27VG001')]).toEqual([[['gas'], ['oil'], ['aqueous']], [['gas'], ['oil', 'aqueous']], [['oil'], ['aqueous']], [['gas'], ['oil', 'aqueous']]])
  })
  test('a node whose outlets disagree on (p, T) is refused', () => {
    const streams = inputs.streams.map(s => (s.streamId === '20VA002-water' ? { ...s, pressure_Pa: s.pressure_Pa + 1 } : s))
    expect(() => assembleTrain({ ...inputs, streams })).toThrow('outlets 20VA002-gas and 20VA002-water disagree on (p, T)')
  })
  // The table K-values reproduce the hot reference only to the table's accuracy (D-17): that accuracy is measured by
  // the RC-01 and RC-02 mass-rate keys against op01-rc-reference-outputs, not bounded here.
  test('the network closes in moles and scales with the entry', () => {
    const M = molarMassesAtPin()
    const scale = 1234.5
    const flows = solveNetwork(assembleTrain(inputs), scale)
    const out = sum([...flows.boundaries.values()].map(sum))
    expect(Math.abs(sum(flows.entry) - out) / sum(flows.entry)).toBeLessThan(1e-6)
    expect(sum(Array.from(flows.entry, (n, i) => n * M[i]!)) / scale).toBeCloseTo(sum(inputs.streams.find(s => s.streamId === 'wells-inlet')!.moleFraction_mol_per_mol.map((x, i) => x * M[i]!)), 12)
  })
})

describe('F0 recycle edges at early and late life (imposed total, composition from the tap; owner Q7)', () => {
  const M = molarMassesAtPin()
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
    }
  })
  test.each(['early', 'late'] as const)('at %s the kernel reports the five edges imposed; the export and the stabilised oil take the outlet past its recycle', point => {
    const { flows } = runs[point]
    expect(flows.imposed.map(item => item.streamId).sort()).toEqual(['20FV4001', '23FV1001', '23FV2001', '23FV3001', '27FV1001'].map(valve => `${valve}-recycle`))
    for (const [boundary, outlet, recycle] of [['export-discharge', '27VG001-gas', '27FV1001-recycle'], ['stabilised-oil', '20VA004-oil', undefined]] as const) {
      const passed = flows.streams.get(outlet)!.map((value, i) => value - (recycle === undefined ? 0 : flows.streams.get(recycle)![i]!))
      flows.boundaries.get(boundary)!.forEach((value, i) => expect(Math.abs(value - passed[i]!)).toBeLessThanOrEqual(1e-12 * sum(passed)))
    }
  })
  // Each stage's discharge is its scrubber gas past the machine's recycle: the next scrubber's outlets are that forward
  // flow plus whatever else joins it (HP or MP gas) plus its own recycle, to the solve's fixed-point tolerance.
  test.each(['early', 'late'] as const)('at %s the stage-1 to stage-3 discharges pass forward and the machines carry forward + recycle', point => {
    const { train, flows } = runs[point]
    const get = (id: string) => flows.streams.get(id)!
    const scale = sum(flows.entry)
    for (const [scrubber, joins] of [
      ['23VG002', [['23VG001-gas', '23FV1001-recycle'], ['23FV2001-recycle']]],
      ['23VG003', [['23VG002-gas', '23FV2001-recycle'], ['20VA002-gas'], ['23FV3001-recycle']]],
      ['27VG001', [['23VG003-gas', '23FV3001-recycle'], ['20VA001-gas'], ['27FV1001-recycle']]],
    ] as const) {
      const out = train.nodes.find(node => node.id === scrubber)!.outlets.map(outlet => get(outlet.streamId))
      const into = joins.map(([plus, minus]) => get(plus).map((value, i) => value - (minus === undefined ? 0 : get(minus)[i]!)))
      for (let i = 0; i < out[0]!.length; i++) expect(Math.abs(sum(out.map(o => o[i]!)) - sum(into.map(o => o[i]!)))).toBeLessThan(Math.sqrt(Number.EPSILON) * scale)
    }
  })
  // fed (solve.ts): a recycle is drawn from its tap only once its return node has taken it, and on a warm start every
  // edge whose tap carried flow counts as taken. Without the first, the cold late-life solve feeds negative component
  // flows to 20VA003 and the split raises SplitNotConvergedError; without the second, a node evaluated before the return
  // node passes its tap whole on the first warm sweep (recycle counted twice), and a converged warm start re-iterates.
  test('the cold late-life solve under the table K converges', () => {
    expect(runs.late.flows.sweeps).toBeGreaterThan(0)
  })
  test.each(['early', 'late'] as const)('at %s a warm start from the fixed point stays there, whatever the node order', point => {
    const { train } = runs[point]
    const reversed = { ...train, nodes: [...train.nodes].reverse() }
    const scale = sum(runs[point].flows.entry)
    const warm = solveNetwork(reversed, scale, solveNetwork(reversed, scale))
    expect(warm.sweeps).toBe(0)
  })
  test('at plateau the table gives 23VG001 a liquid the hot reference has at zero flow', () => {
    // The plateau LP gas leaves 20VA003 at its dew point (vapour fraction 1 - 9.4e-8); on the lp-gas face at 23VG001's
    // (p, T) the split finds liquid present, so 23VG001-liquid carries a small flow where the reference carries none.
    // The case's mass view lists it among the zero-reference-flow streams (rc01Diagnostics.zeroReferenceFlow).
    const flows = solveNetwork(assembleTrain(inputs), 1)
    expect(inputs.streams.find(s => s.streamId === '23VG001-liquid')!.massFlow_kg_per_s).toBe(0)
    expect(sum(flows.streams.get('23VG001-liquid')!)).toBeGreaterThan(0)
    expect(sum(flows.streams.get('23VG001-liquid')!)).toBeLessThan(sum(flows.streams.get('23VG001-gas')!))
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
