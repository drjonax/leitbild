// The interfield line as the connection subsystem of an F2 field (NUM, case-RC-47 join). N pipe-cell inventories,
// one W_f state per face (OE-14), the arrival valve 20HV5001's travel (the end link it sits in belongs to the line);
// the departing ESD valve is open and carries no state. Per right-hand side: the cells' UV solves, the face fluxes and
// momentum (equipment/line.ts, HY-7 by drift.ts), OE-16 heat loss, and the two OE-15 end links against the live port
// volumes the field passes in: what the line returns is the flow into each platform, never a pressure or a rate set
// at a platform edge. The (a) drift table is built once, at the point. The end links search no HEM critical ratio at
// init (D2-21): hemFlow tests subcriticality at the throat state it reads, so no state past the link's drop is read.
import { lineClosureInputs, type LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { one } from '../../blocks/reader.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { chokeTravelDerivative, createLawMonitor, createStartBranches } from '../equipment/choke.ts'
import { bracketedRoot, buildDriftTable, driftAtFace, type DriftTable } from '../equipment/drift.ts'
import { cellHeatLoss, endLinkFlow, faceFlux, faceMomentumDerivative, lineEndLink, lineGeometry, type EndLink, type LineParameters } from '../equipment/line.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../inventory/f2-types.ts'
import { f2InventoryStart, f2InventoryView } from '../inventory/inventory-f2.ts'
import { stateAtPT } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import type { ConnectionSubsystem, PortConnection } from './field.ts'
import { consistentLineStart } from './line-start.ts'
import { components, faceOf, fieldStream, heatCapacityFlow, massOf, molesOf, negate, openingRoot, travelStops, travelValve, type F2Context, type F2Steady, type PatternBlock, type Segment } from './subsystem-f2.ts'

export type F2Connection = ConnectionSubsystem & { readonly steady: F2Steady }
type Row = Readonly<Record<string, unknown>>

/** The line between `from` (the departing ESD valve's manifold) and `to` (20HV5001 into the slug catcher). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const createLineF2 = (config: {
  readonly itemId: string; readonly from: PortConnection['from']; readonly to: PortConnection['to']; readonly line: LineParameters; readonly cells: LineClosureInputs['cells']
  readonly volumes: { readonly from: string; readonly to: string }; readonly segments: { readonly from: Segment; readonly line: Segment; readonly to: Segment }
}, context: F2Context): F2Connection => {
  const { table, pointId, flash, scales } = context, { line, volumes, segments } = config
  const nc = components().length
  const geometry = lineGeometry(line, config.cells, lineClosureInputs)
  const lineFace = faceOf(table, line.itemId), fromFace = faceOf(table, volumes.from)
  const layout = f2StateLayout(geometry.cells.map(c => ({ volumeId: c.cellId, kind: 'pipe-cell' as const, nc, volume_m3: c.volume_m3 })), geometry.faces.map(f => f.faceId), [{ valveTag: 'OP01.S.20HV5001', positioner: false }])
  const N = geometry.cells.length, hv = layout.valves[0]!.offset
  const departure = fieldStream('cg-manifold-outlet', pointId), arrival = fieldStream('line-arrival', pointId), slugCatcher = fieldStream('20VA005-gas', pointId)
  // The (a) table at the line's mean state: mean of departure and slug-catcher pressures at the sea temperature, on the
  // line's face (plan-RC-47 Line). The liquid lump: oil and aqueous by volume.
  const mean = stateAtPT(lineFace, Float64Array.from(arrival.moleFraction_mol_per_mol), (departure.pressure_Pa + slugCatcher.pressure_Pa) / 2, line.seaTemperature_K, false)
  const phase = (name: 'gas' | 'oil' | 'aqueous') => mean.phases.find(p => p.phase === name)
  const mu = (name: 'gas' | 'oil' | 'aqueous') => lineFace.propertyAt(name, 'viscosity_Pa_s', mean.pressure_Pa, mean.temperature_K)
  const liquids = (['oil', 'aqueous'] as const).flatMap(name => (phase(name) === undefined ? [] : [{ name, v: phase(name)!.moles * phase(name)!.molarVolume_m3_per_mol, m: phase(name)!.moles * phase(name)!.molarMass_kg_per_mol }]))
  const liquidVolume = liquids.reduce((s, l) => s + l.v, 0)
  const gas = phase('gas') ?? (() => { throw new Error(`unsupported: no gas at the line's mean state at ${pointId}`) })()
  const drift: DriftTable = buildDriftTable({
    innerDiameter_m: line.innerDiameter_m, wallRoughness_m: line.wallRoughness_m, closure: lineClosureInputs,
    sines: [...new Set(geometry.faces.filter(f => f.faceClass === 'seabed').map(f => f.sinTheta))],
    mean: { gasDensity_kg_per_m3: gas.massDensity_kg_per_m3, gasViscosity_Pa_s: mu('gas'), liquidDensity_kg_per_m3: liquids.reduce((s, l) => s + l.m, 0) / liquidVolume, liquidViscosity_Pa_s: liquids.reduce((s, l) => s + mu(l.name) * l.v, 0) / liquidVolume },
  })
  const searchedTo = 1 // xbuild:literal numerical: the whole drop range x < 1; hemFlow's rise test decides subcriticality (D2-21)
  const esdv = one(op01CgTreesChokes.get('valves') as ReadonlyArray<Row>, v => v.service === 'departing-esdv', 'op01-cg-trees-chokes#valves[service=departing-esdv]')
  const hvRow = one(op01SHubInlet.get('valves') as ReadonlyArray<Row>, v => v.tag === 'OP01.S.20HV5001', 'op01-s-hub-inlet#valves[tag=OP01.S.20HV5001]')
  const valveOf = (tag: string, row: Row) => ({ tag, characteristic: String(row.characteristic), flowCoefficientMax_m2: row.flowCoefficientMax_m2 as number, pressureDropRatioFactor_fraction: row.pressureDropRatioFactor_fraction as number | undefined })
  const links: Readonly<Record<'from' | 'to', EndLink>> = {
    from: lineEndLink(geometry, 'from', volumes.from, valveOf(`OP01.CG.${String(esdv.tag)}`, esdv), searchedTo),
    to: lineEndLink(geometry, 'to', volumes.to, valveOf('OP01.S.20HV5001', hvRow), searchedTo),
  }
  const hvTravel = travelValve('OP01.S.20HV5001', hvRow), monitor = createLawMonitor(), branches = createStartBranches()
  const target = arrival.pressure_Pa
  let views: F2InventoryView[] = [], guesses = geometry.cells.map(() => ({ pressure_Pa: NaN, temperature_K: NaN }))
  let demand = NaN, donors = new Int8Array(2 * geometry.faces.length), scans = 0, y0 = new Float64Array(layout.size)
  let last: { from: InventoryFlow; to: InventoryFlow; fromState: F2InventoryView['state'] | undefined; gmf: [number, number]; loss: number } = { from: emptyFlow(nc), to: emptyFlow(nc), fromState: undefined, gmf: [NaN, NaN], loss: 0 }
  const evaluate = (y: Float64Array) => {
    views = layout.inventories.map((inv, k) => f2InventoryView(inv, y, lineFace, guesses[k]!, flash))
    guesses = views.map(v => ({ pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K }))
  }
  const derivative: ConnectionSubsystem['derivative'] = (_, y, ends, dy) => {
    evaluate(y)
    const into: InventoryFlow[][] = views.map(() => [])
    geometry.faces.forEach((face, f) => {
      const [a, b] = [views[f]!.state, views[f + 1]!.state], W = y[layout.faces[f]!.offset]!
      const flux = faceFlux(face, geometry, a, b, W, drift)
      for (const part of [flux.gas, flux.liquid]) { into[f + 1]!.push(part); into[f]!.push(negate(part)) }
      donors[2 * f] = flux.donor.convective === 'from' ? 1 : -1
      donors[2 * f + 1] = flux.donor.drift === 'from' ? 1 : -1
      dy[layout.faces[f]!.offset] = faceMomentumDerivative(face, geometry, a, b, W, drift)
    })
    let loss = 0
    geometry.cells.forEach((cell, k) => { const q = cellHeatLoss(geometry, cell, views[k]!.state.temperature_K); loss += q; into[k]!.push({ component_mol_per_s: new Float64Array(nc), enthalpy_W: -q }) })
    const head = endLinkFlow(links.from, { state: ends.from.state, face: fromFace }, views[0]!.state, 1, flash, gmf => branches.branchOf(`${links.from.valveTag}-link`, gmf))
    const tail = endLinkFlow(links.to, { state: views[N - 1]!.state, face: lineFace }, ends.to.state, y[hv]!, flash, gmf => branches.branchOf(`${links.to.valveTag}-link`, gmf))
    into[0]!.push(head.flow)
    into[N - 1]!.push(negate(tail.flow))
    layout.inventories.forEach((inv, k) => f2InventoryDerivative(inv, into[k]!, dy))
    dy[hv] = chokeTravelDerivative(hvTravel, demand, y[hv]!)
    last = { from: head.flow, to: tail.flow, fromState: ends.from.state, gmf: [head.gasMassFraction, tail.gasMassFraction], loss }
    return { from: negate(head.flow), to: tail.flow }
  }
  // Init (OE initialisation re-solves the steady state; Q61): a steady march from the manifold along the profile at the
  // departure rate W and composition z, every law the line's own: the ESDV link drop, per face the OE-14 momentum at
  // dW/dt = 0 (friction and head), per cell the OE-16 loss in the energy march and the HY-7 slip holdup (in-situ α
  // with A ρ_g (α j + α(1 − α) s) = ṁ_g at j = W/(A ρ_in)). The damped-Newton start then solves the steady state.
  let startRecord: { readonly marchCells?: ReadonlyArray<{ readonly pressure_Pa: number; readonly temperature_K: number }>; readonly arrival_Pa: number; readonly arrival_K: number; readonly inventory_kg: number; readonly gasMassFraction: ReadonlyArray<number>; readonly cells: ReadonlyArray<{ readonly pressure_Pa: number; readonly temperature_K: number; readonly gasVolumeFraction: number }> } | undefined
  const march = (y: Float64Array): void => {
    const W = departure.massFlow_kg_per_s, z = departure.moleFraction_mol_per_mol, n = molesOf(W, z), A = geometry.area_m2, alphas: number[] = []
    const manifold = stateAtPT(fromFace, n, departure.pressure_Pa, departure.temperature_K, false)
    const at = (p: number, T: number) => stateAtPT(lineFace, n, p, T, false)
    // T of a cell whose outflow carries H_in − its OE-16 loss (a widening bracket about the previous T).
    const energy = (k: number, p: number, Hin: number, T0: number): number => {
      const r = (T: number) => at(p, T).H_J - Hin + cellHeatLoss(geometry, geometry.cells[k]!, T)
      for (let m = 0; m <= marchWidenings; m++) { const T = bracketedRoot(r, T0 - 2 ** m, T0 + 2 ** m, 1e-9 * T0); if (T !== undefined) return T } // xbuild:literal numerical: T tolerance (relative)
      return unsupported('init-f2 (line start march)', `no cell temperature of cell ${k + 1} within ±${2 ** marchWidenings} K of ${T0} K`)
    }
    const fill = (k: number, p: number, T: number) => {
      const flow = at(p, T), sum = (f: (x: typeof flow.phases[number]) => boolean, v: (x: typeof flow.phases[number]) => number) => flow.phases.filter(f).reduce((a, x) => a + v(x), 0)
      const gas = (x: { phase: string }) => x.phase === 'gas', liquid = (x: { phase: string }) => x.phase !== 'gas'
      const [Qg, Ql, mg, ml] = [sum(gas, x => x.moles * x.molarVolume_m3_per_mol), sum(liquid, x => x.moles * x.molarVolume_m3_per_mol), sum(gas, x => x.moles * x.molarMass_kg_per_mol), sum(liquid, x => x.moles * x.molarMass_kg_per_mol)]
      const face = geometry.faces[Math.max(k - 1, 0)]!, [rg, rl] = [mg / Qg, Ql > 0 ? ml / Ql : 0]
      const slip = (a: number) => { const j = W / (A * (a * rg + (1 - a) * rl)); return rg * A * (a * j + a * (1 - a) * driftAtFace(drift, face.faceClass, face.sinTheta, 1 - a, j).s_m_per_s) - mg }
      // α within the HY-7 (a) table's holdup range (the closure's own domain, D2-09; also bounds the riser's search).
      const [low, high] = [1 - Math.exp(drift.logHoldup[1]), 1 - Math.exp(drift.logHoldup[0])]
      // The arrival end cell: its only outflow is the 20HV5001 link, which draws the cell's in-situ mixture (OE-15, no
      // slip in a valve). At steady state its outflow equals the throughput, so its in-situ composition is the
      // throughput's: the no-slip fill at (p, T), α = Q_g/(Q_g + Q_l). The departure end cell is not so bound: the link
      // there draws the manifold, and cell 1 drains through face 1 with slip, so it stays on the march.
      const arrivalEnd = k === N - 1
      const alpha = arrivalEnd ? Qg / (Qg + Ql) : Ql > 0 ? bracketedRoot(slip, low, high, Number.EPSILON) ?? unsupported('init-f2 (line start march)', `no HY-7 slip holdup with α in [${low}, ${high}] at cell ${k + 1}`) : 1
      const V = geometry.cells[k]!.volume_m3, share = (phase: string) => (Ql > 0 ? sum(x => x.phase === phase, x => x.moles * x.molarVolume_m3_per_mol) / Ql : 0)
      const inv = layout.inventories[k]!
      f2InventoryStart(inv, lineFace, { pressure_Pa: p, temperature_K: T, feed_mol_per_mol: z, ...(arrivalEnd ? {} : { liquids: { oil_m3: (1 - alpha) * V * share('oil'), aqueous_m3: (1 - alpha) * V * share('aqueous') } }) }, y)
      guesses[k] = { pressure_Pa: p, temperature_K: T }
      alphas[k] = alpha
      return f2InventoryView(inv, y, lineFace, guesses[k]!, flash).state
    }
    // Cell 1 behind the open ESDV: the drop that passes W (the bracket's upper drop doubles from 2^-20 of p_m).
    const pm = departure.pressure_Pa, linkFlow = (p1: number) => massOf(endLinkFlow(links.from, { state: manifold, face: fromFace }, { pressure_Pa: p1 } as F2InventoryView['state'], 1, flash).flow) - W
    let x = 2 ** -20 // xbuild:literal numerical: first trial drop ratio of the link bracket
    while (linkFlow(pm * (1 - x)) < 0) { x *= 2; if (x >= 1) return unsupported('init-f2 (line start march)', `the open ESDV link passes less than ${W} kg/s at any drop`) }
    let p = bracketedRoot(linkFlow, pm * (1 - x / 2), pm * (1 - x), 1e-12 * pm) ?? unsupported('init-f2 (line start march)', `no ESDV link drop below ${x} passes ${W} kg/s`) // xbuild:literal numerical: link drop tolerance (relative)
    let T = energy(0, p, manifold.H_J, departure.temperature_K), H = manifold.H_J - cellHeatLoss(geometry, geometry.cells[0]!, T)
    let a = fill(0, p, T)
    geometry.faces.forEach((face, f) => {
      let pb = p, Tb = T, b = a
      for (let m = 0; ; m++) {
        if (m === marchIterations) return unsupported('init-f2 (line start march)', `face ${f + 1}: the momentum fixed point did not settle in ${marchIterations} iterations`)
        Tb = energy(f + 1, pb, H, Tb)
        b = fill(f + 1, pb, Tb)
        const next = a.pressure_Pa - face.length_m * ((a.pressure_Pa - b.pressure_Pa) / face.length_m - faceMomentumDerivative(face, geometry, a, b, W, drift) / A)
        if (Math.abs(next - pb) <= 1e-10 * pb) break // xbuild:literal numerical: march pressure tolerance (relative)
        pb = next
      }
      H -= cellHeatLoss(geometry, geometry.cells[f + 1]!, Tb)
      ;[p, T, a] = [pb, Tb, b]
    })
    layout.faces.forEach(face => { y[face.offset] = W })
    const masses = layout.inventories.map(inv => massOf({ component_mol_per_s: y.subarray(inv.offset, inv.offset + nc), enthalpy_W: 0 }))
    startRecord = { cells: guesses.map((g, k) => ({ ...g, gasVolumeFraction: alphas[k]! })), marchCells: guesses.map(g => ({ ...g })), arrival_Pa: p, arrival_K: T, inventory_kg: masses.reduce((s, m) => s + m, 0), gasMassFraction: [0, N - 1].map(k => { const v = f2InventoryView(layout.inventories[k]!, y, lineFace, guesses[k]!, flash).state; const m = (g: boolean) => v.phases.filter(q => (q.phase === 'gas') === g).reduce((s, q) => s + q.moles * q.molarMass_kg_per_mol, 0); return m(true) / (m(true) + m(false)) }) }
  }
  /** The W rows' scale (plan-RC-47 Settings): A Δp / L between the departure and arrival hot-reference pressures. */
  const faceScale = Math.abs(geometry.area_m2 * (departure.pressure_Pa - arrival.pressure_Pa) / geometry.cells.reduce((s, c) => s + c.length_m, 0))
  const cell = (k: number): readonly [number, number] => [layout.inventories[k]!.offset, layout.inventories[k]!.offset + nc + 1]
  const faceAt = (f: number) => layout.faces[f]!.offset
  const blocks: PatternBlock[] = [[hv, hv + 1, hv, hv + 1], [...cell(N - 1), hv, hv + 1]]
  geometry.cells.forEach((_, k) => { for (const j of [k - 1, k, k + 1]) if (j >= 0 && j < N) blocks.push([...cell(k), ...cell(j)]); for (const f of [k - 1, k]) if (f >= 0 && f < N - 1) blocks.push([...cell(k), faceAt(f), faceAt(f) + 1]) })
  geometry.faces.forEach((_, f) => { blocks.push([faceAt(f), faceAt(f) + 1, cell(f)[0], cell(f + 1)[1]], [faceAt(f), faceAt(f) + 1, faceAt(f), faceAt(f) + 1]) })
  const steady: F2Steady = {
    openings: [{ valveTag: 'OP01.S.20HV5001', target: { kind: 'pressure', volumeId: geometry.cells[N - 1]!.cellId, ref: `op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=${pointId}].pressure_Pa` } }],
    openingResidual: r => { r[0] = (views[N - 1]!.state.pressure_Pa - target) / target },
    openingReads: [[...Array.from({ length: nc + 1 }, (_, i) => cell(N - 1)[0] + i), hv]],
    startGuess: (point, y) => {
      if (point !== pointId) throw new Error(`unsupported: the line was built at ${pointId}, not ${point}`)
      march(y) // the first guess; then the steady start that inverts the face law (line-start.ts)
      const W = departure.massFlow_kg_per_s, n = molesOf(W, departure.moleFraction_mol_per_mol), manifold = stateAtPT(fromFace, n, departure.pressure_Pa, departure.temperature_K, false)
      const start = consistentLineStart({ geometry, drift, lineFace, fromFace, departureLink: links.from, manifold, throughput_mol_per_s: n, W_kg_per_s: W, manifoldEnthalpy_W: manifold.H_J, guess: [...guesses], scales: { ...scales, face_kg_per_s2: faceScale }, flash })
      // Each cell's moles scaled to fill its volume exactly at its solved (p, T): the face fluxes read only intensive
      // properties and the volume fractions, so the scale changes none of them, and the UV re-solve returns (p, T).
      start.cells.forEach((c, k) => { const inv = layout.inventories[k]!, f = geometry.cells[k]!.volume_m3 / c.state.V_m3; y.set(c.N.map(v => v * f), inv.offset); y[inv.offset + nc] = f * (c.state.H_J - c.state.pressure_Pa * c.state.V_m3); guesses[k] = { pressure_Pa: c.state.pressure_Pa, temperature_K: c.state.temperature_K } })
      layout.faces.forEach((f, k) => { y[f.offset] = start.faces[k]! })
      startRecord = { ...startRecord!, shots: start.shots, arrival_Pa: start.cells[N - 1]!.state.pressure_Pa, arrival_K: start.cells[N - 1]!.state.temperature_K, cells: start.cells.map(c => ({ pressure_Pa: c.state.pressure_Pa, temperature_K: c.state.temperature_K, gasVolumeFraction: c.state.gasVolumeFraction })) } as typeof startRecord
      // 20HV5001 at the opening that draws the throughput from the start's end cell into the slug catcher's start pressure.
      demand = openingRoot(h => massOf(endLinkFlow(links.to, { state: start.cells[N - 1]!.state, face: lineFace }, { pressure_Pa: slugCatcher.pressure_Pa } as F2InventoryView['state'], h, flash).flow) - W, 'OP01.S.20HV5001')
      y[hv] = demand
      y0 = Float64Array.from(y)
    },
    openingGuess: () => Float64Array.of(demand),
    applyOpenings: u => { demand = u[0]! },
    rowOwner: row => {
      if (row === hv) return 'OP01.S.20HV5001.h'
      const inv = layout.inventories.find(i => row >= i.offset && row <= i.offset + nc)
      return inv !== undefined ? `${inv.volumeId}.${row - inv.offset < nc ? `N[${row - inv.offset}]` : 'U'}` : `${layout.faces.find(f => f.offset === row)!.faceId}.W`
    },
    scale: () => {
      const w = faceScale
      const out = new Float64Array(layout.size)
      layout.inventories.forEach(inv => { out.fill(scales.inflow_mol_per_s, inv.offset, inv.offset + nc); out[inv.offset + nc] = scales.heatCapacity_W_per_K })
      layout.faces.forEach(f => { out[f.offset] = w })
      out[hv] = 1 / hvTravel.strokeTime_s
      return out
    },
    blocks,
    ends: { from: [cell(0)], to: [cell(N - 1), [hv, hv + 1]] },
    phaseState: () => views.map(v => ({ volumeId: v.volumeId, phases: v.state.phases.map(p => p.phase), gasVolumeFraction: v.state.gasVolumeFraction, lineCell: true })),
    balance: () => ({
      flows: [
        { streamId: `${links.from.valveTag}-link`, from: segments.from, to: segments.line, flow: last.from, heatCapacity_W_per_K: heatCapacityFlow(fromFace, last.fromState!, massOf(last.from)) },
        { streamId: `${links.to.valveTag}-link`, from: segments.line, to: segments.to, flow: last.to, heatCapacity_W_per_K: heatCapacityFlow(lineFace, views[N - 1]!.state, massOf(last.to)) },
      ],
      heats: [{ segment: segments.line, label: 'OE-16 heat loss to sea', W: -last.loss }],
    }),
    endStops: y => travelStops(['OP01.S.20HV5001'], [hv], y),
    started: () => {},
    setSteady: () => {},
    lawRecords: () => monitor.report(),
    donorSides: () => Int8Array.from(donors),
    gammaStates: () => [],
    startRecord: () => startRecord,
    startIntegration: on => branches.set(on),
    startRecords: () => branches.report(),
  }
  return {
    itemId: config.itemId, connectionKind: 'multiphase-pipeline', from: config.from, to: config.to, size: layout.size, steady,
    state: () => Float64Array.from(y0), setState: y => { y0 = Float64Array.from(y) },
    derivative,
    evaluate: (_, y) => {
      evaluate(y)
      // D2-15's case record counts the case only (its scans from the case's start); the start integration's range is
      // D2-31's record.
      if (!branches.active()) { scans++; monitor.record(`${links.from.valveTag}-link`, last.gmf[0], scans); monitor.record(`${links.to.valveTag}-link`, last.gmf[1], scans) }
      branches.record(`${links.from.valveTag}-link`, last.gmf[0]); branches.record(`${links.to.valveTag}-link`, last.gmf[1])
    },
    truth: () => ({
      cells: views.map(v => ({ cellId: v.volumeId, pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K, gasVolumeFraction: v.state.gasVolumeFraction })),
      faces: layout.faces.map(f => ({ faceId: f.faceId, massFlow_kg_per_s: y0[f.offset]! })),
    }),
  }
}
/** Numerical settings of the start march (labelled): the momentum fixed-point cap and the T bracket's doublings. */
const marchIterations = 50 // xbuild:literal numerical: start-march fixed-point cap per face
const marchWidenings = 8 // xbuild:literal numerical: T bracket doublings (±1 to ±256 K)
const emptyFlow = (nc: number): InventoryFlow => ({ component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
