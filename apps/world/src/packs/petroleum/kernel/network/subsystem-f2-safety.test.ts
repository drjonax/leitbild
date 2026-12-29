// Boundary tests of the F2 final elements and arming (subsystem-f2-safety.ts), the armed Carl-Gustaf part, and the
// closed arrival link (subsystem-f2-line.ts). Elements: Silvia's 20XV5001 to 5004 and HX-6, Carl-Gustaf's per-well
// master and wing by instance tag; a demand at the scan the platform is at (SV-03), the first kept (SP-05), travel 0 read
// at the scan instant and held, XGL as the derived status, the heater latched; `{nn}` is the node's to expand (SV-04);
// every demanded tag modelled XOR logic-only (SV-05). Arming: one measurement for the loops and the nodes (SV-07); the
// whole field arming split by `armingOn` (SV-01); Carl-Gustaf samples a live 13PT0011 at every scan (SV-06). Line: at
// rf1's start (as line-start.test.ts), the arrival link with 20XV5003 closed passes nothing at any Δp, with it open
// the flows are bit for bit those without a port valve (unarmed runs unchanged), and `read` gives the first cell.
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { op01Ce } from '../../blocks/op01-ce.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { heaterAt } from '../equipment/heater.ts'
import type { LineParameters } from '../equipment/line.ts'
import { ceRowsOf, compileNode, s2BindingOf, type CeRow, type LogicNodeId, type PartFidelity } from '../logic/ce.ts'
import type { ReceivedInputFailure, SafetyArming } from '../logic/safety-node.ts'
import { failHigh } from '../measurement/injection.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT, type FlashState } from '../properties/uv.ts'
import type { PortVolumeState } from './field.ts'
import type { ProcessValues } from './subsystem.ts'
import { faceOf, fieldStream, heatCapacityFlow, molesOf } from './subsystem-f2.ts'
import { createCarlGustafF2 } from './subsystem-f2-cg.ts'
import { createLineF2 } from './subsystem-f2-line.ts'
import { armPlatform, createPlatformElements } from './subsystem-f2-safety.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const scan = 0.1
const silviaTags = ['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5003', 'OP01.S.20XV5004', 'OP01.S.20XV5007']
const silvia = () => createPlatformElements(silviaTags, 'OP01.S.20HA5001', scan)
const producers = (n: number) => Array.from({ length: n }, (_, k) => String(k + 1).padStart(2, '0')).flatMap(nn => [`OP01.CG.13XV0002-P${nn}`, `OP01.CG.13XV0003-P${nn}`])
const received: ReceivedInputFailure = { failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }
const nodes: ReadonlyArray<LogicNodeId> = ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1']
const rc14: SafetyArming = { nodes, failures: [], received: [received], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] }
const field: SafetyArming = { nodes, failures: [failHigh('OP01.S.20LT5001', 0)], received: [received], commands: [] } // RC-53's failure on the whole field
const lineTrip = (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === 'OP01.C.rf1-multiphase-pipeline')!.tripHighPressure_Pa as number
const line = 'pressure.OP01.C.rf1-multiphase-pipeline'
const mp = (key: 'levelTripHigh_m' | 'levelTripLow_m') => op01SMpSeparator.get(key) as number

describe('platform final elements', () => {
  test('20XV5001: demanded at 0.2 s, open at the scan before 2.2 s, closed from 2.2 s; XGL from 2.1 s; record', () => {
    const e = silvia()
    e.at(0.1); expect(e.closed('OP01.S.20XV5001')).toBe(false)
    e.at(0.2); e.port.demand('OP01.S.20XV5001', 'close', 0.2)
    e.at(21 * scan); expect([e.closed('OP01.S.20XV5001'), e.port.status('OP01.S.20XV5001.BCL', 21 * scan)]).toEqual([false, true])
    e.at(22 * scan); expect([e.closed('OP01.S.20XV5001'), e.closed('OP01.S.20XV5002')]).toEqual([true, false])
    expect(e.port.records().find(r => r.tag === 'OP01.S.20XV5001')).toMatchObject({ action: 'close', element: 'on-off', commanded_s: 0.2, closed_s: 2.2 })
  })
  test('20XV5003 turned round half way: closing at 1/5 per s, opening at 1/60 per s; travel and C f(h) are read at the scan', () => {
    const e = silvia(), xv = 'OP01.S.20XV5003'
    e.port.demand(xv, 'close', 0); e.at(2.5)
    expect(e.travel(xv)).toBeCloseTo(0.5, 12)
    expect(e.coefficient_m2(xv)).toBeCloseTo(0.29 * Math.SQRT1_2, 12)
    e.port.demand(xv, 'open', 2.5); e.at(8.5)
    expect([e.travel(xv), e.port.status(`${xv}.BCH`, 8.5)]).toEqual([expect.closeTo(0.6, 12), false])
    e.at(32.5); expect([e.travel(xv), e.port.status(`${xv}.BCH`, 32.5), e.port.status(`${xv}.BCL`, 32.5)]).toEqual([1, true, false])
  })
  test('a state saved before an element was modelled loads; that element stays open', () => {
    const old = createPlatformElements(['OP01.S.20XV5001'], undefined, scan), e = silvia()
    old.port.demand('OP01.S.20XV5001', 'close', 0); old.at(5)
    e.loadState(old.saveState())
    expect([e.closed('OP01.S.20XV5001'), e.travel('OP01.S.20XV5004')]).toEqual([true, 1])
  })
  test('SP-05: a second close demand keeps the first command; the heater trip is kept from its first demand', () => {
    const e = silvia(), heater = { heaterTag: 'OP01.S.20HA5001', duty_W: 6.8e5 }
    e.at(0.1); e.port.demand('OP01.S.20XV5003', 'close', 0.1)
    e.at(1); e.port.demand('OP01.S.20XV5003', 'close', 1)
    expect(e.valves().find(v => v.tag === 'OP01.S.20XV5003')).toMatchObject({ commanded_s: 0.1, closed_s: 5.1 })
    expect(heaterAt(heater, e.heaterTrip(), 5)).toBe(heater)
    e.at(3.3); e.port.demand('OP01.S.20HA5001', 'trip', 3.3); e.at(9); e.port.demand('OP01.S.20HA5001', 'trip', 9)
    expect([heaterAt(heater, e.heaterTrip(), 3.2).duty_W, heaterAt(heater, e.heaterTrip(), 3.3).duty_W, e.heaterTrip().trippedAt_s]).toEqual([6.8e5, 0, 3.3])
  })
  test('SV-03: a demand or a status at an instant other than the scan the platform is at refuses', () => {
    const e = silvia()
    e.at(0.2)
    expect(outcome(() => e.port.demand('OP01.S.20XV5001', 'close', 0.2 + scan))).toBe('unsupported')
    expect(outcome(() => e.port.status('OP01.S.20XV5001.BCL', 0.1))).toBe('unsupported')
    expect(e.valves().find(v => v.tag === 'OP01.S.20XV5001')!.command).toBe('open')
  })
  test('models the instance tags only; refused: an unmodelled tag, a trip on a valve, a close on the heater', () => {
    const e = silvia()
    expect(['OP01.S.20XV5001', 'OP01.S.20HA5001', 'OP01.S.20XV5005', '20XV1001'].map(e.port.models)).toEqual([true, true, false, false])
    for (const [tag, action] of [['OP01.S.20XV5005', 'close'], ['OP01.S.20XV5001', 'trip'], ['OP01.S.20HA5001', 'close']] as const) expect(outcome(() => e.port.demand(tag, action, 0))).toBe('unsupported')
  })
  test('SV-04: Carl-Gustaf models instance tags, not the {nn} pattern; each wing closed one scan + 30 s later', () => {
    const tags = producers(2), e = createPlatformElements(tags, undefined, scan)
    expect([e.port.models('OP01.CG.13XV0003-P{nn}'), outcome(() => e.port.demand('OP01.CG.13XV0003-P{nn}', 'close', 0))]).toEqual([false, 'unsupported'])
    e.at(0.2); for (const t of tags.filter(t => t.includes('13XV0003'))) e.port.demand(t, 'close', 0.2)
    e.at(301 * scan); expect(tags.map(e.closed)).toEqual([false, false, false, false])
    e.at(302 * scan); expect(tags.map(e.closed)).toEqual([false, true, false, true])
    expect(outcome(() => e.heaterTrip())).toBe('unsupported')
  })
  test('SV-05: every tag the armed nodes can demand (but the HIPPS valves, F0 rows never fire, no S2 case latches ESD) is modelled on its platform XOR logic-only', () => {
    const s1 = new Set((op01Ce.get('causes') as unknown as ReadonlyArray<CeRow>).flatMap(row => row.effects.map(effect => effect.finalElementTag)))
    const count = op01Rf1S2.get('carlGustafInstance').parameters.producers_count
    const ports = { 'OP01.S.': silvia().port, 'OP01.CG.': createPlatformElements(producers(count), undefined, scan).port }
    const variables = ['20VA005', '20VA002'].flatMap(v => ['pressure', 'level', 'interfaceLevel', 'oilBayLevel'].map(kind => `${kind}.OP01.S.${v}`))
    const fidelity: PartFidelity = { computes: id => variables.includes(id) || id === line || id === 'pressure.OP01.CG.production-manifold', mpPressureHeld: true }
    const live = (id: LogicNodeId) => compileNode(id, ceRowsOf(id), s2BindingOf(fidelity)).rows.filter(r => r.warning === undefined && r.binding.kind !== 'not-evaluated' && r.binding.kind !== 'received' && !(r.binding.kind === 'level' && r.binding.lbTag.includes('.LB.ESD')))
    for (const id of nodes.filter(node => node !== 'OP01.S.NODE.HIPPS-1')) for (const { row } of live(id)) for (const effect of row.effects.filter(e => e.scdTemplate !== 'LB' && !(e.scdTemplate === 'KB' && e.finalElementTag.includes('{nn}')))) {
      const instances = effect.finalElementTag.includes('{nn}') ? producers(count).filter(t => t.replace(/P\d{2}$/, 'P{nn}') === effect.finalElementTag) : [effect.finalElementTag]
      expect(instances.length).toBe(effect.finalElementTag.includes('{nn}') ? count : 1)
      const port = id.startsWith('OP01.CG.') ? ports['OP01.CG.'] : ports['OP01.S.']
      for (const tag of instances) expect([tag, port.models(tag)]).toEqual([tag, !((s1.has(tag) && tag !== 'OP01.S.20HA5001') || tag === 'OP01.S.46XV0001' || effect.action === 'stop' || effect.action === 'abort-sequence')])
    }
  })
  test('keep puts the elements back', () => {
    const e = silvia(), restore = e.keep()
    e.port.demand('OP01.S.20XV5002', 'close', 0); e.at(5)
    expect(e.closed('OP01.S.20XV5002')).toBe(true)
    restore()
    expect([e.closed('OP01.S.20XV5002'), e.valves().find(v => v.tag === 'OP01.S.20XV5002')!.command]).toEqual([false, 'open'])
  })
  test('a stroke off the scan grid is refused at construction', () => {
    expect(outcome(() => createPlatformElements(['OP01.S.20XV5001'], undefined, 0.7))).toBe('unsupported')
  })
})

describe('armPlatform', () => {
  const truthValues = (level: { now: number }): ProcessValues => ({ read: id => (id === 'level.OP01.S.20VA005' ? level.now : id === 'level.OP01.S.20VA002' ? (mp('levelTripHigh_m') + mp('levelTripLow_m')) / 2 : id.startsWith('pressure.') ? 4.43e6 : id.includes('20VA005') ? 0.5 : 1) })
  const fidelity: PartFidelity = { computes: id => id.endsWith('.OP01.S.20VA005') || id.endsWith('.OP01.S.20VA002'), mpPressureHeld: true }
  test('SV-07, SV-01: Silvia takes its share of a whole field arming; 20LIC5001\'s 20LT5001 (failed, 2.99 m) and the node\'s 20LT5004 (truth) read from the one measurement; LALL closes 20XV5001', () => {
    const e = silvia(), level = { now: 1.2 }, truth = truthValues(level)
    const { measurement, safety } = armPlatform('silvia', field, e, [{ tag: 'OP01.S.20LT5001', variableId: 'level.OP01.S.20VA005' }], fidelity, scan)
    expect(outcome(() => measurement.read('OP01.S.20LT5004'))).toBe('OP01.S.20LT5004 is read before its first sample')
    for (let k = 1; k <= 12; k++) { const t = k * scan; if (k === 10) level.now = op01SHubInlet.get('levelTripLow_m'); e.at(t); measurement.sample(t, truth); safety.scan(t) }
    expect([measurement.read('OP01.S.20LT5001').value, measurement.read('OP01.S.20LT5004').value]).toEqual([2.99, op01SHubInlet.get('levelTripLow_m')])
    expect(e.valves().find(v => v.tag === 'OP01.S.20XV5001')).toMatchObject({ commanded_s: 11 * scan })
  })
  test('SV-04 with the node: a Carl-Gustaf port with P01–P02 refuses RC-14\'s isolation of P01–P04 at release', () => {
    const e = createPlatformElements(producers(2), undefined, scan)
    const { measurement, safety } = armPlatform('carl-gustaf', rc14, e, [], { computes: id => id === line || id === 'pressure.OP01.CG.production-manifold', mpPressureHeld: false }, scan)
    const truth: ProcessValues = { read: id => (id === line ? lineTrip : 0) }
    expect(outcome(() => { for (let k = 1; k <= 3; k++) { e.at(k * scan); measurement.sample(k * scan, truth); safety.scan(k * scan) } })).toBe('unsupported')
  })
})

describe('Carl-Gustaf armed at rf1 (RC-14 field arming): a live 13PT0011 at every scan (SV-06)', () => {
  const table = loadPropertyTableS2()
  const part = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: 4 }, { table, pointId: 'rf1', flash: { tolerance: 1e-14, maxIterations: 30 }, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const pressure = { now: part.values.read('pressure.OP01.CG.production-manifold') }
  part.steady.arm!(rc14, { read: id => (id === line ? pressure.now : part.values.read(id)) })
  for (let k = 1; k <= 352; k++) { if (k === 50) pressure.now = lineTrip; part.scan(k * scan, () => {}) }
  const node = part.steady.safety!().nodes.find(n => n.nodeId === 'OP01.CG.NODE.PSD-1')!
  test('PAHH latches at the scan the line reaches its trip (5.0 s), not before; every master and wing closed at 35.1 s; no source after; 13XV0010 stays open at the port', () => {
    expect(part.portVolume('prod-out').portValve).toEqual({ valveTag: 'OP01.CG.13XV0010', open: true, travel_fraction: 1 })
    expect(node.latches.find(l => l.tag === 'OP01.CG.LB.PSD')).toMatchObject({ at_s: 50 * scan, firstOut: ['cg-line-PAHH'] })
    const valves = part.steady.safety!().valves
    expect(Math.max(...valves.filter(v => /\.13XV000[23]-P/.test(v.tag)).map(v => v.closed_s!))).toBeCloseTo(351 * scan, 9)
    expect(valves.filter(v => /\.13XV0001-P/.test(v.tag)).map(v => v.closed_s)).toEqual([undefined, undefined, undefined, undefined]) // a PSD leaves the downhole valves open
    expect(part.steady.wells!()).toEqual([])
  })
  test('E-2 at a choke: put at 0 at a scan the producer is shut in; off the stop at a later one it flows from the curve again', () => {
    const cg = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: 2 }, { table, pointId: 'rf1', flash: { tolerance: 1e-14, maxIterations: 30 }, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
    const x = new Float64Array(cg.size), P01 = cg.size - 2, flowing = () => cg.steady.wells!().map(w => w.wellId)
    const at = (travel: number) => { x[P01] = travel; cg.steady.rest!(x); cg.setState(x); cg.evaluate(0, x) }
    cg.steady.startGuess('rf1', x); cg.setState(x); cg.evaluate(0, x)
    cg.steady.applyOpenings(Float64Array.of(0, x[P01 + 1]!)); at(1e-3)
    expect([x[P01], flowing()]).toEqual([0, ['OP01.CG.P02']])
    cg.steady.applyOpenings(Float64Array.of(0.5, x[P01 + 1]!)); at(0.45)
    expect(flowing()).toEqual(['OP01.CG.P01', 'OP01.CG.P02'])
    const [first, second] = cg.steady.wells!()
    expect(first!.rate_Sm3_per_s).toBeGreaterThan(second!.rate_Sm3_per_s) // at 0.45 against the start's opening
  })
  test('its trees opened again, every producer flows again', () => {
    const before = part.steady.safety!().valves.filter(v => v.command === 'closed').length
    const saved = part.steady.saveState!() as { elements: { states: Map<string, object> } }
    part.steady.loadState!({ ...saved, elements: { ...saved.elements, states: new Map([...saved.elements.states].map(([tag]) => [tag, { travelAtCommand: 0, command: 'open', at_s: 352 * scan }])) } } as never)
    part.scan(353 * scan, () => {})
    expect([before, part.steady.wells!().length]).toEqual([8, 4])
  })
  test('armed twice refuses', () => expect(outcome(() => part.steady.arm!(rc14, part.values))).toBe('unsupported'))
})

describe('the arrival link behind 20XV5003 at rf1', () => {
  const table = loadPropertyTableS2(), flash = { tolerance: 1e-14, maxIterations: 30 }
  const lineFace = faceOf(table, 'OP01.C.rf1-multiphase-pipeline'), fromFace = faceOf(table, 'OP01.CG.production-manifold')
  const departure = fieldStream('cg-manifold-outlet', 'rf1'), slugCatcher = fieldStream('20VA005-gas', 'rf1'), n = molesOf(departure.massFlow_kg_per_s, departure.moleFraction_mol_per_mol)
  const scales = { inflow_mol_per_s: n.reduce((a, b) => a + b, 0), heatCapacity_W_per_K: heatCapacityFlow(lineFace, stateAtPT(lineFace, n, departure.pressure_Pa, departure.temperature_K, false), departure.massFlow_kg_per_s) }
  const line: LineParameters = {
    itemId: 'OP01.C.rf1-multiphase-pipeline', routeLength_m: 12454.5, innerDiameter_m: 0.23022, wallRoughness_m: 4.5e-5, overallHeatTransferCoefficient_W_per_m2_K: 90, seaTemperature_K: 280.6,
    fromEndWaterDepth_m: 108, toEndWaterDepth_m: 85, risers: [{ end: 'from', riserType: 'rigid-jacket', topsidesElevation_m: 30 }, { end: 'to', riserType: 'rigid-jacket', topsidesElevation_m: 30 }], spoolLength_m: { from: 20, to: 50 },
  } // the hand parameters of line-start.test.ts
  test('closed: zero flow at any Δp; open: bit for bit the unarmed flows; read: the first cell', () => {
    const part = createLineF2({ itemId: line.itemId, from: { plantId: 'cg', portId: 'prod-out' }, to: { plantId: 's', portId: 'inlet' }, line, cells: closure.cells,
      volumes: { from: 'OP01.CG.production-manifold', to: 'OP01.S.20VA005' }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' } }, { table, pointId: 'rf1', flash, scales })
    const y = new Float64Array(part.size)
    part.steady.startGuess('rf1', y)
    const m = part.steady.startPorts!()[0]!.state, manifold = stateAtPT(fromFace, n, m.pressure_Pa, m.temperature_K, false)
    const from = { plantId: 'cg', portId: 'prod-out', volumeId: 'm', state: manifold }
    const to = (pressure_Pa: number, open?: boolean) => ({ plantId: 's', portId: 'inlet', volumeId: 's', state: { pressure_Pa } as FlashState, ...(open === undefined ? {} : { portValve: { valveTag: 'OP01.S.20XV5003', open } }) })
    const held = part.steady.keep() // each call from the same warm starts (the cells' UV solves are warm-started)
    const run = (end: ReturnType<typeof to>) => { held(); const dy = new Float64Array(part.size); const flows = part.derivative(0, y, { from, to: end }, dy); return { flows, dy } }
    const bare = run(to(slugCatcher.pressure_Pa)), open = run(to(slugCatcher.pressure_Pa, true))
    expect(Array.from(open.dy).every((v, i) => Object.is(v, bare.dy[i]))).toBe(true)
    expect(Array.from(open.flows.to.component_mol_per_s).every((v, i) => Object.is(v, bare.flows.to.component_mol_per_s[i]))).toBe(true)
    for (const p of [slugCatcher.pressure_Pa, 0.5 * slugCatcher.pressure_Pa, 2 * departure.pressure_Pa]) {
      const shut = run(to(p, false))
      expect([...shut.flows.to.component_mol_per_s, shut.flows.to.enthalpy_W].every(v => v === 0)).toBe(true)
    }
    // 13XV0010 at the departure and 20XV5003 in series at the arrival throttle with their travel; shut, nothing passes.
    const arrival = to(slugCatcher.pressure_Pa, true), total = (v: Float64Array) => Math.abs(v.reduce((a, b) => a + b, 0))
    const valved = (ends: { from?: Partial<PortVolumeState>; to?: Partial<PortVolumeState> }) => { held(); const dy = new Float64Array(part.size), flows = part.derivative(0, y, { from: { ...from, ...ends.from }, to: { ...arrival, ...ends.to } }, dy); return { flows, dy } }
    const at = (valveTag: string, open: boolean, travel_fraction: number, coefficient_m2: number) => ({ valveTag, open, travel_fraction, coefficient_m2 })
    const departing = (travel: number) => total(valved({ from: { portValve: at('OP01.CG.13XV0010', travel > 0, travel, 1) } }).flows.from.component_mol_per_s)
    expect(departing(1)).toBe(total(open.flows.from.component_mol_per_s))
    expect(departing(0.001)).toBeLessThan(departing(1))
    expect(departing(0)).toBe(0)
    expect(total(valved({ to: { portValve: at('OP01.S.20XV5003', true, 0.01, 0.0005) } }).flows.to.component_mol_per_s)).toBeLessThan(total(open.flows.to.component_mol_per_s))
    // 20XV5004 between the riser and the topsides spool (the last face): a loss when part open, a wall when shut.
    const lineValve = (open: boolean, C: number) => ({ to: { lineValve: at('OP01.S.20XV5004', open, 0.5, C) } }), W = part.size - 2
    const changed = (dy: Float64Array) => Array.from(dy).flatMap((v, i) => (Object.is(v, open.dy[i]) ? [] : [i]))
    const partOpen = valved(lineValve(true, 0.05)).dy
    expect(changed(partOpen)).toEqual([W])
    expect(partOpen[W]!).toBeLessThan(open.dy[W]!)
    expect(valved(lineValve(false, 0)).dy[W]).toBe(0)
    const walled = Float64Array.from(y)
    part.steady.rest!(walled, { from, to: { ...arrival, ...lineValve(false, 0).to } })
    expect([walled[W], y[W]! > 0]).toEqual([0, true])
    // E-2 at 20HV5001: a travel put at 0 at a scan passes nothing, also while it leaves the stop within the next one.
    const resting = Float64Array.from(y), hv = part.size - 1
    resting[hv] = 1e-3; part.steady.applyOpenings(Float64Array.of(0)); part.steady.rest!(resting); part.setState(resting)
    expect(resting[hv]).toBe(0)
    resting[hv] = 1e-3
    expect(part.derivative(0, resting, { from, to: to(slugCatcher.pressure_Pa, true) }, new Float64Array(part.size)).to.enthalpy_W).toBe(0)
    part.setState(resting)
    expect(part.derivative(0, resting, { from, to: to(slugCatcher.pressure_Pa, true) }, new Float64Array(part.size)).to.component_mol_per_s[2]).toBeGreaterThan(0)
    part.evaluate(0, y)
    expect(part.read!('pressure.OP01.C.rf1-multiphase-pipeline')).toBe(part.truth().cells[0]!.pressure_Pa)
    expect(outcome(() => part.read!('pressure.OP01.S.20VA005'))).toBe('unsupported')
  }, 900_000)
})
