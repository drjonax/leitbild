// createConnectedField at its boundary on doubles (hand case): platform A takes q from outside into one inventory n_A;
// the connection holds one inventory m, fed c (n_A − m) from A's port and passing c (m − n_B) to B's; platform B lets
// u n_B out, u the opening that holds n_B at its target. Steady: n_B = target, m = target + q/c, n_A = target + 2q/c, u = q/target. The field builds and
// starts by init-f2, the segment closure of the hand case is exact (rc47 `closure`), and every pressure-or-rate
// exchange at a platform edge is refused. The doubles' "pressure" is the inventory itself.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { closure, runningFieldClosure } from '../case/rc47.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import { collectPresenceMismatches, stateAtPT, type FlashState } from '../properties/uv.ts'
import { ValidityEvent } from '../properties/validity.ts'
import { unsupported, UnsupportedError } from '../unsupported.ts'
import { createConnectedField, type F2FieldEvent, type PortConnection } from './field.ts'
import { createBdf2Integrator } from './integrator-f2.ts'
import { evaluateAlarm, levelLimitPoint } from '../logic/alarms.ts'
import type { F2Connection } from './subsystem-f2-line.ts'
import type { F2Platform, F2Steady, Segment } from './subsystem-f2.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { rc14Arming } from '../case/rc14.ts'
import { rc53Arming } from '../case/rc53.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import type { ProcessValues } from './subsystem.ts'
import { armPlatform, createPlatformElements } from './subsystem-f2-safety.ts'

const [q, c, target] = [2, 0.5, 4]
const flow = (n: number): InventoryFlow => ({ component_mol_per_s: Float64Array.of(n), enthalpy_W: 10 * n })
const hooks = (over: Partial<F2Steady>): F2Steady => ({
  openings: [], openingResidual: () => {}, openingReads: [], startGuess: (_, y) => { y.fill(1) }, openingGuess: () => new Float64Array(0), applyOpenings: () => {},
  rowOwner: r => `row${r}`, scale: () => Float64Array.of(1), blocks: [[0, 1, 0, 1]], ends: { port: [[0, 1]] }, phaseState: () => [], balance: () => ({ flows: [], heats: [] }),
  endStops: () => [], started: () => {}, setSteady: () => {}, lawRecords: () => [], donorSides: () => new Int8Array(0), gammaStates: () => [], keep: () => () => {}, ...over,
})
const platform = (plantId: string, segment: Segment, feedIn: boolean, fed = false, onDerivative: (t: number, y: number) => void = () => {}, wobble = 0): F2Platform & { u: number } => {
  // `warm`: the last evaluated state, felt by f at 1e-13 of the distance (as a UV solve's warm-start guess is, to a few
  // ulps): a read that moved it would show in the next steps.
  let n = 1, inflow = 0, warm = 1
  const self: F2Platform & { u: number } = {
    plantId, process: 'none' as const, ports: [{ portId: 'port', kind: 'k', usedInS1: false, ...(fed ? { at: { kind: 'node' as const, id: 'X' } } : {}) }], size: 1, u: 1,
    state: () => Float64Array.of(n), setState: (y: Float64Array) => { n = y[0]! }, evaluate: (_: number, y: Float64Array) => { n = y[0]! },
    derivative: () => {}, scan: () => {}, values: { read: () => n }, write: () => ({ ok: true as const }), truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }), checkpoint: () => { throw new Error('none') },
    portVolume: (portId: string) => ({ plantId, portId, volumeId: plantId, state: { pressure_Pa: n } as FlashState }),
    portDerivative: (t: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => { onDerivative(t, y[0]!); inflow = inflows.get('port')!.component_mol_per_s[0]!; const d = 1e-13 * (warm - y[0]!); warm = y[0]!; dy[0] = inflow + (feedIn ? q * (1 + wobble * Math.sin(t)) : -self.u * y[0]!) + d },
    steady: hooks({ keep: () => { const s = { n, u: self.u, warm, inflow }; return () => { n = s.n; self.u = s.u; warm = s.warm; inflow = s.inflow } }, ...(feedIn
      ? { balance: () => ({ flows: [{ streamId: 'feed', from: 'outside', to: segment, flow: flow(q), heatCapacity_W_per_K: 10 }], heats: [] }) }
      : {
          openings: [{ valveTag: 'U', target: { kind: 'pressure', volumeId: plantId, ref: 'op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=rf1].pressure_Pa' } }],
          openingResidual: r => { r[0] = (n - target) / target }, openingReads: [[0]], openingGuess: (): Float64Array => Float64Array.of(self.u), applyOpenings: u => { self.u = u[0]! },
          balance: () => ({ flows: [{ streamId: 'out', from: segment, to: 'outside', flow: flow(self.u * n) }], heats: [] }),
        }) }),
  }
  return self
}
const connection = (from = 'A', to = 'B'): F2Connection => {
  let through: [number, number] = [0, 0], held = new Float64Array(1)
  return {
    itemId: 'line', connectionKind: 'multiphase-pipeline', from: { plantId: from, portId: 'port' }, to: { plantId: to, portId: 'port' }, size: 1,
    state: () => Float64Array.from(held), setState: y => { held = Float64Array.from(y) }, evaluate: () => {}, truth: () => ({ cells: [{ cellId: 'c', pressure_Pa: 0, temperature_K: 0, gasVolumeFraction: 1 }], faces: [{ faceId: 'f', massFlow_kg_per_s: held[0]! }] }),
    derivative: (_, y, ends, dy) => {
      through = [c * (ends.from.state.pressure_Pa - y[0]!), c * (y[0]! - ends.to.state.pressure_Pa)]
      dy[0] = through[0] - through[1]
      return { from: flow(-through[0]), to: flow(through[1]) }
    },
    steady: hooks({ ends: { from: [[0, 1]], to: [[0, 1]] }, balance: () => ({ flows: [{ streamId: 'in', from: 'cg-topsides', to: 'interfield-line', flow: flow(through[0]), heatCapacity_W_per_K: 10 }, { streamId: 'out', from: 'interfield-line', to: 'silvia-train', flow: flow(through[1]), heatCapacity_W_per_K: 10 }], heats: [] }) }),
  }
}
const options = (edges: ReadonlyArray<PortConnection> = []) => ({
  integrator: createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 4, contractionLimit: 0.5 } }),
  properties: { tableId: 't', tableSha256: 's', kset: 'table-per-state' as const }, pointId: 'rf1', edges,
  start: { tolerance: 1e-12, maxIterations: 50, contractionLimit: 0.5, minimumDamping_fraction: 2 ** -6, preIntegration_s: 0 },
})
const outcome = (run: () => unknown) => { try { run(); return 'built' } catch (e) { return (e as Error).message.split(' is built in')[0] } }

describe('createConnectedField', () => {
  test('a connected field builds and starts at the hand steady state', () => {
    const field = createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection()], options())
    expect(field.start.y0[0]).toBeCloseTo(target + 2 * q / c, 10)
    expect(field.start.y0[1]).toBeCloseTo(target, 10)
    expect(field.start.y0[2]).toBeCloseTo(target + q / c, 10)
    expect(field.start.openings[0]!.opening_fraction).toBeCloseTo(q / target, 10)
    const items = closure(field.balance(field.start.y0, Float64Array.of(q / target)))
    for (const element of ['cg-topsides', 'interfield-line', 'silvia-train', 'field'] as const) {
      const at = items.find(i => i.element === element)!
      expect(at.mass_fraction).toBeLessThan(1e-9)
      expect(at.energy_K).toBeLessThan(1e-9)
    }
  })
  test.each([
    ['a fed port at a connection end', () => createConnectedField([platform('A', 'cg-topsides', true, true), platform('B', 'silvia-train', false)], [connection()], options()), 'unsupported: a pressure-or-rate exchange at a platform edge: port A/port of line is fed (a boundary feed into X)'],
    ['a bare port connection at a connected port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection()], options([{ from: { plantId: 'A', portId: 'port' }, to: { plantId: 'B', portId: 'port' } }])), 'unsupported: a pressure-or-rate exchange at a platform edge: 1 bare port connections in an F2 field (only connection subsystems cross a port)'],
    ['an end naming no port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection('A', 'Z')], options()), 'unsupported: connection line names Z/port, no port of a platform in this field'],
    ['two connections on one port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection(), connection()], options()), 'unsupported: a second connection (line) on port A/port'],
  ])('refused: %s', (_, run, expected) => expect(outcome(run)).toBe(expected))
})

const parts = (onDerivative?: (t: number, y: number) => void, wobble = 0) => [[platform('A', 'cg-topsides', true, false, undefined, wobble), platform('B', 'silvia-train', false, false, onDerivative)], [connection()]] as const

describe('SE-01, SE-02: the field keeps its last completed scan; connections hold the state', () => {
  test('SE-02: after an advance the connection holds its slice of y (its truth reads it)', () => {
    const field = createConnectedField(...parts(), options())
    field.advance(0.2)
    expect(field.connection('line').faces[0]!.massFlow_kg_per_s).toBe(field.system.state()[2]!)
  })
  test.each([
    ['a validity event', () => { throw new ValidityEvent('outside-table', 'test') }, 'validity'],
    ['a mid-run unsupported', () => unsupported('plan-RC-13 (link reverse flow)', 'a reverse drop'), 'unsupported'],
  ] as const)('%s in scan 3: time and state at scan 2, published at its instant, rethrown on every later advance', (_, raise, kind) => {
    let armed = false
    const field = createConnectedField(...parts((t, _y) => { if (armed && t > 0.25) raise() }), options())
    const reference = createConnectedField(...parts(), options())
    reference.advance(0.2)
    const events: F2FieldEvent[] = []
    field.subscribe(e => { events.push(e) })
    armed = true
    expect(() => field.advance(0.5)).toThrow()
    expect(field.time_s()).toBeCloseTo(0.2, 12)
    expect([...field.system.state()]).toEqual([...reference.system.state()])
    expect(events.map(e => e.kind)).toEqual([kind])
    expect(events[0]!.kind !== 'alarm' && events[0]!.t_s > 0.25 && events[0]!.t_s <= 0.3).toBe(true)
    if (events[0]!.kind === 'unsupported') expect(events[0]!.unit).toBe('plan-RC-13 (link reverse flow)')
    armed = false
    expect(() => field.advance(0.6)).toThrow(kind === 'validity' ? ValidityEvent : UnsupportedError)
    expect(events.length).toBe(1)
  })
})

describe('alarm transitions of a connected field', () => {
  test('each goes to every subscriber with its platform, at its scan', () => {
    const [platforms, connections] = parts(), events: F2FieldEvent[] = []
    const transition = { alarmId: 'a', variableId: 'pressure.A', unit: 'Pa', change: 'annunciated', at_s: 0.1, active: true, value: 1, limit: 1 } as const
    const loud = { ...platforms[0]!, scan: (t_s: number, emit: (t: typeof transition) => void) => { if (t_s < 0.15) emit(transition) } }
    const field = createConnectedField([loud, platforms[1]!], connections, options())
    field.subscribe(e => { events.push(e) })
    field.advance(0.3)
    expect(events).toEqual([{ kind: 'alarm', plantId: 'A', transition }])
  })
})

describe('NUM-02: presence mismatches are logged at accepted states only', () => {
  // Platform B's evaluation splits a methane-water feed with a D-8-absent aqueous phase the table holds present (D2-27)
  // at T = 300 K + n_B: every evaluated n_B is a distinct state, FD and Newton trials included.
  const components = op01FluidBasis.get('components') as ReadonlyArray<string>, water = components.indexOf('water')
  const feed = Float64Array.from(components, (_, i) => (i === components.indexOf('methane') ? 100 : i === water ? 1e-5 : 0))
  const present = ['present', 'present', 'present', 'present'] as const
  const face: PropertyFace = {
    volumeId: 'B', familyId: 'ideal', adapter: 'table-s2', tableSha256: '-', gasConstant_J_per_mol_K: 8.314, fields: new Set(),
    ksetAt: (_, T) => ({ outletIds: ['gas', 'aqueous'], phases: ['gas', 'aqueous'], reference: 0, K: [Float64Array.from(components, () => 1), Float64Array.from(components, (_, i) => (i === water ? 1e9 : 1e-3))], carried: new Map(), familyId: 'ideal', cell: [0, 0], ions: [], temperature_K: T, belowFreezingAqueousCorner: false, water }),
    presenceAt: () => ({ familyId: 'ideal', cell: [0, 0], corners: { gas: present, oil: present, aqueous: present } }),
    propertyAt: (_, field) => (field === 'compressibility_fraction' ? 1 : field === 'density_kg_per_m3' ? 1000 : 0), /* a finite V for the kept D-8-absent aqueous phase (D2-70) */ heatCapacityAt: () => { throw new Error('not read') }, gasGammaAt: () => { throw new Error('not read') },
  }
  test('the logged states are the start and the accepted steps, never a trial', () => {
    const field = createConnectedField(...parts((_, y) => { stateAtPT(face, feed, 5e6, 300 + y, false) }), options())
    field.advance(0.3)
    const logged = field.presenceMismatches().map(m => m.temperature_K - 300)
    expect(logged.length).toBeGreaterThan(0)
    for (const n of logged) expect(Math.abs(n - target)).toBeLessThan(1e-9) // the steady n_B; FD trials sit ≥ 6e-8 away
  })
  test('SR-00: an empty stream (ΣN = 0) logs no state; a non-empty one logs finite fractions', () => {
    const empty = collectPresenceMismatches(() => stateAtPT(face, new Float64Array(feed.length), 5e6, 304, false))
    expect(empty.states).toEqual([])
    const full = collectPresenceMismatches(() => stateAtPT(face, feed, 5e6, 304, false))
    expect(full.states.length).toBe(1)
    expect(full.states[0]!.moleFraction_mol_per_mol.every(Number.isFinite)).toBe(true)
  })
  test('D2-39: the logged states are the accepted ones (aqueous D-8 absent, kept in the balances (D2-70), flagged removed), and a query adds none', () => {
    const field = createConnectedField(...parts((_, y) => { stateAtPT(face, feed, 5e6, 300 + y, false) }), options())
    field.advance(0.3)
    const logged = field.loggedStates()
    expect(logged.length).toBeGreaterThan(0)
    for (const s of logged) {
      expect(Math.abs(s.temperature_K - 300 - target)).toBeLessThan(1e-9)
      expect(s.split.find(x => x.phase === 'aqueous')!.removed).toBe(true)
      expect(s.moleFraction_mol_per_mol.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 14)
    }
    runningFieldClosure(field, { ...options().start, maxIterations: 50 })
    expect(field.loggedStates()).toEqual(logged)
  })
  test('SR-11: RC-52\'s watch observers (view reads, phaseState, an alarm point, y) change nothing: y, logged states and reports bit-identical', () => {
    const build = () => createConnectedField(...parts((_, y) => { stateAtPT(face, feed, 5e6, 300 + y, false) }, 0.1), options())
    const [watched, plain] = [build(), build()]
    const point = levelLimitPoint('B', 'levelAlarmHigh_m', 4.5), seen: number[] = []
    watched.watch({
      accepted: (_, y) => { seen.push(Math.abs(y[1]! - y[0]!)) },
      scan: t_s => { watched.system.phaseState(); seen.push(watched.get('B').values.read(point.variableId)); evaluateAlarm(point, watched.get('B').values.read(point.variableId), t_s) },
    })
    const reports = [watched, plain].map(f => [f.advance(0.5), f.advance(1)])
    expect(seen.length).toBe(30)
    expect([...watched.system.state()]).toEqual([...plain.system.state()])
    expect(watched.loggedStates()).toEqual(plain.loggedStates())
    expect(reports[0]).toEqual(reports[1]!)
  })
})

describe('a run does not depend on pace or reads (CDR: Restore at a scan instant; RC-45)', () => {
  // The feed varies in time (±10 %), so the field moves and a read's steady solve visits states away from it.
  const build = () => createConnectedField(...parts(undefined, 0.1), options())
  const settle = { ...options().start, maxIterations: 50 }
  test('(c) advance(60) = advance(10) × 6 = advance(0.1) × 600, bit for bit', () => {
    const [one, ten, fine] = [build(), build(), build()]
    one.advance(60)
    for (let k = 1; k <= 6; k++) ten.advance(10 * k)
    for (let k = 1; k <= 600; k++) fine.advance(k / 10)
    expect([...ten.system.state()]).toEqual([...one.system.state()])
    expect([...fine.system.state()]).toEqual([...one.system.state()])
    expect(closure(fine.balance(fine.system.state(), fine.system.openingGuess(undefined)))).toEqual(closure(one.balance(one.system.state(), one.system.openingGuess(undefined))))
  })
  test('(a) a field read (the closure query) N times between advances is bit-identical to one never read', () => {
    const [read, plain] = [build(), build()]
    for (let k = 1; k <= 20; k++) {
      read.advance(k / 10); plain.advance(k / 10)
      for (let r = 0; r < 3; r++) runningFieldClosure(read, settle)
    }
    expect([...read.system.state()]).toEqual([...plain.system.state()])
    expect([...read.system.openingGuess(undefined)]).toEqual([...plain.system.openingGuess(undefined)])
  })
  test('(b) the query leaves the field bit-identical: state, openings, f at the state, nothing logged', () => {
    const field = build()
    field.advance(0.5)
    const f = () => { const dy = new Float64Array(field.system.size); field.system.derivative(field.time_s(), field.system.state(), dy); return [...dy] }
    const before = { y: [...field.system.state()], u: [...field.system.openingGuess(undefined)], logged: field.presenceMismatches().length }
    runningFieldClosure(field, settle)
    expect({ y: [...field.system.state()], u: [...field.system.openingGuess(undefined)], logged: field.presenceMismatches().length }).toEqual(before)
    const g = build(); g.advance(0.5)
    const fg = (() => { const dy = new Float64Array(g.system.size); g.system.derivative(g.time_s(), g.system.state(), dy); return [...dy] })()
    expect(f()).toEqual(fg) // the warm start (felt by f) as if never read
  })
})

describe('RC-52 (D2-42): a step at t = 0⁺ onto a fresh integrator, and the run observers', () => {
  // A's feed is q × (on-line share) after the step; the step also moves A's own state by 1 (its local slice). With B's
  // opening held at the start's q/target, the new steady state is n_B = target/2 (hand case).
  const stepped = () => {
    const a = platform('A', 'cg-topsides', true), b = platform('B', 'silvia-train', false)
    let share = 1
    const taker: F2Platform = { ...a, portDerivative: (t, y, inflows, dy) => { a.portDerivative(t, y, inflows, dy); dy[0]! -= (1 - share) * q },
      steady: { ...a.steady, step: (s, y) => { share = s.online.filter(Boolean).length / s.online.length; y[0]! += 1 } } }
    return createConnectedField([taker, b], [connection()], options())
  }
  test('the step reaches the part\'s slice, the run settles at the hand state, observers see every step and scan', () => {
    const field = stepped(), before = field.system.state()
    field.restart({ kind: 'producers', online: [true, false] }, createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 4, contractionLimit: 0.5 } }))
    expect(field.system.state()[0]).toBe(before[0]! + 1)
    const seen = { accepted: 0, scans: [] as number[] }
    const stop = field.watch({ accepted: () => { seen.accepted++ }, scan: t => { seen.scans.push(t) } })
    field.advance(1)
    expect(seen.accepted).toBe(20)
    expect(seen.scans.map(t => Math.round(t * 10))).toEqual(Array.from({ length: 10 }, (_, k) => k + 1))
    stop()
    field.advance(200)
    expect(seen.accepted).toBe(20)
    expect(field.system.state()[1]).toBeCloseTo(target / 2, 6)
  })
  test.each([
    ['onto another scan period', (f: ReturnType<typeof stepped>) => f.restart({ kind: 'producers', online: [true] }, createBdf2Integrator({ scanPeriod_s: 0.2, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 4, contractionLimit: 0.5 } })), 'unsupported: a restart onto a scan period of 0.2 s (the field scans at 0.1 s)'],
    ['with no part taking the step', () => createConnectedField(...parts(), options()).restart({ kind: 'producers', online: [true] }, options().integrator), 'unsupported: a producers step taken by 0 parts'],
  ] as const)('refused: a restart %s', (_, run, expected) => expect(outcome(() => run(stepped()))).toBe(expected))
})

// code-field-arm (interfaces §13; seams SL-03, SL-04, SP-07): the whole arming goes to every part that takes one, with a
// truth composed from the part's own values and the line's `read` for `pressure.<itemId>`. The Carl-Gustaf double arms
// as the real part does (armPlatform on its masters and wings; per scan: elements at t, sample the composed truth at t,
// the nodes at t); the Silvia double records what it was given.
describe('code-field-arm: ConnectedField.arm', () => {
  const lineId = 'OP01.C.rf1-multiphase-pipeline', manifold = 'pressure.OP01.CG.production-manifold'
  const trip = (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(s => s.volumeId === lineId)!
  const tags = ['01', '02', '03', '04'].flatMap(nn => [`OP01.CG.13XV0002-P${nn}`, `OP01.CG.13XV0003-P${nn}`])
  const armed = () => {
    const linePressure = { now: trip.operatingPressure_Pa as number }
    const given: Array<{ arming: SafetyArming; truth: ProcessValues }> = []
    const elements = createPlatformElements(tags, undefined, 0.1)
    let at: ReturnType<typeof armPlatform> | undefined, truth: ProcessValues | undefined
    const cg = platform('A', 'cg-topsides', true), silvia = platform('B', 'silvia-train', false)
    Object.assign(cg, {
      values: { read: (v: string) => (v === manifold ? (trip.operatingPressure_Pa as number) : unsupported('test', v)) },
      scan: (t: number) => { if (at === undefined) return; elements.at(t); at.measurement.sample(t, truth!); at.safety.scan(t) },
      steady: { ...cg.steady, arm: (a: SafetyArming, values: ProcessValues) => { given.push({ arming: a, truth: values }); truth = values; at = armPlatform('carl-gustaf', a, elements, [], { computes: v => v === manifold || v.startsWith('pressure.OP01.C.'), mpPressureHeld: false }, 0.1) }, safety: () => ({ nodes: at?.safety.records() ?? [], valves: elements.valves() }) },
    })
    Object.assign(silvia, { steady: { ...silvia.steady, arm: (a: SafetyArming, values: ProcessValues) => { given.push({ arming: a, truth: values }) } } })
    const line = connection()
    // SC-09: the scenario's item id, as in the real pair; the line's read is keyed on its pressure volume (the field routes by `.<itemId>`)
    Object.assign(line, { itemId: 'rf1-multiphase-pipeline', read: (v: string) => (v === `pressure.${lineId}` ? linePressure.now : unsupported('test', v)) })
    const field = createConnectedField([cg, silvia], [line], options())
    return { field, cg, given, linePressure, measurement: () => at!.measurement, elements }
  }
  test('SL-03: before arm no node scans and no record exists; arm after an advance, or twice, refuses', () => {
    const a = armed()
    a.field.advance(0.5)
    expect(a.cg.steady.safety!().nodes).toEqual([])
    expect(outcome(() => a.field.arm(rc14Arming()))).toStartWith('unsupported: arming at 0.5 s')
    const b = armed()
    b.field.arm(rc53Arming())
    expect(outcome(() => b.field.arm(rc53Arming()))).toStartWith('unsupported: a field armed twice')
  })
  test('the whole arming (rc14Arming, rc53Arming) reaches every part that takes one; the composed truth reads the part\'s values and the line', () => {
    for (const arming of [rc14Arming(), rc53Arming()]) {
      const a = armed()
      a.field.arm(arming)
      expect(a.given.map(g => g.arming)).toEqual([arming, arming])
      expect(a.given[0]!.truth.read(manifold)).toBe(trip.operatingPressure_Pa as number)
      a.linePressure.now = 1.5
      expect(a.given[1]!.truth.read(`pressure.${lineId}`)).toBe(1.5)
    }
  })
  test('SP-07, SL-04: 13PT0011 is the line read at every scan (a step at 0.55 s shows at 0.6 s); per scan, sample → nodes → observers; cg-line-PAHH latches at 0.6 s, wings and masters close at 30.7 s', () => {
    const a = armed(), seen: Array<{ t: number; sampled: number; value: number; latched: boolean }> = []
    a.field.arm(rc14Arming())
    a.field.watch({ scan: t => { const i = a.measurement().read('OP01.CG.13PT0011'); seen.push({ t, sampled: i.sampled_s, value: i.value, latched: a.cg.steady.safety!().nodes.some(n => n.latches.some(l => l.tag === 'OP01.CG.LB.PSD' && l.latched)) }) } })
    a.field.advance(0.5)
    a.linePressure.now = trip.tripHighPressure_Pa as number
    a.field.advance(31)
    expect(seen.every(s => s.sampled === s.t)).toBe(true)
    expect(seen.filter(s => s.t <= 0.5).every(s => s.value === trip.operatingPressure_Pa && !s.latched)).toBe(true)
    expect(seen.find(s => s.latched)?.t).toBe(6 * 0.1)
    const cgPsd = a.cg.steady.safety!().nodes.find(n => n.nodeId === 'OP01.CG.NODE.PSD-1')!
    expect(cgPsd.latches.find(l => l.tag === 'OP01.CG.LB.PSD')).toMatchObject({ at_s: 6 * 0.1 })
    expect(new Set(a.elements.valves().map(v => v.closed_s))).toEqual(new Set([7 * 0.1 + 30]))
  })
})

describe('restore of a connected field (RC-45)', () => {
  const build = (alarmIds: ReadonlyArray<string> = []) => {
    const parts = [platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)].map(p => Object.assign(p, {
      steady: { ...p.steady, arm: () => {}, saveState: () => ({ u: p.u }), loadState: (s: unknown) => { p.u = (s as { u: number }).u } },
      truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: alarmIds.map(alarmId => ({ alarmId })) }),
    }))
    return { parts, field: createConnectedField(parts as never, [Object.assign(connection(), { steady: { ...connection().steady, saveState: () => undefined, loadState: () => {} } })], options()) }
  }
  test('a new field armed by the restore goes on from the saved instant to the same end', () => {
    const a = build(), b = build()
    a.field.arm(rc14Arming()); a.field.advance(0.3); a.parts[1]!.u *= 1.2; a.field.advance(0.6)
    const point = a.field.restorePoint()
    b.field.restore(point)
    expect(b.field.time_s()).toBeCloseTo(0.6, 9)
    for (const { field } of [a, b]) field.advance(2)
    expect([...b.field.restorePoint().state.y]).toEqual([...a.field.restorePoint().state.y])
    expect(b.field.restorePoint().arming).toEqual(rc14Arming())
  })
  test('refused: other alarms, another arming, other blocks, a file of another kind', () => {
    const a = build(); a.field.arm(rc14Arming()); a.field.advance(0.2)
    const point = a.field.restorePoint(), other = build(); other.field.arm(rc53Arming())
    expect(outcome(() => build(['x']).field.restore(point))).toContain('0 alarms in a field with 2')
    expect(outcome(() => other.field.restore(point))).toContain('armed otherwise')
    expect(outcome(() => build().field.restore({ ...point, inputs: 'x' }))).toContain('other shutdown, loop or limit blocks')
    expect(outcome(() => build().field.restore(point.state as never))).toContain('petroleum.f2-test-state')
  })
})
