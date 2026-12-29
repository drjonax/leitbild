// Boundary test of kernel/equipment/line.ts: the rf1 grid against the receipt (60 cells, 49 seabed and 10 riser faces,
// sin θ 0.001846722068 on the seabed, volume ≈ #rf1InnerVolume_m3 532 within 0.5 %), OE-14 fluxes and momentum on a
// riser face by hand (Nicklin), OE-16, E-13 and the OE-15 link refusals. Cell states are test doubles. D2-71/D2-72: a
// line cell donates its held split (a D-8-absent phase included), continuously across β = 1e-6, on the S2 table at the
// RC-14 RC-50 arrival cell; a vessel donates its reported phases.
import { createLawMonitor, iecGasFlow, mixtureOfState } from './choke.ts'
import { describe, expect, test } from 'bun:test'
import { lineClosureInputs as closure } from '../../blocks/line-closure-inputs.ts'
import { lineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { loadPropertyTableS2, s2PropertyFace } from '../properties/table-s2/adapter.ts'
import { stateAtPT, type FlashState } from '../properties/uv.ts'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { buildDriftTable, homogeneousFriction } from './drift.ts'
import { cellHeatLoss, endLinkFlow, endLinkFlowEitherWay, faceFlux, faceMomentumDerivative, lineEndLink, lineGeometry, seriesXT, type LineParameters, switchesLaw, undrawnPhases } from './line.ts'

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
  const split = { phases: ['gas', 'oil'] as const, amounts: Float64Array.of(gasMoles, 5), moles: [Float64Array.of(gasMoles, 0), Float64Array.of(0, 5)], iterations: 0 }
  const phases = [
    { phase: 'gas' as const, moles: gasMoles, molarMass_kg_per_mol: 0.02, molarVolume_m3_per_mol: 4e-4, molarEnthalpy_J_per_mol: 1000, massDensity_kg_per_m3: 50 },
    { phase: 'oil' as const, moles: 5, molarMass_kg_per_mol: 0.1, molarVolume_m3_per_mol: 1.25e-4, molarEnthalpy_J_per_mol: -2000, massDensity_kg_per_m3: 800 },
  ]
  return { pressure_Pa, temperature_K: 300, gasVolumeFraction: vg / (vg + vl), iterations: 0, split, phases, held: { split, phases } } // every phase reported: held = reported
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
  const link = lineEndLink(geometry, 'to', 'V', { tag: 'HV', characteristic: 'equal-percentage', flowCoefficientMax_m2: 0.0033, pressureDropRatioFactor_fraction: 0.54 })
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['gas: component 0 at 10 mol per 0.2 kg', () => flux.gas.component_mol_per_s[0], 50 * G],
    ['gas: enthalpy at 1e4 J per 0.2 kg', () => flux.gas.enthalpy_W, 5e4 * G],
    ['liquid: component 1 at 5 mol per 0.5 kg', () => flux.liquid.component_mol_per_s[1], 10 * L],
    ['donors: convective and drift from the upstream cell', () => flux.donor, { convective: 'from', drift: 'from' }],
    ['dW/dt = A[Δp/Δx − ρ̄ g sin θ − τ_HY-2]', () => faceMomentumDerivative(face, geometry, a, b, 1, drift), A * (1e4 / 10 - rho * 9.80665 - homogeneousFriction(0.23022, 4.5e-5, rho, 3.2e-4 * (1 - alphaG) + 1.2e-5 * alphaG, j))],
    ['E-13: a cell without gas space', () => outcome(() => faceFlux(face, geometry, a, state(4.99e6, 0), 1, drift)), 'validity: line-cell-liquid-full at undefined'.split(' at')[0]],
    ['OE-16 submerged: U π D Δx (T − T_sea)', () => cellHeatLoss(geometry, geometry.cells[30]!, 280.15), 90 * Math.PI * 0.23022 * 12454.5 / 50 * 3],
    ['OE-16 above the sea: adiabatic', () => cellHeatLoss(geometry, geometry.cells[0]!, 280.15), 0],
    ['link at zero travel passes nothing', () => endLinkFlow(link, { state: a, face: { propertyAt: () => 1 } as never, donor: 'line-cell' }, b, 0, { tolerance: 1e-9, maxIterations: 30 }).flow.enthalpy_W, 0],
    ['the link pipe: 1/C² sum at full travel', () => link.seriesCoefficient_m2, (0.0033 ** -2 + link.pipeCoefficient_m2 ** -2) ** -0.5],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 9) : expect(run()).toEqual(expected))
})

// A cell that has lost its liquid carries none and goes on (the HY-7 table reads its edge there); one refilled from a wet
// neighbour takes its liquid. Before the clipping the first dry seabed face stopped the run (`outside-table`).
describe('a dry line cell on the seabed', () => {
  const face = geometry.faces.find(f => f.faceClass === 'seabed')!
  const table = buildDriftTable({ innerDiameter_m: rf1.innerDiameter_m, wallRoughness_m: rf1.wallRoughness_m, mean, sines: [face.sinTheta], closure })
  const gasOnly = (pressure_Pa: number): FlashState => {
    const wet = state(pressure_Pa), split = { ...wet.split, phases: ['gas'] as const, amounts: wet.split.amounts.slice(0, 1), moles: wet.split.moles.slice(0, 1) }, phases = wet.phases.slice(0, 1)
    return { ...wet, gasVolumeFraction: 1, split, phases, held: { split, phases } }
  }
  const [dry, wet] = [gasOnly(5e6), state(4.99e6)]
  test.each([['two dry cells', dry, dry, 1], ['dry to wet', dry, wet, 1], ['wet to dry', wet, dry, 1], ['dry to wet, flow back', dry, wet, -1]] as const)('%s: the flows and the momentum are finite, and the gas goes with the flow', (_, a, b, W) => {
    const flux = faceFlux(face, geometry, a, b, W, table)
    expect(Math.sign(flux.gas.component_mol_per_s[0]!)).toBe(Math.sign(W))
    expect(Number.isFinite(flux.liquid.enthalpy_W) && Number.isFinite(faceMomentumDerivative(face, geometry, a, b, W, table))).toBe(true)
  })
  test('two dry cells pass no liquid', () => expect([...faceFlux(face, geometry, dry, dry, 1, table).liquid.component_mol_per_s]).toEqual([0, 0]))
  test('a wet cell upstream gives its liquid to a dry one', () => expect(faceFlux(face, geometry, wet, dry, 1, table).liquid.component_mol_per_s[1]!).toBeGreaterThan(0))
})

describe('D2-71, D2-72: a line cell donates every phase it holds; a vessel its reported phases', () => {
  // The double's cells, each with a D-8-absent aqueous phase of 1e-6 mol of a third component (water): held, not
  // reported. Both liquid lumps then have one composition, so the face's net liquid flow has it too.
  const face = { faceId: 'f', from: 0, length_m: 10, sinTheta: 1, faceClass: 'riser' as const }
  const three = (s: FlashState, aqueous: number): FlashState => {
    const pad = (m: Float64Array) => Float64Array.of(m[0]!, m[1]!, 0)
    const split = { ...s.split, moles: s.split.moles.map(pad) }
    const aq = { phase: 'aqueous' as const, moles: aqueous, molarMass_kg_per_mol: 0.018, molarVolume_m3_per_mol: 1.8e-5, molarEnthalpy_J_per_mol: -3000, massDensity_kg_per_m3: 1000 }
    const held = { split: { phases: [...split.phases, 'aqueous' as const], amounts: Float64Array.of(...split.amounts, aqueous), moles: [...split.moles, Float64Array.of(0, 0, aqueous)], iterations: 0 }, phases: [...s.phases, aq] }
    return { ...s, split, held }
  }
  const [a, b] = [three(state(5e6), 1e-6), three(state(4.99e6), 1e-6)]
  const reported = (s: FlashState): FlashState => ({ ...s, held: { split: s.split, phases: s.phases } })
  const flux = faceFlux(face, geometry, a, b, 1, drift)
  const reportedOnly = faceFlux(face, geometry, reported(a), reported(b), 1, drift)
  const link = lineEndLink(geometry, 'to', 'V', { tag: 'HV', characteristic: 'equal-percentage', flowCoefficientMax_m2: 0.0033, pressureDropRatioFactor_fraction: 0.54 })
  const gmf = (donor: 'line-cell' | 'vessel') => endLinkFlow(link, { state: b, face: { propertyAt: () => 1 } as never, donor }, a, 0, { tolerance: 1e-9, maxIterations: 30 }).gasMassFraction
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['the face carries the D-8-absent aqueous phase at the liquid lump composition (water : oil component = 1e-6 : 5)', () => flux.liquid.component_mol_per_s[2]! / flux.liquid.component_mol_per_s[1]!, 1e-6 / 5],
    ['the reported phases alone (D2-70) carried none of it', () => reportedOnly.liquid.component_mol_per_s[2], 0],
    ['a line-cell end-link draw: gas mass over every held phase', () => gmf('line-cell'), 0.2 / (0.2 + 0.5 + 1.8e-8)],
    ['a vessel draw still leaves the D-8-absent phase out (reported phases only, unchanged)', () => gmf('vessel'), 0.2 / 0.7],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 15) : expect(run()).toEqual(expected))
})

describe('D2-71 on the S2 table: the RC-14 RC-50 arrival cell-60 at t = 33.8 s (wip/rc14-split-diag.md, Proof after D2-70)', () => {
  const components = op01FluidBasis.get('components') as ReadonlyArray<string>
  const lineFace = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
  // Cell-60's composition (scratch rc14-diag) per mole of 4839.49 mol, and its (p, T) on the 2-cycle; cell-59 the same
  // gas with eight times the water at its own (p, T) (aqueous β ≈ 2e-3). The RC-50 route (3900 m), face-59 a riser face.
  const z = [0.006528784045259143, 0.03097944176836784, 0.8475614541322964, 0.07366549284997487, 0.028265105919439548, 0.004087948609325439, 0.0057847595836930145, 0.0013270809030968987, 0.0011390924069473601, 0.00034849145308535833, 0.000023218419934898382, 0.0000028229056815142, 4.0258903907433234e-7, 1.371502892143933e-7, 4.0584255013407976e-8, 8.529861263282369e-9, 1.731123901959254e-10, 0.00028571713674484695, 0, 0, 0, 0]
  const water = components.indexOf('water')
  const moles = (m: number) => Float64Array.from(z, (v, i) => v * 4839.492671340165 * (i === water ? m : 1))
  const cell60 = (m: number) => stateAtPT(lineFace, moles(m), 4674822.995762825, 281.07346640111984, false)
  const cell59 = stateAtPT(lineFace, moles(8), 4681373.595723918, 280.72714787071686, false)
  const rc50 = lineGeometry({ ...rf1, routeLength_m: 3900 }, lineClosureInputs.cells, lineClosureInputs)
  const face59 = rc50.faces[58]!
  // The water multiplier at which cell-60's aqueous phase crosses D-8's absent threshold (held but not reported below).
  const [lo, hi] = (() => {
    let [l, h] = [0.99, 1.01]
    for (let k = 0; k < 60; k++) { const m = (l + h) / 2; const s = cell60(m); if (s.phases.length < s.held.phases.length) l = m; else h = m }
    return [l, h]
  })()
  /** Face-59's component and enthalpy rows and its momentum row at W = 12 kg/s (donors: convective and drift from cell-59). */
  const rows = (b: FlashState) => { const f = faceFlux(face59, rc50, cell59, b, 12, drift); return { water: f.gas.component_mol_per_s[water]! + f.liquid.component_mol_per_s[water]!, H: f.gas.enthalpy_W + f.liquid.enthalpy_W, dW: faceMomentumDerivative(face59, rc50, cell59, b, 12, drift), donor: f.donor } }
  const change = (m1: number, m2: number, as: (s: FlashState) => FlashState = s => s) => { const [r1, r2] = [rows(as(cell60(m1))), rows(as(cell60(m2)))]; return { water: Math.abs(r2.water - r1.water) / Math.abs(r1.water), H: Math.abs(r2.H - r1.H) / Math.abs(r1.H), dW: Math.abs(r2.dW - r1.dW) / Math.abs(r1.dW) } }
  const slope = change(lo - 2e-4, lo - 1e-4) // the smooth change over 1e-4 of cell-60's water, below the threshold
  test('the fixture: across the straddle cell-60 reports gas+oil, then gas+oil+aqueous, and holds all three on both sides; donors from cell-59', () => {
    expect([cell60(lo).phases.map(p => p.phase), cell60(hi).phases.map(p => p.phase)]).toEqual([['gas', 'oil'], ['gas', 'oil', 'aqueous']])
    expect([cell60(lo).held.phases.map(p => p.phase), cell60(hi).held.phases.map(p => p.phase)]).toEqual([['gas', 'oil', 'aqueous'], ['gas', 'oil', 'aqueous']])
    expect(rows(cell60(lo)).donor).toEqual({ convective: 'from', drift: 'from' })
    expect(slope.water > 1e-3 && slope.H > 1e-4).toBe(true)
  })
  test('continuity: across β = 1e-6 (one ulp of water) face-59\'s rows change by round-off, under 1e-9 of the smooth change over 1e-4', () => {
    const across = change(lo, hi)
    expect(across.water).toBeLessThan(1e-9 * slope.water)
    expect(across.H).toBeLessThan(1e-9 * slope.H)
    expect(across.dW).toBeLessThan(1e-9)
  })
  test('the reported phases alone (D2-70) stepped there: the water row by 10 %, the enthalpy row by 1 %', () => {
    const old = change(lo, hi, s => ({ ...s, held: { split: s.split, phases: s.phases } }))
    expect(old.water).toBeGreaterThan(0.09)
    expect(old.H).toBeGreaterThan(0.009)
  })
  test('moles conserved: the held split sums to N (1e-12), and the arrival end-link draw (HEM) of a cell holding a D-8-absent phase delivers N\'s composition at the whole inventory\'s H/mass (SD-01: the start\'s draw)', () => {
    const N = moles(lo - 1e-4), at = stateAtPT(lineFace, N, 4674822.995762825, 281.07346640111984, false), n = N.reduce((s, v) => s + v, 0)
    expect(at.phases.length).toBeLessThan(at.held.phases.length)
    N.forEach((v, i) => expect(Math.abs(at.held.split.moles.reduce((s, m) => s + m[i]!, 0) - v)).toBeLessThanOrEqual(1e-12 * Math.max(v, 1)))
    const link = lineEndLink(rc50, 'to', 'V', { tag: 'HV', characteristic: 'equal-percentage', flowCoefficientMax_m2: 0.0033, pressureDropRatioFactor_fraction: 0.54 })
    const { flow } = endLinkFlow(link, { state: at, face: lineFace, donor: 'line-cell' }, { pressure_Pa: 4.43e6 } as FlashState, 0.5, { tolerance: 1e-12, maxIterations: 40 }, () => 'hy4-hem-subcritical')
    const M = molarMassesAtPin(), mass = N.reduce((s, v, i) => s + v * M[i]!, 0)
    const drawn = flow.component_mol_per_s.reduce((s, v) => s + v, 0), W = flow.component_mol_per_s.reduce((s, v, i) => s + v * M[i]!, 0)
    N.forEach((v, i) => expect(Math.abs(flow.component_mol_per_s[i]! / drawn - v / n)).toBeLessThanOrEqual(1e-12 * v / n))
    expect(Math.abs(flow.enthalpy_W / W - at.H_J / mass)).toBeLessThanOrEqual(1e-12 * Math.abs(at.H_J / mass))
  })
})

describe('CR-39, *Series links*, rule 3: which end link switches law', () => {
  const valve = { characteristic: 'quick-opening', flowCoefficientMax_m2: 0.29 }
  test.each([['13XV0010, no x_T: HEM at every gas mass fraction', undefined, false, 0], ['a choke with x_T: HY-4 switches', 0.54, true, 1]] as const)('%s', (_, xT, switches, crossings) => {
    const link = lineEndLink(geometry, 'from', 'V', { tag: 'L', ...valve, pressureDropRatioFactor_fraction: xT })
    expect(switchesLaw(link)).toBe(switches)
    const monitor = createLawMonitor()
    monitor.record('L', 0.6, 1, switchesLaw(link)); monitor.record('L', 0.86, 2, switchesLaw(link))
    expect(monitor.report()[0]).toMatchObject({ minGasMassFraction: 0.6, maxGasMassFraction: 0.86, flagged: switches })
    expect(monitor.report()[0]!.crossings).toHaveLength(crossings)
  })
})

describe('CR-39, *Series links*, rule 3: the throat of a link without x_T is at most the line bore', () => {
  const components = op01FluidBasis.get('components') as ReadonlyArray<string>, face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.CG.production-manifold')
  const N = Float64Array.from(components, c => ({ methane: 0.8, propane: 0.1, 'n-pentane': 0.09, water: 0.01 })[c] ?? 0), settings = { tolerance: 1e-12, maxIterations: 40 }
  const a = stateAtPT(face, N, 5.2e6, 290, false), b = { pressure_Pa: 5.1e6 } as FlashState
  const flow = (C: number, xT?: number) => endLinkFlow(lineEndLink(geometry, 'from', 'V', { tag: 'L', characteristic: 'quick-opening', flowCoefficientMax_m2: C, pressureDropRatioFactor_fraction: xT }), { state: a, face, donor: 'vessel' }, b, 1, settings, () => 'hy4-hem-subcritical').flow.enthalpy_W
  const throat = (C: number) => (C ** -2 + lineEndLink(geometry, 'from', 'V', { tag: 'L', characteristic: 'linear', flowCoefficientMax_m2: C }).pipeCoefficient_m2 ** -2) ** -0.5 / Math.SQRT2
  test('13XV0010 fully open (C = 0.29 m2): the bore, not C/√2; a link with x_T keeps C/√2', () => {
    expect(throat(0.29)).toBeGreaterThan(geometry.area_m2)
    expect(flow(0.29) / flow(0.29, 0.54)).toBeCloseTo(geometry.area_m2 / throat(0.29), 12)
  })
  test('a throat smaller than the bore is C/√2', () => expect(flow(0.02)).toBe(flow(0.02, 0.54)))
})

describe('CR-39, *Series links*, rules 1 and 4: the gas form of a choke with elements in series', () => {
  // receipt hy4-runtime-s2, seriesXT: the choke's C 0.0033 and x_T 0.54 with none, two and four full-bore valves (0.29) upstream
  test.each([[0, 0.54], [2, 0.5400728788470375], [4, 0.5401457396246243]])('x_T with %d full-bore valves upstream', (n, expected) => {
    const Cu = n === 0 ? Infinity : 0.29 / Math.sqrt(n)
    expect(seriesXT(0.54, 0.0033, (0.0033 ** -2 + Cu ** -2) ** -0.5, Cu)).toBeCloseTo(expected, 14)
  })

  const components = op01FluidBasis.get('components') as ReadonlyArray<string>, face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
  const settings = { tolerance: 1e-12, maxIterations: 40 }, link = lineEndLink(geometry, 'to', 'V', { tag: 'HV', characteristic: 'equal-percentage', flowCoefficientMax_m2: 0.0033, pressureDropRatioFactor_fraction: 0.54 })
  const flow = (pentane: number, p2: number, donor: 'line-cell' | 'vessel' = 'line-cell', branch?: 'hy4-hem-subcritical') => {
    const a = stateAtPT(face, Float64Array.from(components, c => ({ methane: 1 - pentane, 'n-pentane': pentane })[c] ?? 0), 5.2e6, 290, false)
    const r = endLinkFlow(link, { state: a, face, donor }, { pressure_Pa: p2 } as FlashState, 1, settings, () => branch)
    return { ...r, kg_per_s: r.flow.enthalpy_W / mixtureOfState(face, a).enthalpy_J_per_kg, a }
  }
  test('dry gas takes the IEC gas form on the link\'s C and x_T', () => {
    const r = flow(0, 5e6), { a } = r, C = link.seriesCoefficient_m2
    expect(r.gasMassFraction).toBe(1)
    const xT = seriesXT(0.54, 0.0033, C, link.pipeCoefficient_m2)
    expect(r.kg_per_s / iecGasFlow(C, xT, face.gasGammaAt(5.2e6, 290).gamma, 5.2e6, mixtureOfState(face, a).density_kg_per_m3, 0.2 / 5.2)).toBeCloseTo(1, 10)
  })
  test('the choke is choked at the HEM critical ratio, below F_γ x_T', () => expect(flow(0, 2.6e6).kg_per_s / flow(0, 2.75e6).kg_per_s).toBeCloseTo(1, 7))
  test('no step at either end of the blend band', () => {
    // the pentane share at which the gas mass fraction is `at`
    const share = (at: number) => { let [lo, hi] = [0.05, 0.4]; for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (flow(m, 4e6).gasMassFraction > at) lo = m; else hi = m } return (lo + hi) / 2 }
    for (const at of [0.8, 0.9]) { const x = share(at); expect(flow(x - 1e-7, 4e6).kg_per_s / flow(x + 1e-7, 4e6).kg_per_s).toBeCloseTo(1, 5) }
    const mid = share(0.85), full = flow(mid, 4e6).kg_per_s, hem = flow(mid, 4e6, 'line-cell', 'hy4-hem-subcritical').kg_per_s
    expect(full).not.toBe(hem)
    expect(Math.abs(full / hem - 1)).toBeLessThan(0.1)
  })
})

describe('a phase of a vessel at the D-8 threshold', () => {
  const components = op01FluidBasis.get('components') as ReadonlyArray<string>, face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
  const settings = { tolerance: 1e-13, maxIterations: 40 }, link = lineEndLink(geometry, 'from', 'V', { tag: 'L', characteristic: 'quick-opening', flowCoefficientMax_m2: 0.29 })
  const at = (pentane: number) => stateAtPT(face, Float64Array.from(components, c => ({ methane: 1 - pentane, 'n-pentane': pentane })[c] ?? 0), 5e6, 290, false)
  let [lo, hi] = [0, 0.4]
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (at(m).phases.some(p => p.phase === 'oil')) hi = m; else lo = m }
  const flow = (pentane: number, undrawn?: ReadonlyArray<'oil'>) => endLinkFlow(link, { state: at(pentane), face, donor: 'vessel', undrawn }, { pressure_Pa: 5e6 - 125 } as FlashState, 1, settings).flow
  test('held out of the draw through a step, the flow has no jump there; chosen at each iterate, it has', () => {
    const step = (undrawn?: ReadonlyArray<'oil'>) => Math.abs(flow(hi, undrawn).component_mol_per_s[components.indexOf('n-pentane')]! / flow(lo, undrawn).component_mol_per_s[components.indexOf('n-pentane')]! - 1)
    expect(undrawnPhases(at(lo))).toContain('oil'); expect(undrawnPhases(at(hi))).not.toContain('oil')
    expect(step(['oil'])).toBeLessThan(1e-9)
    expect(step()).toBeGreaterThan(1e-7)
  })
})

describe('the blend: the two streams of an end link near zero difference', () => {
  const components = op01FluidBasis.get('components') as ReadonlyArray<string>, face = s2PropertyFace(loadPropertyTableS2(), components, 'OP01.C.rf1-multiphase-pipeline')
  const settings = { tolerance: 1e-12, maxIterations: 40 }, link = lineEndLink(geometry, 'from', 'V', { tag: 'L', characteristic: 'quick-opening', flowCoefficientMax_m2: 0.29 })
  const side = (p: number, wet: boolean) => ({ state: stateAtPT(face, Float64Array.from(components, c => ({ methane: 0.9, 'n-pentane': wet ? 0.1 : 0 })[c] ?? 0), p, 290, false), face, donor: 'vessel' as const })
  let blend_Pa: number | undefined
  const at = (d: number) => endLinkFlowEitherWay(link, side(5e6 + d, true), side(5e6, false), 1, settings, undefined, Infinity, blend_Pa).flow
  const pentane = components.indexOf('n-pentane')
  test('it meets the one-way law at ±width, and has one slope at zero where the law has two', () => {
    const slope = (h: number) => (at(h).enthalpy_W - at(0).enthalpy_W) / h
    const [plain, plainWidth] = [slope(0.01) / slope(-0.01), at(100).enthalpy_W]
    blend_Pa = 100
    expect(at(100 - 1e-6).enthalpy_W / plainWidth).toBeCloseTo(1, 6)
    expect(Math.abs(plain - 1)).toBeGreaterThan(0.05)
    expect(slope(0.01) / slope(-0.01)).toBeCloseTo(1, 3)
    // the dry side holds no pentane, so none comes from it, whichever way the net flow goes
    expect(at(-50).component_mol_per_s[pentane]!).toBeGreaterThan(0)
  })
})
