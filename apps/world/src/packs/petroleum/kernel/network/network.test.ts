// Boundary tests of kernel/network: the F0 network fixed point, the scan-grid integrator, one integrator per field.
import { describe, expect, test } from 'bun:test'
import { familyOfVolume, loadPropertyTable } from '../properties/table-reader.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import { createField, type FieldEvent, type FieldProperties } from './field.ts'
import { trainInputsAt } from './inputs.ts'
import { createScanGridIntegrator } from './integrator.ts'
import { solveNetwork } from './train/solve.ts'
import { logicInputsAt } from '../logic/inputs.ts'
import { pressureHolds } from '../logic/pressure-holds.ts'
import { createIdleSubsystem, createTrainSubsystem, type PlatformSubsystem } from './subsystem.ts'
import { assembleTrain, type Train } from './train/topology.ts'

const table = loadPropertyTable()
const inputs = trainInputsAt('wells-inlet', 'plateau', table)
const properties: FieldProperties = { tableId: table.id, tableSha256: table.sha256, kset: 'table-per-state' }
const sum = (values: ArrayLike<number>) => Array.from(values).reduce((total, value) => total + value, 0)

describe('F0 network', () => {
  test('every split node reads its volume\'s family face at its hot-reference outlets\' (p, T); each outlet takes its route\'s phases', () => {
    const train = assembleTrain(inputs)
    for (const node of train.nodes) {
      const { kset } = node
      expect(node.volumeId).toBe(node.id)
      expect(node.family).toBe(familyOfVolume(table, node.id))
      const outlet = inputs.streams.find(s => s.streamId === node.outlets[0]!.streamId)!
      expect(node.ksetAt(outlet.pressure_Pa, outlet.temperature_K)).toEqual(kset)
      const { pressure_Pa: P, temperature_K: T } = inputs.propertyTable.layout.grid
      expect(kset.familyId).toBe(node.family.familyId)
      expect(P[kset.cell[0]]! <= outlet.pressure_Pa && outlet.pressure_Pa <= P[kset.cell[0] + 1]! && T[kset.cell[1]]! <= outlet.temperature_K && outlet.temperature_K <= T[kset.cell[1] + 1]!).toBe(true)
    }
    const phases = (id: string) => train.nodes.find(node => node.id === id)!.outletPhases
    expect([phases('20VA001'), phases('20VA003'), phases('20VA004'), phases('27VG001')]).toEqual([[['gas'], ['oil'], ['aqueous']], [['gas'], ['oil', 'aqueous']], [['oil'], ['aqueous']], [['gas'], ['oil', 'aqueous']]])
  })
  test('a node whose outlets disagree on (p, T) is refused', () => {
    const streams = inputs.streams.map(s => (s.streamId === '20VA002-water' ? { ...s, pressure_Pa: s.pressure_Pa + 1 } : s))
    expect(() => assembleTrain({ ...inputs, streams })).toThrow('outlets 20VA002-gas and 20VA002-water disagree on (p, T)')
  })
  test('a hot-reference stream carrying a phase its route does not take is refused (PRC-25)', () => {
    const streams = inputs.streams.map(s => (s.streamId === '20VA004-oil' ? { ...s, aqueousMassFlow_kg_per_s: 1 } : s))
    expect(() => assembleTrain({ ...inputs, streams })).toThrow('20VA004-oil carries oil and aqueous, which no route of its node takes')
  })
  test('a state outside the table raises outside-table at the node\'s volume', () => {
    const node = assembleTrain(inputs).nodes[0]!
    const raised = (() => { try { node.ksetAt(1, node.kset.cell[1]) } catch (error) { return error } })()
    expect(raised).toBeInstanceOf(ValidityEvent)
    expect([(raised as ValidityEvent).reasonId, (raised as ValidityEvent).volumeId]).toEqual(['outside-table', node.id])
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
  // fix-split-f1: warm-started from the plateau fixed point, the recycles' residue used to decay through the splits
  // until one of an odd, small feed did not converge (split-not-converged at 20VA002).
  test.each([
    ['no entry flow', (train: Train) => [0, undefined] as const],
    ['an F1 cut at the entry vessel whose outlets carry nothing', (train: Train) => [1, new Map([[train.entry.to, train.nodes[0]!.outlets.map(() => new Float64Array(train.components.length))]])] as const],
  ] as const)('a zero-fed network (%s) is a valid state: every stream zero, from a warm start too', (_, at) => {
    const train = assembleTrain(inputs)
    const hot = solveNetwork(train, 1)
    const [scale, cuts] = at(train)
    for (const previous of [undefined, hot]) {
      const flows = solveNetwork(train, scale, previous, cuts)
      expect([...flows.streams.values()].every(stream => stream.every(n => n === 0))).toBe(true)
    }
  })
})

describe('F0 recycle edges at early and late life (imposed total, composition from the tap; owner Q7)', () => {
  const M = molarMassesAtPin()
  const run = (point: string) => {
    const at = trainInputsAt('wells-inlet', point, table)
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
  test('the outlet map is the routes\', the same at every point', () => {
    const map = (train: typeof runs.early.train) => train.nodes.map(node => [node.id, node.outlets.map(outlet => outlet.streamId), node.outletPhases])
    expect(map(runs.early.train)).toEqual(map(assembleTrain(inputs)))
    expect(map(runs.late.train)).toEqual(map(assembleTrain(inputs)))
  })
  const early = trainInputsAt('wells-inlet', 'early', table)
  const opening = (tag: string, value: number | undefined) => early.equipment.map(item => (item.tag === tag ? { tag, fieldLifePoint: 'early', valveOpening_fraction: value } : item))
  const stray = { ...early.streams.find(s => s.streamId === '23FV1001-recycle')!, streamId: '99FV9999-recycle', tag: '99FV9999' }
  test.each([
    ['an absent opening, not taken as shut', { ...early, equipment: opening('20FV4001', undefined) }, '20FV4001 opening absent at early'],
    ['a recycle stream at a shut valve', { ...early, equipment: opening('23FV1001', 0) }, 'valve 23FV1001 at opening 0 with a recycle stream'],
    ['an open valve without a recycle stream', { ...early, streams: early.streams.filter(s => s.streamId !== '27FV1001-recycle') }, `valve 27FV1001 at opening ${early.equipment.find(item => item.tag === '27FV1001')!.valveOpening_fraction} without a recycle stream`],
    ['a recycle valve no machine and no minimum-flow loop routes', { ...early, recycleValveTags: [...early.recycleValveTags, '99FV9999'], streams: [...early.streams, stray] }, 'unsupported: recycle valve 99FV9999 is routed by no machine'],
  ])('refused: %s', (_, at, message) => {
    expect(() => assembleTrain(at)).toThrow(message)
  })
})

describe('validity events of the network solve (SE-26)', () => {
  // Test double: two single-phase nodes, N1 → a → N2 → b → boundary, and an edge drawing `rate` from a into N2.
  const kset = { outletIds: ['gas'], phases: ['gas'] as const, reference: 0, K: [Float64Array.of(1)], carried: new Map(), familyId: 'f', cell: [0, 0] as const, ions: [], temperature_K: 300, belowFreezingAqueousCorner: false, water: undefined }
  const split = (id: string, streamId: string, to: Train['nodes'][number]['outlets'][number]['to']) => ({
    id, system: 'separation' as const, volumeId: id, family: table.families[0]!, outlets: [{ streamId, gas: true, to }], outletPhases: [['gas'] as const], ksetAt: () => kset, kset,
  })
  const train = (rate: number): Train => ({
    components: ['x'], fieldLifePoint: 'p', entry: { streamId: 'in', moleFraction: [1], to: 'N1' },
    nodes: [split('N1', 'a', { kind: 'node', id: 'N2' }), split('N2', 'b', { kind: 'boundary', id: 'B' })],
    edges: [{ id: 'e', valveTag: 'V', from: 'a', to: 'N2', flow: { kind: 'imposed', rate_mol_per_s: rate } }],
  })
  const raised = (run: () => unknown) => { try { run() } catch (error) { return error instanceof ValidityEvent ? [error.reasonId, error.volumeId] : error } }
  test.each([
    ['an edge drawing more than its tap carries', () => solveNetwork(train(2), 1), ['tap-overdrawn', 'N1']],
    ['a solve that reaches no fixed point', () => solveNetwork(train(0.5), Number.NaN), ['network-not-converged', undefined]],
  ] as const)('%s raises a validity event', (_, run, expected) => {
    expect(raised(run)).toEqual([...expected])
    expect(solveNetwork(train(0.5), 1).boundaries.get('B')![0]).toBeCloseTo(1, 12)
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
      emit({ alarmId: `${plantId}-a`, variableId: `pressure.${plantId}`, unit: 'Pa', change: 'annunciated', at_s: t, active: true, value: 1, limit: 0 } satisfies AlarmTransition)
    },
  })
  test('two subnetworks see the same scan instants, one report and one field time; every subscriber gets every event', () => {
    const scans: Array<[string, number]> = []
    const field = createField([emitting('a', scans), emitting('b', scans)], [], { integrator: createScanGridIntegrator(0.5), properties })
    const first: FieldEvent[] = []
    const second: FieldEvent[] = []
    field.subscribe(event => first.push(event))
    field.subscribe(event => second.push(event))
    expect(field.advance(1)).toEqual({ steps: 2, restarts: 0, scans: 2 })
    expect(scans).toEqual([['a', 0.5], ['b', 0.5], ['a', 1], ['b', 1]])
    expect(field.time_s()).toBe(1)
    expect(first.map(event => event.kind === 'alarm' && [event.plantId, event.transition.at_s])).toEqual([['a', 0.5], ['b', 0.5], ['a', 1], ['b', 1]])
    expect(second).toEqual(first)
  })
  test('a validity event stops the field at its last completed scan: time and state agree, the event is published and thrown (IC-13)', () => {
    const scans: Array<[string, number]> = []
    // Test double: b's evaluation raises at the third scan instant (1.5 s).
    const raising = { ...emitting('b', scans), evaluate: (t: number) => { if (t > 1.25) throw new ValidityEvent('split-not-converged', 'test double', 'V1') } }
    const field = createField([emitting('a', scans), raising], [], { integrator: createScanGridIntegrator(0.5), properties })
    const first: FieldEvent[] = []
    const second: FieldEvent[] = []
    field.subscribe(event => first.push(event))
    field.subscribe(event => second.push(event))
    const thrown = (() => { try { field.advance(2) } catch (error) { return error } })()
    expect(thrown).toBeInstanceOf(ValidityEvent)
    expect(field.time_s()).toBe(1)
    expect(field.checkpoint().time_s).toBe(1)
    expect(field.truth('a').time_s).toBe(1)
    expect(scans).toEqual([['a', 0.5], ['b', 0.5], ['a', 1], ['b', 1]])
    expect(first.filter(event => event.kind === 'alarm').length).toBe(4)
    expect(first.filter(event => event.kind === 'validity')).toEqual([{ kind: 'validity', t_s: 1.5, reasonId: 'split-not-converged', message: 'validity: split-not-converged at V1: test double', volumeId: 'V1', plantId: 'b' }])
    expect(second).toEqual(first)
    expect(() => field.advance(3)).toThrow(thrown as Error)
    expect([field.time_s(), first.length]).toEqual([1, 5])
  })
  test('a checkpoint restores only under the same property table and K model (SE-27)', () => {
    const integrator = createScanGridIntegrator(0.5)
    const saved = createField([createIdleSubsystem('a', [])], [], { integrator, properties }).checkpoint()
    expect(saved).toMatchObject({ version: 2, properties })
    expect(createField([createIdleSubsystem('a', [])], [], { integrator, properties, start: saved }).time_s()).toBe(0)
    for (const other of [{ ...properties, tableSha256: 'other' }, { ...properties, tableId: 'other' }]) {
      expect(() => createField([createIdleSubsystem('a', [])], [], { integrator, properties: other, start: saved })).toThrow('unsupported: the checkpoint was written under property table')
    }
    const { properties: _, ...v1 } = { ...saved, version: 1 }
    expect(() => createField([createIdleSubsystem('a', [])], [], { integrator, properties, start: v1 as never })).toThrow('unsupported: the checkpoint was written under property table undefined')
  })
  test('an edge naming no port is refused; any edge is unsupported in S1', () => {
    const parts = [createIdleSubsystem('a', [{ portId: 'p', kind: 'k', usedInS1: false }]), createIdleSubsystem('b', [{ portId: 'q', kind: 'k', usedInS1: false }])]
    const integrator = createScanGridIntegrator(0.5)
    expect(() => createField(parts, [{ from: { plantId: 'a', portId: 'x' }, to: { plantId: 'b', portId: 'q' } }], { integrator, properties })).toThrow('names a port no subnetwork has')
    expect(() => createField(parts, [{ from: { plantId: 'a', portId: 'p' }, to: { plantId: 'b', portId: 'q' } }], { integrator, properties })).toThrow('unsupported in S1')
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
    expect(transitions).toEqual([{ alarmId: 'OP01.S.ALM.20VA001-PAH', variableId: 'pressure.20VA001', unit: 'Pa', change: 'annunciated', at_s: 0.5, active: true, value: loop.rangeHigh, limit: loop.rangeHigh, causationId: 'command:1' }])
  })
})
