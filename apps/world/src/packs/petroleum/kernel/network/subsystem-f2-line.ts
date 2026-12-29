// The interfield line as the connection subsystem of an F2 field (NUM, case-RC-47 join). N pipe-cell inventories,
// one W_f state per face (OE-14), the arrival valve 20HV5001's travel (the end link it sits in belongs to the line);
// the on/off valves (13XV0010 at the departure, 20XV5003 in series at the arrival, 20XV5004 at the riser top) belong to
// the platforms and carry no state here. Per right-hand side: the cells' UV solves, the face fluxes and
// momentum (equipment/line.ts, HY-7 by drift.ts), OE-16 heat loss, and the two OE-15 end links against the live port
// volumes the field passes in: what the line returns is the flow into each platform, never a pressure or a rate set
// at a platform edge. The (a) drift table is built once, at the point. The end links search no HEM critical ratio
// (D2-21): hemFlow tests criticality at the throat state it reads, and searches only drops up to the link's own. D2-15
// records the links' gas mass fractions at accepted states only (D2-33).
import { lineClosureInputs, type LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import { one } from '../../blocks/reader.ts'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { chokeTravelDerivative, createLawMonitor, createStartBranches, travelAtScan } from '../equipment/choke.ts'
import { bracketedRoot, buildDriftTable, type DriftTable } from '../equipment/drift.ts'
import { cellHeatLoss, endLinkFlow, endLinkFlowEitherWay, switchesLaw, undrawnPhases, faceFlux, faceMomentumDerivative, lineEndLink, lineGeometry, type EndLink, type LineParameters, type LinkSide } from '../equipment/line.ts'
import { lowDropLimit_Pa, type LinkDrop } from '../equipment/low-drop.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../inventory/f2-types.ts'
import { f2InventoryView } from '../inventory/inventory-f2.ts'
import { controlNodeScanPeriodAtPin } from '../logic/inputs.ts'
import type { TablePhase } from '../properties/table-reader.ts'
import { stateAtPT, type FlashState } from '../properties/uv.ts'
import { atValve, withWarnings } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import type { ConnectionSubsystem, PortConnection } from './field.ts'
import { lineStartAtArrival } from './line-start.ts'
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
  const { table, pointId, flash, scales, donorBlend_Pa } = context, { line, volumes, segments } = config
  const nc = components().length
  const geometry = lineGeometry(line, config.cells, lineClosureInputs)
  const lineFace = faceOf(table, line.itemId), fromFace = faceOf(table, volumes.from), toFace = faceOf(table, volumes.to)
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
  const gas = phase('gas') ?? unsupported('a later case (no gas in the line)', `the line's mean state at ${pointId}`)
  const drift: DriftTable = buildDriftTable({
    innerDiameter_m: line.innerDiameter_m, wallRoughness_m: line.wallRoughness_m, closure: lineClosureInputs,
    sines: [...new Set(geometry.faces.filter(f => f.faceClass === 'seabed').map(f => f.sinTheta))],
    mean: { gasDensity_kg_per_m3: gas.massDensity_kg_per_m3, gasViscosity_Pa_s: mu('gas'), liquidDensity_kg_per_m3: liquids.reduce((s, l) => s + l.m, 0) / liquidVolume, liquidViscosity_Pa_s: liquids.reduce((s, l) => s + mu(l.name) * l.v, 0) / liquidVolume },
  })
  const esdv = one(op01CgTreesChokes.get('valves') as ReadonlyArray<Row>, v => v.service === 'departing-esdv', 'op01-cg-trees-chokes#valves[service=departing-esdv]')
  const hvRow = one(op01SHubInlet.get('valves') as ReadonlyArray<Row>, v => v.tag === 'OP01.S.20HV5001', 'op01-s-hub-inlet#valves[tag=OP01.S.20HV5001]')
  const valveOf = (tag: string, row: Row) => ({ tag, characteristic: String(row.characteristic), flowCoefficientMax_m2: row.flowCoefficientMax_m2 as number, pressureDropRatioFactor_fraction: row.pressureDropRatioFactor_fraction as number | undefined })
  const links: Readonly<Record<'from' | 'to', EndLink>> = {
    from: lineEndLink(geometry, 'from', volumes.from, valveOf(`OP01.CG.${String(esdv.tag)}`, esdv)),
    to: lineEndLink(geometry, 'to', volumes.to, valveOf('OP01.S.20HV5001', hvRow)),
  }
  const scanPeriod_s = controlNodeScanPeriodAtPin()
  const hvTravel = travelValve('OP01.S.20HV5001', hvRow), monitor = createLawMonitor(), branches = createStartBranches()
  const target = arrival.pressure_Pa
  const noFlow = { flow: emptyFlow(nc), gasMassFraction: NaN, source: undefined }
  // 20XV5004 sits between Silvia's riser and the topsides spool.
  const valveFace = N - config.cells.spoolSilvia - 1
  let views: F2InventoryView[] = [], guesses = geometry.cells.map(() => ({ pressure_Pa: NaN, temperature_K: NaN }))
  let startManifold: FlashState | undefined, demand = NaN, donors = new Int8Array(2 * geometry.faces.length), scans = 0, y0 = new Float64Array(layout.size), shut = false // 20HV5001 at rest shut at the last scan
  let last: { from: InventoryFlow; to: InventoryFlow; sources: readonly [LinkSide | undefined, LinkSide | undefined] | undefined; gmf: [number, number]; loss: number; closed?: boolean; closedFrom?: boolean; drops: ReadonlyArray<LinkDrop> } = { from: emptyFlow(nc), to: emptyFlow(nc), sources: undefined, gmf: [NaN, NaN], loss: 0, drops: [] }
  // The two volumes at the last derivative, and the phases D-8 lets neither give in the current step, chosen at its start.
  let endStates: readonly [FlashState, FlashState] | undefined, undrawn: readonly [ReadonlyArray<TablePhase>, ReadonlyArray<TablePhase>] | undefined
  const evaluate = (y: Float64Array) => {
    views = layout.inventories.map((inv, k) => f2InventoryView(inv, y, lineFace, guesses[k]!, flash))
    guesses = views.map(v => ({ pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K }))
  }
  // The two end cells: 13PT0011's and 20PT5003's (interfaces §13).
  let wall = false // the line's own valve shut at the last derivative
  /** The mass that crosses a face, kg/s: gas and liquid, each from the cell that gives it and with the slip between them.
   * The state W is the volume flux times the plain mean density of the two cells, so where their liquid content differs
   * the two differ, in a steady line too. */
  // spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
  const carriedMass = (f: number): number => {
    if (f === valveFace && wall) return 0
    const flux = faceFlux(geometry.faces[f]!, geometry, views[f]!.state, views[f + 1]!.state, y0[layout.faces[f]!.offset]!, drift)
    return massOf(flux.gas) + massOf(flux.liquid)
  }
  const evaluateRead = (y: Float64Array) => {
    for (const k of [0, N - 1]) { const v = f2InventoryView(layout.inventories[k]!, y, lineFace, guesses[k]!, flash); views[k] = v; guesses[k] = { pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K } }
  }
  const derivative: ConnectionSubsystem['derivative'] = (_, y, ends, dy) => {
    evaluate(y)
    endStates = [ends.from.state, ends.to.state]
    const into: InventoryFlow[][] = views.map(() => [])
    geometry.faces.forEach((face, f) => {
      const [a, b] = [views[f]!.state, views[f + 1]!.state], W = y[layout.faces[f]!.offset]!
      const valve = f === valveFace ? ends.to.lineValve : undefined
      if (f === valveFace) wall = valve?.open === false
      if (valve?.open === false) { dy[layout.faces[f]!.offset] = 0; return } // a wall: W = 0 (`rest`) and held
      const flux = faceFlux(face, geometry, a, b, W, drift)
      for (const part of [flux.gas, flux.liquid]) { into[f + 1]!.push(part); into[f]!.push(negate(part)) }
      donors[2 * f] = flux.donor.convective === 'from' ? 1 : -1
      donors[2 * f + 1] = flux.donor.drift === 'from' ? 1 : -1
      dy[layout.faces[f]!.offset] = faceMomentumDerivative(face, geometry, a, b, W, drift, valve?.coefficient_m2)
    })
    let loss = 0
    geometry.cells.forEach((cell, k) => { const q = cellHeatLoss(geometry, cell, views[k]!.state.temperature_K); loss += q; into[k]!.push({ component_mol_per_s: new Float64Array(nc), enthalpy_W: -q }) })
    const cellSide = (k: number): LinkSide => ({ state: views[k]!.state, face: lineFace, donor: 'line-cell' })
    // interfaces §12: a platform's port valve (13XV0010, 20XV5003) closed: zero flow at any Δp, no law evaluated.
    const closedFrom = ends.from.portValve?.open === false
    const head = closedFrom ? noFlow : linkFlow(links.from, { state: ends.from.state, face: fromFace, donor: 'vessel', undrawn: undrawn?.[0] }, cellSide(0), ends.from.portValve?.travel_fraction ?? 1)
    const closed = ends.to.portValve?.open === false || shut
    const tail = closed ? noFlow : linkFlow(links.to, cellSide(N - 1), { state: ends.to.state, face: toFace, donor: 'vessel', undrawn: undrawn?.[1] }, y[hv]!, ends.to.portValve?.coefficient_m2)
    into[0]!.push(head.flow)
    into[N - 1]!.push(negate(tail.flow))
    layout.inventories.forEach((inv, k) => f2InventoryDerivative(inv, into[k]!, dy))
    dy[hv] = chokeTravelDerivative(hvTravel, demand, y[hv]!)
    // CR-50's Newton rule reads each link's difference; a closed link keeps its place with none.
    const dropOf = (a: number, b: number, shut = false): LinkDrop => ({ drop_Pa: shut ? 0 : a - b, limit_Pa: lowDropLimit_Pa() })
    last = {
      from: head.flow, to: tail.flow, sources: [head.source, tail.source], gmf: [head.gasMassFraction, tail.gasMassFraction], loss, closed, closedFrom,
      drops: donorBlend_Pa !== undefined ? [] : [dropOf(ends.from.state.pressure_Pa, views[0]!.state.pressure_Pa, closedFrom), dropOf(views[N - 1]!.state.pressure_Pa, ends.to.state.pressure_Pa, closed)],
    }
    return { from: negate(head.flow), to: tail.flow }
  }
  /** OE-15 at an end link (D2-31 holds the start integration's branch). */
  const linkFlow = (link: EndLink, a: LinkSide, b: LinkSide, travel: number, inSeries_m2?: number) =>
    atValve(link.valveTag, () => endLinkFlowEitherWay(link, a, b, travel, flash, gmf => branches.branchOf(`${link.valveTag}-link`, gmf), inSeries_m2, donorBlend_Pa))
  /** A link's flow times c_p of what it carries: the source's phases, a line cell's held ones (D2-71). */
  const drawnCapacity = (end: 0 | 1, flow: InventoryFlow): number => {
    const from = last.sources?.[end] ?? { state: views[N - 1]!.state, face: lineFace, donor: 'line-cell' as const }
    return heatCapacityFlow(from.face, from.donor === 'line-cell' ? { ...from.state, phases: from.state.held.phases } : from.state, massOf(flow))
  }
  /** The W rows' scale (plan-RC-47 Settings): A Δp / L between the departure and arrival hot-reference pressures. */
  const faceScale = Math.abs(geometry.area_m2 * (departure.pressure_Pa - arrival.pressure_Pa) / geometry.cells.reduce((s, c) => s + c.length_m, 0))
  const cell = (k: number): readonly [number, number] => [layout.inventories[k]!.offset, layout.inventories[k]!.offset + nc + 1]
  const faceAt = (f: number) => layout.faces[f]!.offset
  const blocks: PatternBlock[] = [[hv, hv + 1, hv, hv + 1], [...cell(N - 1), hv, hv + 1]]
  geometry.cells.forEach((_, k) => { for (const j of [k - 1, k, k + 1]) if (j >= 0 && j < N) blocks.push([...cell(k), ...cell(j)]); for (const f of [k - 1, k]) if (f >= 0 && f < N - 1) blocks.push([...cell(k), faceAt(f), faceAt(f) + 1]) })
  geometry.faces.forEach((_, f) => { blocks.push([faceAt(f), faceAt(f) + 1, cell(f)[0], cell(f + 1)[1]], [faceAt(f), faceAt(f) + 1, faceAt(f), faceAt(f) + 1]) })
  const lineState = () => ({ guesses, demand, donors, scans, gmf: last.gmf, closed: last.closed ?? false, closedFrom: last.closedFrom ?? false, undrawn, monitor: monitor.saveState() })
  const steady: F2Steady = {
    inventories: layout.inventories,
    openings: [{ valveTag: 'OP01.S.20HV5001', target: { kind: 'pressure', volumeId: geometry.cells[N - 1]!.cellId, ref: `op01-field-hot-reference#fieldStreams[streamId=line-arrival,pointId=${pointId}].pressure_Pa` } }],
    openingResidual: r => { r[0] = (views[N - 1]!.state.pressure_Pa - target) / target },
    openingReads: [[...Array.from({ length: nc + 1 }, (_, i) => cell(N - 1)[0] + i), hv]],
    startGuess: (point, y) => {
      if (point !== pointId) throw new Error(`unsupported: the line was built at ${pointId}, not ${point}`)
      const W = departure.massFlow_kg_per_s, n = molesOf(W, departure.moleFraction_mol_per_mol)
      // The manifold behind the line at pressure p: the wellstream at the wellhead's enthalpy (chokes isenthalpic),
      // T bracketed about the departure's, widening by doubling (numerical). The start shoots p so that the arrival
      // meets 20HV5001's target (line-arrival), and the manifold's platform starts there (`startPorts`).
      const wellhead = fieldStream('cg-wellhead', pointId), H = stateAtPT(faceOf(table, 'OP01.CG.tree-to-choke'), n, wellhead.pressure_Pa, wellhead.temperature_K, false).H_J
      const manifoldAt = (p: number) => {
        const excess = (T: number) => stateAtPT(fromFace, n, p, T, false).H_J - H
        for (let m = 0; m <= marchWidenings; m++) { const T = bracketedRoot(excess, departure.temperature_K - 2 ** m, departure.temperature_K + 2 ** m, 1e-12 * departure.temperature_K); if (T !== undefined) return stateAtPT(fromFace, n, p, T, false) } // xbuild:literal numerical: T tolerance (relative)
        return unsupported('init-f2 (line start)', `no manifold temperature within ±${2 ** marchWidenings} K of ${departure.temperature_K} K holds the wellhead enthalpy at ${p} Pa`)
      }
      // The plan's Init row guess: per cell p linear in route distance between the departure (cg-manifold-outlet) and
      // arrival (line-arrival) states, T the arrival's (the cold end: a warmer first pass left the arrival cell's energy
      // root below the freezing line at RC-49, an artefact; the converged start is no colder). The steady start then
      // inverts the face law (line-start.ts).
      const length = geometry.cells.reduce((s, c) => s + c.length_m, 0)
      let along = 0
      const guess = geometry.cells.map(c => { const x = (along + c.length_m / 2) / length; along += c.length_m; return { pressure_Pa: departure.pressure_Pa + x * (arrival.pressure_Pa - departure.pressure_Pa), temperature_K: arrival.temperature_K } })
      const start = lineStartAtArrival({ geometry, drift, lineFace, fromFace, departureLink: links.from, throughput_mol_per_s: n, W_kg_per_s: W, guess, scales: { ...scales, face_kg_per_s2: faceScale }, flash }, { arrival_Pa: target, manifold_Pa: departure.pressure_Pa, manifoldAt })
      startManifold = start.manifold
      // Each cell's moles scaled to fill its volume exactly at its solved (p, T): the face fluxes read only intensive
      // properties and the volume fractions, so the scale changes none of them, and the UV re-solve returns (p, T).
      start.cells.forEach((c, k) => { const inv = layout.inventories[k]!, f = geometry.cells[k]!.volume_m3 / c.state.V_m3; y.set(c.N.map(v => v * f), inv.offset); y[inv.offset + nc] = f * (c.state.H_J - c.state.pressure_Pa * c.state.V_m3); guesses[k] = { pressure_Pa: c.state.pressure_Pa, temperature_K: c.state.temperature_K } })
      layout.faces.forEach((f, k) => { y[f.offset] = start.faces[k]! })
      // 20HV5001 at the opening that draws the throughput from the start's end cell into the slug catcher's start pressure.
      demand = openingRoot(h => massOf(endLinkFlow(links.to, { state: start.cells[N - 1]!.state, face: lineFace, donor: 'line-cell' }, { pressure_Pa: slugCatcher.pressure_Pa } as F2InventoryView['state'], h, flash).flow) - W, 'OP01.S.20HV5001')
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
    phaseState: () => views.map(v => ({ volumeId: v.volumeId, phases: v.state.phases.map(p => p.phase), gasVolumeFraction: v.state.gasVolumeFraction, dry: !v.state.held.phases.some(p => p.phase === 'aqueous'), lineCell: true, temperature_K: v.state.temperature_K })),
    evaluateRead,
    crossing: () => ({ flows: [], heat_W: -last.loss }),
    balance: () => ({
      flows: [
        { streamId: `${links.from.valveTag}-link`, from: segments.from, to: segments.line, flow: last.from, heatCapacity_W_per_K: drawnCapacity(0, last.from) },
        { streamId: `${links.to.valveTag}-link`, from: segments.line, to: segments.to, flow: last.to, heatCapacity_W_per_K: drawnCapacity(1, last.to) },
      ],
      heats: [{ segment: segments.line, label: 'OE-16 heat loss to sea', W: -last.loss }],
    }),
    rest: (y, ends) => {
      y[hv] = travelAtScan(hvTravel, demand, y[hv]!, scanPeriod_s)
      if (ends?.to.lineValve?.open === false) y[layout.faces[valveFace]!.offset] = 0
    },
    endStops: y => travelStops(['OP01.S.20HV5001'], [hv], y),
    started: () => {},
    accepted: () => { undrawn = [undrawnPhases(endStates![0]), undrawnPhases(endStates![1])] },
    setSteady: () => {},
    lawRecords: () => monitor.report(),
    donorSides: () => Int8Array.from(donors),
    linkDrops: () => last.drops,
    gammaStates: () => [],
    keep: () => {
      const saved = { views, guesses, demand, donors: Int8Array.from(donors), y0: Float64Array.from(y0), shut, last, scans, startManifold, endStates, undrawn }, restoreMonitor = monitor.keep()
      return () => { ({ views, guesses, demand, shut, last, scans, startManifold, endStates, undrawn } = saved); donors = Int8Array.from(saved.donors); y0 = Float64Array.from(saved.y0); restoreMonitor() }
    },
    saveState: lineState,
    loadState: (s: ReturnType<typeof lineState>) => {
      ;({ demand, donors, scans, undrawn } = s)
      monitor.loadState(s.monitor)
      last = { ...last, gmf: s.gmf, closed: s.closed, closedFrom: s.closedFrom }
      guesses = s.guesses; evaluate(y0); guesses = s.guesses
    },
    startPorts: () => (startManifold === undefined ? [] : [{ side: 'from' as const, state: startManifold }]),
    startIntegration: on => branches.set(on),
    startRecords: () => branches.report(),
  }
  return {
    itemId: config.itemId, connectionKind: 'multiphase-pipeline', from: config.from, to: config.to, size: layout.size, steady,
    state: () => Float64Array.from(y0), setState: y => { y0 = Float64Array.from(y); shut = y[hv] === 0 },
    derivative,
    evaluate: (_, y) => {
      evaluate(y)
      // D2-15's case record counts the case only (its scans from the case's start); the start integration's range is
      // D2-31's record.
      if (!branches.active()) { scans++; if (last.closedFrom !== true) monitor.record(`${links.from.valveTag}-link`, last.gmf[0], scans, switchesLaw(links.from)); if (last.closed !== true) monitor.record(`${links.to.valveTag}-link`, last.gmf[1], scans, switchesLaw(links.to)) }
      if (last.closedFrom !== true) branches.record(`${links.from.valveTag}-link`, last.gmf[0]); if (last.closed !== true) branches.record(`${links.to.valveTag}-link`, last.gmf[1])
    },
    truth: () => ({
      cells: views.map(v => ({ cellId: v.volumeId, pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K, gasVolumeFraction: v.state.gasVolumeFraction })),
      get faces() { return layout.faces.map((face, f) => ({ faceId: face.faceId, massFlow_kg_per_s: withWarnings(() => carriedMass(f)).value })) }, // only for who reads it: it costs a law at every face; a read stops no run
    }),
    // interfaces §13: 13PT0011's binding, the first cell from the `from` end (Q-PLAN14-2 (a)).
    read: variableId => (variableId === `pressure.${line.itemId}` && views[0] !== undefined ? views[0].state.pressure_Pa : unsupported('a later case', `${variableId} on ${config.itemId} (or a read before its first evaluation)`)),
  }
}
/** Doublings of the manifold T bracket (±1 to ±256 K; numerical). */
const marchWidenings = 8 // xbuild:literal numerical: T bracket doublings
const emptyFlow = (nc: number): InventoryFlow => ({ component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
