// The line's start (init-f2 row, Q61) at its boundary: createLineF2 at rf1 on the S2 table with hand line parameters
// at every RC-47 point, from the plan's (p, T) guess. Checks: the start is steady under the laws as built; the
// arrival cell holds the throughput composition (FA-01, OE-15); pressure falls along every face that is level or rising
// and rises down the Carl-Gustaf riser (head). The row scales are the integrator's at the point for the line's throughput.
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { lineGeometry, type LineParameters } from '../equipment/line.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT } from '../properties/uv.ts'
import { faceOf, fieldStream, heatCapacityFlow, massOf, molesOf } from './subsystem-f2.ts'
import { mixtureOfState } from '../equipment/choke.ts'
import { createLineF2 } from './subsystem-f2-line.ts'

const table = loadPropertyTableS2()
const lineFace = faceOf(table, 'OP01.C.rf1-multiphase-pipeline'), fromFace = faceOf(table, 'OP01.CG.production-manifold')
const flash = { tolerance: 1e-14, maxIterations: 30 }
/** The point's line ends and the integrator's row scales (plan-RC-47 Settings) for the line's own throughput there. */
const pointOf = (pointId: string) => {
  const departure = fieldStream('cg-manifold-outlet', pointId), slugCatcher = fieldStream('20VA005-gas', pointId)
  const n = molesOf(departure.massFlow_kg_per_s, departure.moleFraction_mol_per_mol)
  const scales = { inflow_mol_per_s: n.reduce((a, b) => a + b, 0), heatCapacity_W_per_K: heatCapacityFlow(lineFace, stateAtPT(lineFace, n, departure.pressure_Pa, departure.temperature_K, false), departure.massFlow_kg_per_s) }
  return { pointId, departure, slugCatcher, n, scales }
}
const hand = (routeLength_m: number): LineParameters => ({
  itemId: 'OP01.C.rf1-multiphase-pipeline', routeLength_m, innerDiameter_m: 0.23022, wallRoughness_m: 4.5e-5, overallHeatTransferCoefficient_W_per_m2_K: 90, seaTemperature_K: 280.6,
  fromEndWaterDepth_m: 108, toEndWaterDepth_m: 85, risers: [{ end: 'from', riserType: 'rigid-jacket', topsidesElevation_m: 30 }, { end: 'to', riserType: 'rigid-jacket', topsidesElevation_m: 30 }], spoolLength_m: { from: 20, to: 50 },
})
const started = (line: LineParameters, at = pointOf('rf1')) => {
  const part = createLineF2({ itemId: 'L', from: { plantId: 'cg', portId: 'prod-out' }, to: { plantId: 's', portId: 'inlet' }, line, cells: closure.cells,
    volumes: { from: 'OP01.CG.production-manifold', to: 'OP01.S.20VA005' }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' } },
  { table, pointId: at.pointId, flash, scales: at.scales })
  const y = new Float64Array(part.size)
  part.steady.startGuess(at.pointId, y) // the plan's linear (p, T) guess, then the consistent start
  const dy = new Float64Array(part.size)
  const m = part.steady.startPorts!()[0]!.state, manifold = stateAtPT(fromFace, at.n, m.pressure_Pa, m.temperature_K, false) // the manifold the start was shot to
  const flows = part.derivative(0, y, { from: { plantId: 'cg', portId: 'prod-out', volumeId: 'm', state: manifold }, to: { plantId: 's', portId: 'inlet', volumeId: 's', state: { pressure_Pa: at.slugCatcher.pressure_Pa } as never } }, dy)
  part.evaluate(0, y) // the links' D2-15 record takes this state's gas mass fractions
  return { ...at, part, y, dy, flows, cells: part.truth().cells, faces: lineGeometry(line, closure.cells, closure).faces, carried: part.truth().faces }
}
const startTolerance = 1e-7 // line-start.ts's start tolerance (scaled rows)

const worstRows = (s: ReturnType<typeof started>) => {
  const scale = s.part.steady.scale(), worst = new Map<string, number>()
  s.dy.forEach((v, i) => { const kind = String(s.part.steady.rowOwner(i)).replace(/.*\./, '').replace(/\[\d+\]/, ''); worst.set(kind, Math.max(worst.get(kind) ?? 0, Math.abs(v) / scale[i]!)) })
  return worst
}

describe('line start from the plan\'s linear (p, T) guess at every RC-47 point (REL: the march is cut)', () => {
  const rf1 = started(hand(12454.5))
  // RC-48 and RC-49 hold the producer count at its range ends (the line's throughput and ends at the point); RC-50 the
  // route at its minimum (op01-template-parameters-s2#pipelineRouteLengthRange_m, 3900 m).
  // The manifold pressure is shot so that the arrival meets 20HV5001's target (line-arrival); at RC-49 the hot
  // reference's manifold (5.66 MPa) left the arrival below the slug catcher (4.31 < 4.43 MPa).
  test.each([['rf1', 12454.5], ['RC-48', 12454.5], ['RC-49', 12454.5], ['RC-50', 3900]] as const)('%s (route %p m): the start settles, every scaled row of dy/dt within the start tolerance, and the arrival meets the 20HV5001 target', (pointId, route) => {
    const s = pointId === 'rf1' ? rf1 : started(hand(route), pointOf(pointId))
    const worst = worstRows(s)
    console.log(`${pointId} start: worst scaled row per kind`, JSON.stringify(Object.fromEntries(worst)))
    for (const [, v] of worst) expect(v).toBeLessThanOrEqual(startTolerance)
    expect(Math.abs(s.flows.to.component_mol_per_s.reduce((a, b) => a + b, 0) / s.scales.inflow_mol_per_s - 1)).toBeLessThan(1e-9)
    // In the steady line every face carries what comes in; W alone doesn't show it.
    for (const face of s.carried) expect(Math.abs(face.massFlow_kg_per_s / massOf(s.flows.to) - 1)).toBeLessThan(1e-6)
    const arrival = fieldStream('line-arrival', pointId).pressure_Pa
    console.log(`${pointId} start: arrival ${s.cells.at(-1)!.pressure_Pa} Pa vs target ${arrival} Pa; manifold ${JSON.stringify(s.part.steady.startPorts!()[0]!.state.pressure_Pa)} Pa`)
    expect(Math.abs(s.cells.at(-1)!.pressure_Pa / arrival - 1)).toBeLessThanOrEqual(startTolerance)
  }, 900_000)
  test('FA-01 (OE-15, no slip in a valve): the arrival cell holds the throughput composition, so the link delivers the flowing composition and its gas mass fraction', () => {
    const { n } = rf1, N = rf1.cells.length, inv = rf1.y.subarray((N - 1) * (n.length + 1), (N - 1) * (n.length + 1) + n.length)
    const [cell, into, total] = [inv.reduce((a, b) => a + b, 0), rf1.flows.to.component_mol_per_s.reduce((a, b) => a + b, 0), n.reduce((a, b) => a + b, 0)]
    n.forEach((v, i) => { expect(Math.abs(inv[i]! / cell - v / total)).toBeLessThan(1e-12); expect(Math.abs(rf1.flows.to.component_mol_per_s[i]! / into - v / total)).toBeLessThan(1e-12) })
    const at = rf1.cells[N - 1]!, throughput = mixtureOfState(lineFace, stateAtPT(lineFace, n, at.pressure_Pa, at.temperature_K, false)).gasMassFraction
    const delivered = rf1.part.steady.lawRecords().find(r => r.linkId === 'OP01.S.20HV5001-link')!
    expect(Math.abs(delivered.maxGasMassFraction - throughput)).toBeLessThan(1e-12)
  })
  test('pressure falls along level and rising faces and rises down the Carl-Gustaf riser (head)', () => {
    const p = rf1.cells.map(c => c.pressure_Pa)
    rf1.faces.forEach((face, f) => {
      const dp = p[f + 1]! - p[f]!
      if (face.sinTheta >= 0) expect(dp).toBeLessThan(0)
      else expect(dp).toBeGreaterThan(0)
    })
  })
  test('the slip holdup keeps every cell gassy (0 < α < 1)', () => {
    for (const c of rf1.cells) expect(c.gasVolumeFraction > 0 && c.gasVolumeFraction < 1).toBe(true)
  })
})
