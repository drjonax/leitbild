// Carl-Gustaf at F2 (split out of subsystem-f2.ts for RC-14, valves lane, xbuild 2026-12-12-s2): the production
// manifold (one `manifold` inventory) fed by its producers through their chokes (algebraic wells, one travel state per
// choke), its port `prod-out` the manifold itself. Nothing crosses its port as a pressure or a rate: the connection's
// end link takes the manifold's live state. Armed (interfaces §11–§13, plan-RC-14): each producer's downhole valve, master and wing
// (13XV0001/2/3-P{nn}) and the departing ESD valve 13XV0010 (the end link's own valve) are on/off elements; a producer with either, or its choke, at travel 0 at a scan is shut in: no
// source from that scan on (its choke law is not evaluated; its travel follows its demand), until a scan finds all three
// off their closed stop, when it flows from the curve again. Logged per scan while
// armed: each producer's criticality margin x − x_cap (W2-39 evidence).
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01ProductionProfilesCg } from '../../blocks/op01-production-profiles-cg.ts'
import { chokeOf, chokeTravelDerivative, createLawMonitor, gammaXT, travelAtScan } from '../equipment/choke.ts'
import type { FailAction } from '../equipment/on-off-valve.ts'
import { curveAt, wellAtPoint, wellChokeFlow, wellCurve, wellPoint, type WellPoint } from '../equipment/well.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../inventory/f2-types.ts'
import { f2InventoryStart, f2InventoryView } from '../inventory/inventory-f2.ts'
import { createAlarmList } from '../logic/alarm-list.ts'
import type { AlarmRecord } from '../logic/alarms.ts'
import { controlNodeScanPeriodAtPin } from '../logic/inputs.ts'
import { applyPosition, positionLoopOf, scanPosition, validatePosition, type PositionState } from '../logic/position-loop.ts'
import { givenInputsOf } from '../logic/ce.ts'
import { createGivenSignals } from '../logic/given-signals.ts'
import type { PlatformSafety } from '../logic/safety-node.ts'
import { createMeasurement, type Measurement } from '../measurement/measurement.ts'
import { stateAtPT, type FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import type { ProcessValues, SubnetworkPort } from './subsystem.ts'
import { variableValue } from './variables.ts'
import { components, f2Idle, faceOf, fieldStream, gasGamma, heatCapacityFlow, massOf, openingRoot, portStateOf, travelStops, unsupportedPort, type F2Context, type F2Platform, type F2Steady } from './subsystem-f2.ts'
import { createFaultSide } from './subsystem-f2-faults.ts'
import { createOperatorSide, elementTarget, elementTruths, shutdownTarget, shutdownTruths, type OperatorTarget } from './subsystem-f2-operator.ts'
import { armPlatform, createPlatformElements } from './subsystem-f2-safety.ts'

/** Carl-Gustaf at F2: `producers` wells `OP01.CG.P<nn>` on the manifold, each resolved at the point by `wellAtPoint`
 * (raises where a slot does not resolve). Openings: each choke of a producer on line at the start closes its rate at
 * `op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s`. `online` (RC-52, D2-42; all when not given): a
 * producer off line has no source and keeps its travel (its demand held, so travel stays put); one brought on line by
 * `step` takes P01's travel and demand at that instant. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const createCarlGustafF2 = (config: { readonly plantId: string; readonly ports: ReadonlyArray<SubnetworkPort>; readonly producers: number; readonly online?: ReadonlyArray<boolean> | undefined; readonly alarms?: ReadonlyArray<AlarmRecord> | undefined }, context: F2Context): F2Platform => {
  const { plantId, producers } = config, { table, pointId, flash, scales } = context
  if (!(Number.isInteger(producers) && producers > 0)) throw new Error(`unsupported: ${producers} producers on ${plantId}`)
  const manifold = op01CgTreesChokes.get('productionManifold') as { readonly tag: string; readonly internalVolume_m3: number }
  const nc = components().length
  const wells = Array.from({ length: producers }, (_, k) => wellAtPoint(`OP01.CG.P${String(k + 1).padStart(2, '0')}`, pointId))
  const chokes = wells.map(w => chokeOf(w.chokeTag))
  const onLine = (flags: ReadonlyArray<boolean>) => (flags.length === producers && flags[0] === true ? flags.flatMap((on, k) => (on ? [k] : [])) : unsupported('a later case', `on-line flags ${flags.join(',')} for ${producers} producers on ${plantId} (P01 stays on line: its travel is the one copied)`))
  const steered = onLine(config.online ?? wells.map(() => true)) // the start's producers: their openings are solved at t = 0
  let online = steered, shut: ReadonlyArray<boolean> = [] // the chokes at rest shut at the last scan (E-2)
  let active = steered // the producers that flow: on line and not shut in
  const layout = f2StateLayout([{ volumeId: manifold.tag, kind: 'manifold', nc, volume_m3: manifold.internalVolume_m3 }], [], chokes.map(c => ({ valveTag: c.tag, positioner: false })))
  const inventory = layout.inventories[0]!, travelAt = layout.valves.map(v => v.offset)
  const curve = wellCurve(wells[0]!, faceOf(table, 'OP01.CG.tree-to-choke'), chokes[0]!, flash) // one curve: every producer carries the point's wellstream
  if (chokes.some(c => c.pressureDropRatioFactor_fraction !== chokes[0]!.pressureDropRatioFactor_fraction)) throw new Error(`unsupported: chokes of ${plantId} with different x_T`)
  if (wells.some(w => w.moleFraction_mol_per_mol.some((x, i) => x !== wells[0]!.moleFraction_mol_per_mol[i]))) throw new Error(`unsupported: producers of ${plantId} with different wellstreams`)
  const target = op01ProductionProfilesCg.get('plateauGasRatePerWell_Sm3_per_s')
  const face = faceOf(table, manifold.tag), wellFace = faceOf(table, 'OP01.CG.tree-to-choke')
  const monitor = createLawMonitor()
  // Each producer's downhole valve, master and wing (op01-cg-trees-chokes#valves, {nn} by op01-cg-wells#producerTagRule); no node
  // scans before `arm`, and until then no element moves.
  const treeTag = (service: string) => String(op01CgTreesChokes.get('valves').find(v => v.service === service)?.tag ?? unsupported('a later case', `op01-cg-trees-chokes#valves[service=${service}]`))
  const isolation = wells.map(w => ['scssv', 'master', 'wing'].map(service => `OP01.CG.${treeTag(service).replace('{nn}', w.wellId.slice(-2))}`))
  const scanPeriod_s = controlNodeScanPeriodAtPin(), esdv = `OP01.CG.${treeTag('departing-esdv')}`, elements = createPlatformElements([...isolation.flat(), esdv], undefined, scanPeriod_s)
  const flowing = () => online.filter(k => shut[k] !== true && !isolation[k]!.some(tag => elements.closed(tag)))
  const alarms = createAlarmList(config.alarms ?? []), operator = createOperatorSide(plantId, alarms, tag => operated(tag))
  // The choke loops: each holds its start's opening until the operator sends its first command (a run without one keeps
  // the solved travel, bit for bit).
  const chokeLoops = wells.map(w => positionLoopOf(w.wellId))
  let chokeStates = new Map<number, PositionState>()
  const chokeState = (k: number): PositionState => chokeStates.get(k) ?? { mode: 'auto', setPoint: demands[k]!, output: demands[k]! }
  const holding = (tag: string) => armed?.safety.holding(tag) ?? []
  const operated = (tag: string): OperatorTarget | undefined => {
    const k = chokeLoops.findIndex(l => l.loopTag === tag)
    // The downhole valve opens only with its master and wing seen open. Its other condition, equal pressure on both sides
    // (op01-cg-wellhead-control#scssvOpenPermissive), is taken as met: the well has no tubing volume to read it from.
    const tree = isolation.find(tags => tags[0] === tag)
    if (k < 0) return shutdownTarget(armed?.safety.shutdown, tag) ?? elementTarget(elements, tag, holding, () => tree?.slice(1).find(valve => elements.travel(valve) !== 1))
    return { validate: command => validatePosition(chokeLoops[k]!, command), apply: command => { const s = { ...chokeState(k) }; applyPosition(s, command); chokeStates.set(k, s); return undefined } }
  }
  // The transmitters: read from the truth the field gives at the start (`observe`; the line's pressure is not this part's).
  const chokeFail = op01CgTreesChokes.get('valves').find(v => v.service === 'choke')!.failAction as FailAction
  const inputs = givenInputsOf('carl-gustaf'), given = createGivenSignals(inputs.statuses, inputs.groups)
  const faults = createFaultSide(plantId, () => measurement, tag => {
    const k = chokes.findIndex(c => c.tag === tag), failAction = k < 0 ? elements.failAction(tag) : chokeFail
    return failAction === undefined ? undefined : { failAction, travel: () => (k < 0 ? elements.travel(tag) : held[travelAt[k]!]!), ...(k < 0 ? { set: (fault, t_s, size) => elements.fail(tag, fault, t_s, size), stopsShort: true } : {}) }
  }, given)
  const driven = (k: number) => faults.demand(chokes[k]!.tag, demands[k]!)
  let measurement: Measurement = faults.on(createMeasurement(alarms.bindings)), truth: ProcessValues | undefined
  let armed: { readonly safety: PlatformSafety } | undefined
  let margins = new Map<string, { minimum_fraction: number; lost_s?: number | undefined }>()
  /** x − x_cap at a producer's choke (x_cap: F_γ x_T capped by the HEM critical ratio on the gas form and in the blend, that ratio on HEM). */
  const margin = (p: WellPoint, k: number): number => {
    const at = curveAt(curve, p.rate_Sm3_per_s), x = 1 - view!.state.pressure_Pa / at.inletPressure_Pa
    return x - (p.regime === 'iec-gas-capped' || p.regime === 'hy4-blend' ? Math.min(gammaXT(at.gamma, chokes[k]!.pressureDropRatioFactor_fraction), at.hemCriticalRatio_fraction) : at.hemCriticalRatio_fraction)
  }
  const prodOut = config.ports.find(p => p.portId === 'prod-out') ?? unsupportedPort(plantId, 'prod-out')
  const outlet = fieldStream('cg-manifold-outlet', pointId)
  /** The manifold at (p, T) with the wellstream, and each choke at the opening that passes the target rate there. */
  const start = (s: Pick<FlashState, 'pressure_Pa' | 'temperature_K'>, y: Float64Array) => {
    f2InventoryStart(inventory, face, { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: outlet.moleFraction_mol_per_mol }, y)
    guess = { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K }
    // The opening that passes the target rate with the wellhead at the target's curve state (only its points read).
    const excess = (w: typeof wells[number], k: number) => (h: number) => wellChokeFlow(curve, chokes[k]!, h, target, s.pressure_Pa).massFlow_kg_per_s - target * w.massPerStandardVolume_kg_per_Sm3
    demands = Float64Array.from(wells, (w, k) => openingRoot(excess(w, k), chokes[k]!.tag))
    travelAt.forEach((o, k) => { y[o] = demands[k]! })
  }
  let view: F2InventoryView | undefined, points: ReadonlyArray<WellPoint> = [], demands = new Float64Array(producers), guess = { pressure_Pa: NaN, temperature_K: NaN }, scans = 0, held = new Float64Array(layout.size)
  const evaluate = (y: Float64Array) => {
    view = f2InventoryView(inventory, y, face, guess, flash)
    guess = { pressure_Pa: view.state.pressure_Pa, temperature_K: view.state.temperature_K }
    points = active.map(k => wellPoint(wells[k]!, curve, chokes[k]!, y[travelAt[k]!]!, view!.state))
  }
  /** The producers that flow from this scan on, and the wells evaluated anew when that changed. */
  const follow = () => {
    const next = flowing(), changed = next.length !== active.length || next.some((k, j) => k !== active[j])
    active = next
    if (changed && view !== undefined) evaluate(held)
  }
  const portDerivative = (_: number, y: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => {
    if (view === undefined) evaluate(y)
    const link = inflows.get(prodOut.portId) ?? unsupportedPort(plantId, prodOut.portId)
    f2InventoryDerivative(inventory, [...points.map(p => p.flow), link], dy)
    chokes.forEach((c, k) => { dy[travelAt[k]!] = chokeTravelDerivative(c, driven(k), y[travelAt[k]!]!) })
  }
  const cgState = () => ({ online, demands, margins, chokeLoops: chokeStates, scans, guess, monitor: monitor.saveState(), elements: elements.saveState(), operator: operator.saveState(), faults: faults.saveState(), armed: armed === undefined ? undefined : { measurement: measurement.saveState(), safety: armed.safety.saveState() } })
  const steady: F2Steady = {
    inventories: [inventory],
    openings: steered.map(k => ({ valveTag: wells[k]!.chokeTag, target: { kind: 'well-rate', wellId: wells[k]!.wellId, ref: 'op01-production-profiles-cg#plateauGasRatePerWell_Sm3_per_s' } })),
    openingResidual: r => steered.forEach((k, j) => { r[j] = ((points[active.indexOf(k)] ?? unsupported('a later case', `the steady solve after ${wells[k]!.wellId} went off line`)).rate_Sm3_per_s - target) / target }),
    openingReads: steered.map(k => [...Array.from({ length: nc + 1 }, (_, i) => inventory.offset + i), travelAt[k]!]),
    startGuess: (point, y) => start(fieldStream('cg-manifold-outlet', point), y),
    startAtPort: (portId, state, y) => { if (portId !== prodOut.portId) unsupportedPort(plantId, portId); start(state, y) },
    openingGuess: () => Float64Array.from(steered, k => demands[k]!),
    applyOpenings: u => { demands = Float64Array.from(demands); steered.forEach((k, j) => { demands[k] = u[j]! }) },
    rowOwner: row => (row < nc ? `${manifold.tag}.N[${row}]` : row === nc ? `${manifold.tag}.U` : `${chokes[travelAt.indexOf(row)]!.tag}.h`),
    scale: () => Float64Array.from({ length: layout.size }, (_, i) => (i < nc ? scales.inflow_mol_per_s : i === nc ? scales.heatCapacity_W_per_K : 1 / chokes[travelAt.indexOf(i)]!.strokeTime_s)),
    blocks: [[0, nc + 1, 0, layout.size], ...travelAt.map(o => [o, o + 1, o, o + 1] as const)],
    ends: { [prodOut.portId]: [[0, nc + 1]] },
    phaseState: () => (view === undefined ? [] : [{ volumeId: manifold.tag, phases: view.state.phases.map(p => p.phase), gasVolumeFraction: view.state.gasVolumeFraction, dry: !view.state.held.phases.some(p => p.phase === 'aqueous'), lineCell: false, temperature_K: view.state.temperature_K }]),
    crossing: () => ({ flows: points.map(p => p.flow), heat_W: 0 }),
    balance: () => ({
      flows: points.filter(p => p.rate_Sm3_per_s > 0).map(p => ({ streamId: `${p.wellId}-wellhead`, from: 'outside' as const, to: 'cg-topsides' as const, flow: p.flow,
        heatCapacity_W_per_K: heatCapacityFlow(wellFace, stateAtPT(wellFace, p.flow.component_mol_per_s, p.wellheadPressure_Pa, p.wellheadTemperature_K, false), massOf(p.flow)) })),
      heats: [],
    }),
    rest: y => { chokes.forEach((c, k) => { y[travelAt[k]!] = travelAtScan(c, driven(k), y[travelAt[k]!]!, scanPeriod_s) }) },
    endStops: y => travelStops(chokes.map(c => c.tag), travelAt, y),
    started: () => {},
    setSteady: () => {},
    lawRecords: () => monitor.report(),
    donorSides: () => new Int8Array(0),
    keep: () => {
      const saved = { view, points, demands: Float64Array.from(demands), guess, held: Float64Array.from(held), scans, active, online, shut, margins: new Map(margins) }, restoreMonitor = monitor.keep(), restoreElements = elements.keep()
      return () => { ({ view, points, guess, scans, active, online, shut } = saved); demands = Float64Array.from(saved.demands); held = Float64Array.from(saved.held); margins = new Map(saved.margins); restoreMonitor(); restoreElements() }
    },
    saveState: cgState,
    loadState: (s: ReturnType<typeof cgState>) => {
      ;({ demands, margins, scans } = s)
      online = s.online ?? online // absent in a state saved before a producer could flow again: those on line at the start
      monitor.loadState(s.monitor); elements.loadState(s.elements)
      active = flowing()
      if (s.faults !== undefined) faults.loadState(s.faults)
      if ((s.armed === undefined) !== (armed === undefined)) unsupported('no case', `a state of ${plantId} ${s.armed === undefined ? 'without' : 'with'} shutdown logic in a field ${armed === undefined ? 'without' : 'with'} it`)
      if (s.armed !== undefined) { measurement.loadState(s.armed.measurement); armed!.safety.loadState(s.armed.safety) }
      chokeStates = new Map(s.chokeLoops ?? [])
      if (s.operator !== undefined) operator.loadState(s.operator) // absent in a state saved before the operator's side
      guess = s.guess; evaluate(held); guess = s.guess
    },
    // D2-42: on or off line at this instant; a producer brought on line takes P01's travel and demand (all producers
    // are identical on one curve, so P01's solved rf1 travel passes the plateau rate while the chokes stay critical).
    step: (s, y) => {
      const next = onLine(s.online)
      for (const k of next) if (!active.includes(k)) { y[travelAt[k]!] = y[travelAt[0]!]!; demands[k] = demands[0]!; chokeStates.delete(k) }
      online = next
      active = flowing()
    },
    wells: () => points.map(p => ({ wellId: p.wellId, rate_Sm3_per_s: p.rate_Sm3_per_s, target_Sm3_per_s: target, regime: p.regime, pressureRatio_fraction: view!.state.pressure_Pa / p.wellheadPressure_Pa })),
    observe: from => { truth = from },
    arm: (arming, from) => {
      if (armed !== undefined) unsupported('a later case', `${plantId} armed twice`)
      const received = (lbTag: string) => from.read(`status.${lbTag}`) === 1
      const at = armPlatform('carl-gustaf', arming, elements, alarms.bindings, { computes: v => v === `pressure.${manifold.tag}` || v.startsWith('pressure.OP01.C.'), mpPressureHeld: false, given }, scanPeriod_s, received, faults.on)
      truth = from; measurement = at.measurement
      armed = { safety: at.safety }
    },
    distances: () => (truth === undefined ? [] : [...alarms.limits(), ...(armed?.safety.limits() ?? [])].map(({ variableId, limit }) => ({ variableId, limit, value: truth!.read(variableId) }))),
    safety: () => ({ nodes: armed?.safety.records() ?? [], valves: elements.valves() }),
    criticality: () => [...margins].map(([wellId, m]) => ({ wellId, ...m })),
    gammaStates: () => points.filter(p => p.rate_Sm3_per_s > 0).map(p => gasGamma(`${chokes[wells.findIndex(w => w.wellId === p.wellId)]!.tag} inlet`, wellFace, stateAtPT(wellFace, p.flow.component_mol_per_s, p.wellheadPressure_Pa, p.wellheadTemperature_K, false))),
  }
  return {
    plantId, process: 'cg-wells-f2', ports: config.ports, size: layout.size, steady,
    state: () => Float64Array.from(held),
    setState: y => {
      held = Float64Array.from(y)
      shut = travelAt.map(o => y[o] === 0)
      follow()
    },
    evaluate: (_, y) => evaluate(y),
    derivative: () => { throw new Error('unsupported: an F2 platform takes its derivative through portDerivative') },
    portVolume: portId => (portId === prodOut.portId && view !== undefined ? { ...portStateOf(plantId, portId, view), portValve: { valveTag: esdv, open: !elements.closed(esdv), travel_fraction: elements.travel(esdv) } } : unsupportedPort(plantId, portId)),
    portDerivative,
    scan: (t_s, emit) => {
      scans++; points.forEach((p, j) => monitor.record(chokes[active[j]!]!.tag, gasMassFractionAt(p), scans, false))
      if (armed !== undefined) points.forEach((p, j) => { if (p.regime === 'shut') return; const m = margins.get(p.wellId), x = margin(p, active[j]!); margins.set(p.wellId, { minimum_fraction: Math.min(m?.minimum_fraction ?? x, x), lost_s: m?.lost_s ?? (x <= 0 ? t_s : undefined) }) })
      // The elements at this scan, the nodes on this scan's indications; a producer whose master and wing are
      // both off travel 0 flows from this scan on, one with either at 0 is shut in.
      elements.at(t_s); faults.take(t_s)
      if (truth !== undefined) measurement.sample(t_s, truth)
      operator.take(t_s, emit)
      armed?.safety.scan(t_s)
      for (const [k, s] of chokeStates) demands[k] = scanPosition(chokeLoops[k]!, s, scanPeriod_s)
      follow()
      elements.supervise()
      operator.scan(t_s, { indication: measurement.read, conflict: elements.conflicts, latch: tag => armed?.safety.latch(tag), cause: id => armed?.safety.cause(id) === true, given }, emit)
    },
    values: { read: variableId => (variableId.startsWith('status.') ? Number(armed?.safety.latch(variableId.slice('status.'.length))?.latched === true) : variableId === `pressure.${manifold.tag}` && view !== undefined ? view.state.pressure_Pa : unsupportedPort(plantId, variableId)) },
    truth: () => ({ pressures_Pa: view === undefined ? {} : { [manifold.tag]: view.state.pressure_Pa }, 
      values: view === undefined ? [] : [variableValue(`pressure.${manifold.tag}`, view.state.pressure_Pa)],
      loops: chokeLoops.map((l, k) => ({ loopTag: l.loopTag, variableId: `travel.${l.valveTag}` as const, volumeId: l.valveTag, unit: '1', rangeLow: l.setPointRangeLow_si, rangeHigh: l.setPointRangeHigh_si, setPoint: chokeState(k).setPoint, mode: chokeState(k).mode, output_fraction: chokeState(k).output })),
      valves: [...chokes.map((c, k) => ({ tag: c.tag, travel_fraction: held[travelAt[k]!]! })), ...elementTruths(elements, holding)],
      shutdowns: shutdownTruths(armed?.safety.shutdown),
      alarms: alarms.truth(),
    }),
    ...f2Idle(plantId), write: operator.write, fault: faults.command, acknowledge: operator.acknowledge,
  }
  /** The inlet gas mass fraction at the producer's point, linear in rate between the curve's points (as its other props). */
  function gasMassFractionAt(p: WellPoint): number { return curveAt(curve, p.rate_Sm3_per_s).gasMassFraction }
}
