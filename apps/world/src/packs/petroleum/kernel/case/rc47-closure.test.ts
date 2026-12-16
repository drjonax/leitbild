// runningFieldClosure (wire-rc47-leitbild, LB-10) on the hand field of kernel/network/field-f2.test.ts: platform A takes
// q from outside into n_A; the connection's m is fed c (n_A − m) and passes c (m − n_B); platform B lets u n_B out, u
// holding n_B at its target. From a moved state the query's closure is the kernel's (steadySolve, then closure of the
// balance there, as runRc47Point takes them; the hand field has no hub-inlet train), and the field is back at its state, openings and views after it.
// The Run's query `world.petroleum.field-closure` (runtime/queries.ts) answers the same; a field without connections is refused.
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import { createConnectedField } from '../network/field.ts'
import { steadySolve } from '../network/init-f2.ts'
import { createBdf2Integrator } from '../network/integrator-f2.ts'
import type { F2Connection } from '../network/subsystem-f2-line.ts'
import type { F2Platform, F2Steady, Segment } from '../network/subsystem-f2.ts'
import type { FlashState } from '../properties/uv.ts'
import { answerFieldClosure } from '../../runtime/queries.ts'
import { closure, runningFieldClosure } from './rc47.ts'

const [q, c, target] = [2, 0.5, 4]
const flow = (n: number): InventoryFlow => ({ component_mol_per_s: Float64Array.of(n), enthalpy_W: 10 * n })
const hooks = (over: Partial<F2Steady>): F2Steady => ({
  openings: [], openingResidual: () => {}, openingReads: [], startGuess: (_, y) => { y.fill(1) }, openingGuess: () => new Float64Array(0), applyOpenings: () => {},
  rowOwner: r => `row${r}`, scale: () => Float64Array.of(1), blocks: [[0, 1, 0, 1]], ends: { port: [[0, 1]] }, phaseState: () => [], balance: () => ({ flows: [], heats: [] }),
  endStops: () => [], started: () => {}, setSteady: () => {}, lawRecords: () => [], donorSides: () => new Int8Array(0), gammaStates: () => [], keep: () => () => {}, ...over,
})
const platform = (plantId: string, segment: Segment, feedIn: boolean): F2Platform & { u: number; n: () => number } => {
  let n = 1
  const self: F2Platform & { u: number; n: () => number } = {
    plantId, process: 'none' as const, ports: [{ portId: 'port', kind: 'k', usedInS1: false }], size: 1, u: 1, n: () => n,
    state: () => Float64Array.of(n), setState: (y: Float64Array) => { n = y[0]! }, evaluate: (_: number, y: Float64Array) => { n = y[0]! },
    derivative: () => {}, scan: () => {}, values: { read: () => n }, write: () => ({ ok: true as const }), truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }), checkpoint: () => { throw new Error('none') },
    portVolume: (portId: string) => ({ plantId, portId, volumeId: plantId, state: { pressure_Pa: n } as FlashState }),
    portDerivative: (_t: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => { dy[0] = inflows.get('port')!.component_mol_per_s[0]! + (feedIn ? q : -self.u * y[0]!) },
    steady: hooks({ keep: () => { const s = { n, u: self.u }; return () => { n = s.n; self.u = s.u } }, ...(feedIn
      ? { balance: () => ({ flows: [{ streamId: 'feed', from: 'outside', to: segment, flow: flow(q), heatCapacity_W_per_K: 10 }], heats: [] }) }
      : {
          openings: [{ valveTag: 'U', target: { kind: 'pressure', volumeId: plantId, ref: 'op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=rf1].pressure_Pa' } }],
          openingResidual: r => { r[0] = (n - target) / target }, openingReads: [[0]], openingGuess: (): Float64Array => Float64Array.of(self.u), applyOpenings: u => { self.u = u[0]! },
          balance: () => ({ flows: [{ streamId: 'out', from: segment, to: 'outside', flow: flow(self.u * n) }], heats: [] }),
        }) }),
  }
  return self
}
const connection = (): F2Connection => {
  let through: [number, number] = [0, 0], held = new Float64Array(1)
  return {
    itemId: 'line', connectionKind: 'multiphase-pipeline', from: { plantId: 'A', portId: 'port' }, to: { plantId: 'B', portId: 'port' }, size: 1,
    state: () => Float64Array.from(held), setState: y => { held = Float64Array.from(y) }, evaluate: () => {}, truth: () => ({ cells: [{ cellId: 'c', pressure_Pa: 0, temperature_K: 0, gasVolumeFraction: 1 }], faces: [{ faceId: 'f', massFlow_kg_per_s: held[0]! }] }),
    derivative: (_, y, ends, dy) => {
      through = [c * (ends.from.state.pressure_Pa - y[0]!), c * (y[0]! - ends.to.state.pressure_Pa)]
      dy[0] = through[0] - through[1]
      return { from: flow(-through[0]), to: flow(through[1]) }
    },
    steady: hooks({ ends: { from: [[0, 1]], to: [[0, 1]] }, balance: () => ({ flows: [{ streamId: 'in', from: 'cg-topsides', to: 'interfield-line', flow: flow(through[0]), heatCapacity_W_per_K: 10 }, { streamId: 'out', from: 'interfield-line', to: 'silvia-train', flow: flow(through[1]), heatCapacity_W_per_K: 10 }], heats: [] }) }),
  }
}
const time = { toKernel: () => 0, toRun: () => new Date(0).toISOString() } as never
const start = { tolerance: 1e-12, maxIterations: 50, contractionLimit: 0.5, minimumDamping_fraction: 2 ** -6, preIntegration_s: 0 }

describeCase('runningFieldClosure: RC-47\'s measurement read from a running field', () => {
  test('from a moved state it equals the kernel\'s steady solve and closure, and leaves the field where it was', () => {
    const a = platform('A', 'cg-topsides', true), b = platform('B', 'silvia-train', false)
    const field = createConnectedField([a, b], [connection()], {
      integrator: createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { tolerance: 1e-10, maxIterations: 4, contractionLimit: 0.5 } }),
      properties: { tableId: 't', tableSha256: 's', kset: 'table-per-state' as const }, pointId: 'rf1', start,
    })
    const moved = Float64Array.of(target + 2 * q / c + 1, target - 0.5, target + q / c + 0.25)
    field.system.setState(moved)
    field.system.applyOpenings(Float64Array.of(0.4))
    const read = runningFieldClosure(field, start)
    expect([...field.system.state()]).toEqual([...moved])
    expect([...field.system.openingGuess(undefined)]).toEqual([0.4])
    expect([a.n(), b.n()]).toEqual([moved[0]!, moved[1]!])
    const steady = steadySolve(field.system, moved, start)
    const kernel = closure(field.balance(steady.start.y0, Float64Array.from(steady.start.openings, o => o.opening_fraction)))
    expect(steady.record.iterations).toBeGreaterThan(0)
    expect(read.steadiness).toEqual(steady.record)
    expect(read.closure).toEqual(kernel)
    const answer = answerFieldClosure({ ...field, fidelity: 'F2' }, time)
    expect(answer.elements).toEqual(runningFieldClosure(field).closure.map(e => ({ ...e })))
    expect([...field.system.state()]).toEqual([...moved])
    for (const item of read.closure.filter(i => i.element !== 'hub-inlet-train')) expect([item.mass_fraction, item.energy_K].every(v => v < 1e-9)).toBe(true)
  })
  test('the query refuses a field of platforms alone (no connection items)', () => {
    expect(() => answerFieldClosure({ fidelity: 'F0' } as never, time)).toThrow('no connection items')
  })
})
