// The line's start march (init-f2 row, Q61) at its boundary: createLineF2 at rf1 on the S2 table with hand line
// parameters (the rf1 profile, and a 100 km seabed run). Checks: every face carries the march's rate W; pressure falls
// along every face that is level or rising and rises down the Carl-Gustaf riser (head); on a long submerged run the
// fluid temperature approaches the sea temperature. The row scales are a test double (the march does not read them).
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { lineGeometry, type LineParameters } from '../equipment/line.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { stateAtPT } from '../properties/uv.ts'
import { faceOf, fieldStream, heatCapacityFlow, molesOf } from './subsystem-f2.ts'
import { lineStartTolerance } from './line-start.ts'
import { createLineF2 } from './subsystem-f2-line.ts'

const table = loadPropertyTableS2()
const departure = fieldStream('cg-manifold-outlet', 'rf1'), slugCatcher = fieldStream('20VA005-gas', 'rf1')
const n = molesOf(departure.massFlow_kg_per_s, departure.moleFraction_mol_per_mol)
const lineFace = faceOf(table, 'OP01.C.rf1-multiphase-pipeline'), fromFace = faceOf(table, 'OP01.CG.production-manifold')
// The integrator's row scales at the point (plan-RC-47 Settings) for the line's own throughput.
const scales = { inflow_mol_per_s: n.reduce((a, b) => a + b, 0), heatCapacity_W_per_K: heatCapacityFlow(lineFace, stateAtPT(lineFace, n, departure.pressure_Pa, departure.temperature_K, false), departure.massFlow_kg_per_s) }
const flash = { tolerance: 1e-14, maxIterations: 30 }
const hand = (routeLength_m: number): LineParameters => ({
  itemId: 'OP01.C.rf1-multiphase-pipeline', routeLength_m, innerDiameter_m: 0.23022, wallRoughness_m: 4.5e-5, overallHeatTransferCoefficient_W_per_m2_K: 90, seaTemperature_K: 280.6,
  fromEndWaterDepth_m: 108, toEndWaterDepth_m: 85, risers: [{ end: 'from', riserType: 'rigid-jacket', topsidesElevation_m: 30 }, { end: 'to', riserType: 'rigid-jacket', topsidesElevation_m: 30 }], spoolLength_m: { from: 20, to: 50 },
})
const marched = (line: LineParameters) => {
  const part = createLineF2({ itemId: 'L', from: { plantId: 'cg', portId: 'prod-out' }, to: { plantId: 's', portId: 'inlet' }, line, cells: closure.cells,
    volumes: { from: 'OP01.CG.production-manifold', to: 'OP01.S.20VA005' }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' } },
  { table, pointId: 'rf1', flash, scales })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y)
  const record = part.steady.startRecord!() as { cells: ReadonlyArray<{ pressure_Pa: number; temperature_K: number; gasVolumeFraction: number }> }
  return { part, y, record, faces: lineGeometry(line, closure.cells, closure).faces }
}

/** The forward march's record on `line` (kept when the consistent start after it refuses). */
const marchOnly = (line: LineParameters) => {
  const part = createLineF2({ itemId: 'L', from: { plantId: 'cg', portId: 'prod-out' }, to: { plantId: 's', portId: 'inlet' }, line, cells: closure.cells,
    volumes: { from: 'OP01.CG.production-manifold', to: 'OP01.S.20VA005' }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' } }, { table, pointId: 'rf1', flash, scales })
  try { part.steady.startGuess('rf1', new Float64Array(part.size)) } catch { /* the consistent start's own outcome is not this test's */ }
  return (part.steady.startRecord!() as { marchCells: ReadonlyArray<{ temperature_K: number }> }).marchCells
}

describe('line start march', () => {
  const rf1 = marched(hand(12454.5))
  test('the start is steady under the laws as built: every scaled row of dy/dt at the start within the start tolerance', () => {
    const dy = new Float64Array(rf1.part.size)
    const manifold = stateAtPT(fromFace, n, departure.pressure_Pa, departure.temperature_K, false)
    const flows = rf1.part.derivative(0, rf1.y, { from: { plantId: 'cg', portId: 'prod-out', volumeId: 'm', state: manifold }, to: { plantId: 's', portId: 'inlet', volumeId: 's', state: { pressure_Pa: slugCatcher.pressure_Pa } as never } }, dy)
    const scale = rf1.part.steady.scale(), worst = new Map<string, number>()
    dy.forEach((v, i) => { const kind = String(rf1.part.steady.rowOwner(i)).replace(/.*\./, '').replace(/\[\d+\]/, ''); worst.set(kind, Math.max(worst.get(kind) ?? 0, Math.abs(v) / scale[i]!)) })
    console.log('start: worst scaled row per kind', JSON.stringify(Object.fromEntries(worst)))
    console.log('start: worst rows', [...dy.keys()].sort((i, j) => Math.abs(dy[j]!) / scale[j]! - Math.abs(dy[i]!) / scale[i]!).slice(0, 6).map(i => `${rf1.part.steady.rowOwner(i)} ${(dy[i]! / scale[i]!).toExponential(2)}`).join(' | '))
    for (const [, v] of worst) expect(v).toBeLessThanOrEqual(lineStartTolerance)
    expect(Math.abs(flows.to.component_mol_per_s.reduce((a, b) => a + b, 0) / scales.inflow_mol_per_s - 1)).toBeLessThan(1e-9)
  })
  test('pressure falls along level and rising faces and rises down the Carl-Gustaf riser (head)', () => {
    const p = rf1.record.cells.map(c => c.pressure_Pa)
    rf1.faces.forEach((face, f) => {
      const dp = p[f + 1]! - p[f]!
      if (face.sinTheta >= 0) expect(dp).toBeLessThan(0)
      else expect(dp).toBeGreaterThan(0)
    })
  })
  test('the slip holdup keeps every cell inside the HY-7 table and gassy (0 < α < 1)', () => {
    for (const c of rf1.record.cells) expect(c.gasVolumeFraction > 0 && c.gasVolumeFraction < 1).toBe(true)
  })
  test('on a 100 km submerged run the temperature approaches the sea temperature', () => {
    // The forward march (the start's first guess) on the long run; its consistent start is reported separately.
    const long = marchOnly(hand(100000)).map(c => c.temperature_K - 280.6)
    const seabed = long.slice(closure.cells.spoolCarlGustaf + closure.cells.riserCarlGustaf, -(closure.cells.riserSilvia + closure.cells.spoolSilvia))
    expect(Math.abs(seabed.at(-1)!)).toBeLessThan(Math.abs(seabed[0]!))
    expect(Math.abs(seabed.at(-1)!)).toBeLessThan(1)
  })
})
