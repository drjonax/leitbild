// createConnectedField at its boundary on doubles (hand case): platform A takes q from outside into one inventory n_A;
// the connection holds one inventory m, fed c (n_A − m) from A's port and passing c (m − n_B) to B's; platform B lets
// u n_B out, u the opening that holds n_B at its target. Steady: n_B = target, m = target + q/c, n_A = target + 2q/c, u = q/target. The field builds and
// starts by init-f2, the segment closure of the hand case is exact (rc47 `closure`), and every pressure-or-rate
// exchange at a platform edge is refused. The doubles' "pressure" is the inventory itself.
import { describe, expect, test } from 'bun:test'
import { closure } from '../case/rc47.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { FlashState } from '../properties/uv.ts'
import { createConnectedField, type PortConnection } from './field.ts'
import { createBdf2Integrator } from './integrator-f2.ts'
import type { F2Connection } from './subsystem-f2-line.ts'
import type { F2Platform, F2Steady, Segment } from './subsystem-f2.ts'

const [q, c, target] = [2, 0.5, 4]
const flow = (n: number): InventoryFlow => ({ component_mol_per_s: Float64Array.of(n), enthalpy_W: 10 * n })
const hooks = (over: Partial<F2Steady>): F2Steady => ({
  openings: [], openingResidual: () => {}, openingReads: [], startGuess: (_, y) => { y.fill(1) }, openingGuess: () => new Float64Array(0), applyOpenings: () => {},
  rowOwner: r => `row${r}`, scale: () => Float64Array.of(1), blocks: [[0, 1, 0, 1]], ends: { port: [[0, 1]] }, phaseState: () => [], balance: () => ({ flows: [], heats: [] }),
  endStops: () => [], started: () => {}, setSteady: () => {}, lawRecords: () => [], donorSides: () => new Int8Array(0), gammaStates: () => [], ...over,
})
const platform = (plantId: string, segment: Segment, feedIn: boolean, fed = false): F2Platform & { u: number } => {
  let n = 1, inflow = 0
  const self: F2Platform & { u: number } = {
    plantId, process: 'none' as const, ports: [{ portId: 'port', kind: 'k', usedInS1: false, ...(fed ? { at: { kind: 'node' as const, id: 'X' } } : {}) }], size: 1, u: 1,
    state: () => Float64Array.of(n), setState: (y: Float64Array) => { n = y[0]! }, evaluate: (_: number, y: Float64Array) => { n = y[0]! },
    derivative: () => {}, scan: () => {}, values: { read: () => n }, write: () => ({ ok: true as const }), truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }), checkpoint: () => { throw new Error('none') },
    portVolume: (portId: string) => ({ plantId, portId, volumeId: plantId, state: { pressure_Pa: n } as FlashState }),
    portDerivative: (_: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => { inflow = inflows.get('port')!.component_mol_per_s[0]!; dy[0] = inflow + (feedIn ? q : -self.u * y[0]!) },
    steady: hooks(feedIn
      ? { balance: () => ({ flows: [{ streamId: 'feed', from: 'outside', to: segment, flow: flow(q), heatCapacity_W_per_K: 10 }], heats: [] }) }
      : {
          openings: [{ valveTag: 'U', target: { kind: 'pressure', volumeId: plantId, ref: 'op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=rf1].pressure_Pa' } }],
          openingResidual: r => { r[0] = (n - target) / target }, openingReads: [[0]], openingGuess: (): Float64Array => Float64Array.of(self.u), applyOpenings: u => { self.u = u[0]! },
          balance: () => ({ flows: [{ streamId: 'out', from: segment, to: 'outside', flow: flow(self.u * n) }], heats: [] }),
        }),
  }
  return self
}
const connection = (from = 'A', to = 'B'): F2Connection => {
  let through: [number, number] = [0, 0]
  return {
    itemId: 'line', connectionKind: 'multiphase-pipeline', from: { plantId: from, portId: 'port' }, to: { plantId: to, portId: 'port' }, size: 1,
    state: () => new Float64Array(1), setState: () => {}, evaluate: () => {}, truth: () => ({ cells: [{ cellId: 'c', pressure_Pa: 0, temperature_K: 0, gasVolumeFraction: 1 }], faces: [] }),
    derivative: (_, y, ends, dy) => {
      through = [c * (ends.from.state.pressure_Pa - y[0]!), c * (y[0]! - ends.to.state.pressure_Pa)]
      dy[0] = through[0] - through[1]
      return { from: flow(-through[0]), to: flow(through[1]) }
    },
    steady: hooks({ ends: { from: [[0, 1]], to: [[0, 1]] }, balance: () => ({ flows: [{ streamId: 'in', from: 'cg-topsides', to: 'interfield-line', flow: flow(through[0]), heatCapacity_W_per_K: 10 }, { streamId: 'out', from: 'interfield-line', to: 'silvia-train', flow: flow(through[1]), heatCapacity_W_per_K: 10 }], heats: [] }) }),
  }
}
const options = (edges: ReadonlyArray<PortConnection> = []) => ({
  integrator: createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 4, contractionLimit: 0.5 }, boundarySteps: [] }),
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
    ['a bare port connection at a connected port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection()], options([{ from: { plantId: 'A', portId: 'port' }, to: { plantId: 'B', portId: 'port' } }])), 'unsupported: a pressure-or-rate exchange at a platform edge: a bare port connection at A/port, which line uses'],
    ['an end naming no port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection('A', 'Z')], options()), 'unsupported: connection line names Z/port, no port of a platform in this field'],
    ['two connections on one port', () => createConnectedField([platform('A', 'cg-topsides', true), platform('B', 'silvia-train', false)], [connection(), connection()], options()), 'unsupported: a second connection (line) on port A/port'],
  ])('refused: %s', (_, run, expected) => expect(outcome(run)).toBe(expected))
})
