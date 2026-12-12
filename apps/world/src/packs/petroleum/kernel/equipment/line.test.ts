// Boundary test of kernel/equipment/line.ts: the rf1 grid against the receipt (60 cells, 49 seabed and 10 riser faces,
// sin θ 0.001846722068 on the seabed, volume ≈ #rf1InnerVolume_m3 532 within 0.5 %), OE-14 fluxes and momentum on a
// riser face by hand (Nicklin), OE-16, E-13 and the OE-15 link refusals. Cell states are test doubles.
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import type { FlashState } from '../properties/uv.ts'
import { buildDriftTable, homogeneousFriction } from './drift.ts'
import { cellHeatLoss, endLinkFlow, faceFlux, faceMomentumDerivative, lineEndLink, lineGeometry, type LineParameters } from './line.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':').slice(0, 2).join(':') } }
const rf1: LineParameters = {
  itemId: 'L', routeLength_m: 12454.5, innerDiameter_m: 0.23022, wallRoughness_m: 4.5e-5, overallHeatTransferCoefficient_W_per_m2_K: 90, seaTemperature_K: 277.15,
  fromEndWaterDepth_m: 108, toEndWaterDepth_m: 85, risers: [{ end: 'from', riserType: 'rigid-jacket', topsidesElevation_m: 30 }, { end: 'to', riserType: 'rigid-jacket', topsidesElevation_m: 30 }], spoolLength_m: { from: 20, to: 50 },
}
const geometry = lineGeometry(rf1, closure.cells, closure)
const mean = { gasDensity_kg_per_m3: 45.5, liquidDensity_kg_per_m3: 680.7, gasViscosity_Pa_s: 1.2e-5, liquidViscosity_Pa_s: 3.2e-4 }
const drift = buildDriftTable({ innerDiameter_m: rf1.innerDiameter_m, wallRoughness_m: rf1.wallRoughness_m, mean, sines: [], closure })

/** Two phases, two components: gas 10 mol of component 0 (ρ 50), oil 5 mol of component 1 (ρ 800). */
const state = (pressure_Pa: number, gasMoles = 10): FlashState => {
  const [vg, vl] = [gasMoles * 4e-4, 5 * 1.25e-4]
  return {
    pressure_Pa, temperature_K: 300, gasVolumeFraction: vg / (vg + vl), iterations: 0,
    split: { phases: ['gas', 'oil'], amounts: Float64Array.of(gasMoles, 5), moles: [Float64Array.of(gasMoles, 0), Float64Array.of(0, 5)], iterations: 0 },
    phases: [
      { phase: 'gas', moles: gasMoles, molarMass_kg_per_mol: 0.02, molarVolume_m3_per_mol: 4e-4, molarEnthalpy_J_per_mol: 1000, massDensity_kg_per_m3: 50 },
      { phase: 'oil', moles: 5, molarMass_kg_per_mol: 0.1, molarVolume_m3_per_mol: 1.25e-4, molarEnthalpy_J_per_mol: -2000, massDensity_kg_per_m3: 800 },
    ],
  } as FlashState
}

describe('rf1 grid (receipt:cdr-slip-closure-s2 grid)', () => {
  const volume = geometry.cells.reduce((sum, c) => sum + c.volume_m3, 0)
  const cases: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['60 cells, 59 faces', [geometry.cells.length, geometry.faces.length], [60, 59]],
    ['49 seabed faces, 10 riser faces', [geometry.faces.filter(f => f.faceClass === 'seabed').length, geometry.faces.filter(f => f.faceClass === 'riser').length], [49, 10]],
    ['seabed sin θ = 23/12454.5', geometry.faces[10]!.sinTheta.toFixed(12), (0.001846722068).toFixed(12)],
    ['volume within 0.5 % of 532 m3', Math.abs(volume / 532 - 1) < 0.005, true],
    ['the spool cells are above the sea, the seabed below', [geometry.cells[0]!.submerged, geometry.cells[30]!.submerged], [false, true]],
  ]
  test.each(cases)('%s', (_, got, expected) => expect(got).toEqual(expected))
})

describe('OE-14 on a riser face (Nicklin), OE-16, E-13, OE-15', () => {
  const face = { faceId: 'f', from: 0, length_m: 10, sinTheta: 1, faceClass: 'riser' as const }
  const [a, b] = [state(5e6), state(4.99e6)]
  const A = geometry.area_m2
  const alphaG = 4e-3 / 4.625e-3
  const rho = 0.7 / 4.625e-3
  const j = 1 / (A * rho)
  const s = (0.2 * j + 0.35 * Math.sqrt(9.80665 * 0.23022)) / (1 - alphaG)
  const J = alphaG * (1 - alphaG) * s
  const [G, L] = [A * 50 * (alphaG * j + J), A * 800 * ((1 - alphaG) * j - J)]
  const flux = faceFlux(face, geometry, a, b, 1, drift)
  const link = lineEndLink(geometry, 'to', 'V', { tag: 'HV', characteristic: 'equal-percentage', flowCoefficientMax_m2: 0.0033, pressureDropRatioFactor_fraction: 0.54 }, 0.45)
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['gas: component 0 at 10 mol per 0.2 kg', () => flux.gas.component_mol_per_s[0], 50 * G],
    ['gas: enthalpy at 1e4 J per 0.2 kg', () => flux.gas.enthalpy_W, 5e4 * G],
    ['liquid: component 1 at 5 mol per 0.5 kg', () => flux.liquid.component_mol_per_s[1], 10 * L],
    ['donors: convective and drift from the upstream cell', () => flux.donor, { convective: 'from', drift: 'from' }],
    ['dW/dt = A[Δp/Δx − ρ̄ g sin θ − τ_HY-2]', () => faceMomentumDerivative(face, geometry, a, b, 1, drift), A * (1e4 / 10 - rho * 9.80665 - homogeneousFriction(0.23022, 4.5e-5, rho, 3.2e-4 * (1 - alphaG) + 1.2e-5 * alphaG, j))],
    ['a face valve travel raises (E-2, RC-53)', () => outcome(() => faceMomentumDerivative(face, geometry, a, b, 1, drift, 1)), 'unsupported: E-2 at the face valve of f is built in case-RC-53'],
    ['E-13: a cell without gas space', () => outcome(() => faceFlux(face, geometry, a, state(4.99e6, 0), 1, drift)), 'validity: line-cell-liquid-full at undefined'.split(' at')[0]],
    ['OE-16 submerged: U π D Δx (T − T_sea)', () => cellHeatLoss(geometry, geometry.cells[30]!, 280.15), 90 * Math.PI * 0.23022 * 12454.5 / 50 * 3],
    ['OE-16 above the sea: adiabatic', () => cellHeatLoss(geometry, geometry.cells[0]!, 280.15), 0],
    ['link at zero travel passes nothing', () => endLinkFlow(link, { state: a, face: { propertyAt: () => 1 } as never }, b, 0, { tolerance: 1e-9, maxIterations: 30 }).flow.enthalpy_W, 0],
    ['the gas form on a valve-and-pipe link raises', () => outcome(() => endLinkFlow(link, { state: state(5e6, 400), face: { propertyAt: () => 1 } as never }, b, 0.5, { tolerance: 1e-9, maxIterations: 30 })), 'unsupported: the gas form on HV at gas mass fraction 0.9411764705882353 is built in CR-39 (x_T of a link series)'],
    ['D2-31: outside the start integration (no held branch) the same crossing still raises', () => outcome(() => endLinkFlow(link, { state: state(5e6, 400), face: { propertyAt: () => 1 } as never }, b, 0.5, { tolerance: 1e-9, maxIterations: 30 }, () => undefined)), 'unsupported: the gas form on HV at gas mass fraction 0.9411764705882353 is built in CR-39 (x_T of a link series)'],
    ['the link pipe: 1/C² sum at full travel', () => link.seriesCoefficient_m2, (0.0033 ** -2 + link.pipeCoefficient_m2 ** -2) ** -0.5],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 9) : expect(run()).toEqual(expected))
})
