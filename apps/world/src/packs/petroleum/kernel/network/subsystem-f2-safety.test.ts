// Boundary tests of the F2 final elements (subsystem-f2-safety.ts) and of the closed arrival link (subsystem-f2-line.ts).
// Elements: Silvia's 20XV5001/5002/5003 and HX-6, Carl-Gustaf's per-well master and wing addressed by the C&E's
// `{nn}` pattern; a demand at its release scan, travel 0 read at the scan instant and held, XGL as the derived status,
// the heater latched. Line: at rf1's start (as line-start.test.ts), the arrival link with 20XV5003 closed passes
// nothing at any Δp, with it open the flows are bit for bit those without a port valve (unarmed runs unchanged), and
// `read` gives the first cell's pressure (13PT0011's binding).
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { heaterAt } from '../equipment/heater.ts'
import type { LineParameters } from '../equipment/line.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT, type FlashState } from '../properties/uv.ts'
import { faceOf, fieldStream, heatCapacityFlow, molesOf } from './subsystem-f2.ts'
import { createLineF2 } from './subsystem-f2-line.ts'
import { createPlatformElements } from './subsystem-f2-safety.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const scan = 0.1

describe('platform final elements', () => {
  const silvia = () => createPlatformElements(['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5003'], 'OP01.S.20HA5001', scan)
  test('20XV5001: demanded at 0.2 s, open at the scan before 3.2 s, closed from 3.2 s; XGL from 3.05 s; record', () => {
    const e = silvia()
    e.at(0.1); expect(e.closed('OP01.S.20XV5001')).toBe(false)
    e.at(0.2); e.port.demand('OP01.S.20XV5001', 'close', 0.2)
    e.at(31 * scan); expect([e.closed('OP01.S.20XV5001'), e.port.status('OP01.S.20XV5001.BCL')]).toEqual([false, true])
    e.at(32 * scan); expect([e.closed('OP01.S.20XV5001'), e.closed('OP01.S.20XV5002')]).toEqual([true, false])
    expect(e.port.records().find(r => r.tag === 'OP01.S.20XV5001')).toMatchObject({ action: 'close', element: 'on-off', commanded_s: 0.2, closed_s: 3.2 })
  })
  test('a second close demand keeps the first command', () => {
    const e = silvia()
    e.port.demand('OP01.S.20XV5003', 'close', 0.1); e.port.demand('OP01.S.20XV5003', 'close', 1)
    expect(e.valves().find(v => v.tag === 'OP01.S.20XV5003')).toMatchObject({ commanded_s: 0.1, closed_s: 5.1 })
  })
  test('HX-6: duty 0 from the release scan on, latched; the running heater unchanged', () => {
    const e = silvia(), heater = { heaterTag: 'OP01.S.20HA5001', duty_W: 6.8e5 }
    expect(heaterAt(heater, e.heaterTrip(), 5)).toBe(heater)
    e.port.demand('OP01.S.20HA5001', 'trip', 3.3); e.port.demand('OP01.S.20HA5001', 'trip', 9)
    expect([heaterAt(heater, e.heaterTrip(), 3.2).duty_W, heaterAt(heater, e.heaterTrip(), 3.3).duty_W, e.heaterTrip().trippedAt_s]).toEqual([6.8e5, 0, 3.3])
  })
  test('models: the modelled tags only (S1 PSD elements and HIPPS valves are the node\'s logic-only records)', () => {
    const e = silvia()
    expect(['OP01.S.20XV5001', 'OP01.S.20HA5001', 'OP01.S.20XV5005', '20XV1001'].map(e.port.models)).toEqual([true, true, false, false])
    expect(outcome(() => e.port.demand('OP01.S.20XV5005', 'close', 1))).toBe('unsupported')
    expect(outcome(() => e.port.demand('OP01.S.20XV5001', 'trip', 1))).toBe('unsupported')
  })
  test('Carl-Gustaf: the {nn} pattern demands every producer\'s wing; closed one scan + 30 s later', () => {
    const tags = ['01', '02'].flatMap(nn => [`OP01.CG.13XV0002-P${nn}`, `OP01.CG.13XV0003-P${nn}`])
    const e = createPlatformElements(tags, undefined, scan)
    expect(e.port.models('OP01.CG.13XV0003-P{nn}')).toBe(true)
    e.at(0.2); e.port.demand('OP01.CG.13XV0003-P{nn}', 'close', 0.2)
    e.at(301 * scan); expect(tags.map(e.closed)).toEqual([false, false, false, false])
    e.at(302 * scan); expect(tags.map(e.closed)).toEqual([false, true, false, true])
    expect(outcome(() => e.heaterTrip())).toBe('unsupported')
  })
  test('keep puts the elements back', () => {
    const e = silvia(), restore = e.keep()
    e.port.demand('OP01.S.20XV5002', 'close', 0.1); e.at(5.1)
    expect(e.closed('OP01.S.20XV5002')).toBe(true)
    restore()
    expect([e.closed('OP01.S.20XV5002'), e.valves().find(v => v.tag === 'OP01.S.20XV5002')!.command]).toEqual([false, 'open'])
  })
  test('a stroke off the scan grid is refused at construction', () => {
    expect(outcome(() => createPlatformElements(['OP01.S.20XV5001'], undefined, 0.7))).toBe('unsupported')
  })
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
    part.evaluate(0, y)
    expect(part.read!('pressure.OP01.C.rf1-multiphase-pipeline')).toBe(part.truth().cells[0]!.pressure_Pa)
    expect(outcome(() => part.read!('pressure.OP01.S.20VA005'))).toBe('unsupported')
  }, 900_000)
})
