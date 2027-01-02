// Silvia at F2 in a connected field (NUM, case-RC-47 join): the slug catcher 20VA005 (`vessel`) behind the port the
// line arrives at, HX-6 at its point duty, the MP separator 20VA002 (`weir-vessel`, OE-06 boot) and the rest of the
// Silvia train at F0 (train/boundary.ts) with its crossings at 20VA002 and 27VG001 (D2-08, D2-12). Outlets: 20PV5001
// with the direction-only 20NRV5001 to 27VG001 at its held pressure (D2-14); the held-drop liquid valves (W-17), each
// drop live until the start and frozen there; 20LV5002 and 20LV2002, which discharge to boundaries with no stated
// pressure, by Q = Q_ref f(h)/f(h_ref) at the point's hot-reference outlet flow and h_ref = 0.8 (D2-24, D2-26, W2-26); 20VA002's gas to F0 at the MP set point (`MP p held (W2-23)`, D2-17: in
// the steady solve its rate is the unknown that holds 20VA002 at the set point; in the run it is held at that rate,
// or, with `mpPressureHeld` (RC-52, D2-40), it is the algebraic unknown that keeps dp/dt = 0 at every evaluation).
// Armed (RC-53, RC-14; D2-66, Q-RC53-HOLD): the hold is direction-only, its mode switched at accepted states only
// (`mpHoldNext`): held, the draw is the D2-40 unknown, never below 0 (20PIC2001 closing); floating, the draw is 0 and
// p is live. Unarmed runs (RC-47, RC-52) take D2-40's form unchanged. Five CA loops on the scan; measurement is truth sampled at the scan. F0 is solved inside f in the steady residual
// and held per accepted step in integration, as is the direction-only check (interfaces §1, §4; SE-04). PRC-01
// (interfaces §2): every F2 draw (composition, h, ρ, γ) and what is read of it (the energy key's c_p, D2-24's Q_ref)
// is on the volume's face; D2-28's stream families apply to the F0 train's outlets only.
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { one } from '../../blocks/reader.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { chokeTravelDerivative, inherentCharacteristic, travelAtScan } from '../equipment/choke.ts'
import { heaterAt, heaterOf, heaterOutlet } from '../equipment/heater.ts'
import { slugCatcherGeometry, slugCatcherLevels } from '../equipment/slug-catcher.ts'
import { seriesShare, type FailAction } from '../equipment/on-off-valve.ts'
import { directionOnlyLabel, directionOnlySetting, directionOnlyUpdate, gasLinkFlow, heldDropLiquid, heldDropLiquidFlow, type DirectionOnlyState, type GasLink } from '../equipment/valve.ts'
import { compartmentVolume, vesselGeometry, vesselLevels } from '../equipment/vessel.ts'
import { f2InventoryDerivative, f2StateLayout, type F0Boundary, type F0BoundaryCrossing, type F2InventoryView, type InventoryFlow } from '../inventory/f2-types.ts'
import { drawLayer, drawPhase, f2InventoryStart, f2InventoryView } from '../inventory/inventory-f2.ts'
import { applyWrite, loopRow, rc47LoopTags, scanController, startController, validateWrite, valveDemands, type ControllerState } from '../logic/controllers.ts'
import { createAlarmList } from '../logic/alarm-list.ts'
import type { AlarmRecord } from '../logic/alarms.ts'
import { drainValveRefusal, inletChokeMinimumTravel, permissiveRefusal } from '../logic/permissives.ts'
import { createMeasurement, type Measurement } from '../measurement/measurement.ts'
import { controlNodeScanPeriodAtPin } from '../logic/inputs.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { recordPresenceMismatches, replayPresenceMismatches, stateAtPT, type FlashState, type LoggedState, type PresenceMismatch } from '../properties/uv.ts'
import { goesOn, holdWarnings, inVolume, replayWarnings, type ValidityWarning } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { trainInputsAt } from './inputs.ts'
import type { ProcessValues, SubnetworkPort } from './subsystem.ts'
import { variableValue } from './variables.ts'
import { solveF0WithBoundaries, type F0Solution, type TrainEntry } from './train/boundary.ts'
import { assembleTrain, gasRoute } from './train/topology.ts'
import { components, f2Idle, streamFaceOf, molesOf, faceOf, fieldStream, gasGamma, heatCapacityFlow, massOf, negate, openingRoot, portStateOf, travelStops, travelValve, unsupportedPort, type F2Context, type F2Platform, type F2Steady, type HandValve } from './subsystem-f2.ts'
import { createFaultSide } from './subsystem-f2-faults.ts'
import { createOperatorSide, elementTarget, elementTruths, refuseWrite, shutdownTarget, shutdownTruths, type OperatorTarget } from './subsystem-f2-operator.ts'
import { silviaOnOffTags } from '../equipment/on-off-valve.ts'
import { armPlatform, createPlatformElements } from './subsystem-f2-safety.ts'
import { directionOnlyHoldLabel, heldPressureDraw, heldPressureRate, heldStateAt, mpHoldNext, referenceValue, silviaFeedAt, type MpHoldMode, type MpHoldSwitch } from './subsystem-f2-silvia-held.ts'
import { givenInputsOf } from '../logic/ce.ts'
import { createGivenSignals } from '../logic/given-signals.ts'
import type { PlatformSafety } from '../logic/safety-node.ts'

/** D2-26: h_ref of 20LV5002 and 20LV2002, the duty opening of a linear valve sized at C_max = 1.25 × C at duty
 * (connections/hub-inlet-and-slug-catcher.md, Equipment and sizing basis; systems/separation/mp-lp-separators.md,
 * Selected values; both outside this module's headings). */
const referenceOpening = 1 / 1.25 // xbuild:literal derived h_ref = 1/1.25 (owner D2-26, CR-44 item 6)
/** D2-24's label on the two outlets to boundaries with no stated pressure. */
export const referenceReferencedLabel = 'reference-referenced (W-17, W2-26)'
type Row = Readonly<Record<string, unknown>>
const tank = (tag: string): Row => one([...op01SHubInlet.get('valves'), ...op01SMpSeparator.get('valves')] as ReadonlyArray<Row>, r => r.tag === tag || `OP01.S.${String(r.tag)}` === tag, `valve row ${tag}`)

/** F0 solutions kept for reuse at bit-identical entries (numerical setting, perf-props). */
const f0Kept = 4 // xbuild:literal numerical: F0 solutions kept

/** Silvia's F2 platform at `pointId`; its own wells enter 20VA001 at `feed` (the S1 boundary stream at Silvia's point). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createSilviaF2 = (config: { readonly plantId: string; readonly ports: ReadonlyArray<SubnetworkPort>; readonly inletPortId: string; readonly feed: { readonly streamId: string; readonly fieldLifePoint: string }; readonly mpPressureHeld?: true | undefined; readonly alarms?: ReadonlyArray<AlarmRecord> | undefined }, context: F2Context): F2Platform => {
  const { plantId, feed } = config, { table, pointId, flash, scales } = context
  const nc = components().length
  const [slug, mp] = ['OP01.S.20VA005', 'OP01.S.20VA002'] as const
  const g5 = slugCatcherGeometry(slug), g2 = vesselGeometry(mp)
  const boot = g2.boot ?? unsupportedPort(plantId, `the OE-06 boot of ${mp}`)
  const bootArea = Math.PI * boot.internalDiameter_m ** 2 / 4 // xbuild:literal circle area
  const full = (c: 'separation' | 'oilBay') => compartmentVolume(g2, c, g2.internalDiameter_m).volume_m3
  const loops = rc47LoopTags.map(loopRow)
  const valveTags = loops.map(l => l.legs[0]!.valveTag)
  if (loops.some(l => l.legs.length !== 1)) throw new Error('unsupported: a split-range RC-47 loop (20LIC2002 is single at the pin)')
  const layout = f2StateLayout([{ volumeId: slug, kind: 'vessel', nc, volume_m3: compartmentVolume(g5, 'shell', g5.internalDiameter_m).volume_m3 }, { volumeId: mp, kind: 'weir-vessel', nc, volume_m3: full('separation') + full('oilBay') + bootArea * boot.height_m }], [], valveTags.map(valveTag => ({ valveTag, positioner: false })))
  const [inv5, inv2] = layout.inventories as [typeof layout.inventories[0], typeof layout.inventories[0]]
  const travels = valveTags.map(tag => travelValve(tag, tank(tag))), travelAt = layout.valves.map(v => v.offset)
  const [face5, face2] = [faceOf(table, slug), faceOf(table, mp)]
  const heater = heaterOf('OP01.S.20HA5001', pointId)
  const loopElement = (tag: string) => one([...op01LoopsHubInlet.get('loops'), ...op01LoopsSeparation.get('loops')] as ReadonlyArray<Row>, r => r.loopTag === tag, `loop row ${tag}`)
  const setPoints = loops.map(l => referenceValue(String(loopElement(l.loopTag).setPointRef)))
  const scanPeriod_s = controlNodeScanPeriodAtPin()
  const mpSetPoint = referenceValue(String(loopElement('20PIC2001').setPointRef))
  const alarms = createAlarmList(config.alarms ?? []), operator = createOperatorSide(plantId, alarms, tag => operated(tag))
  let bindings = [...loops.map(l => ({ tag: l.controlledVariableTag, variableId: l.variableId })), ...alarms.bindings]
  // The inlet choke's order outlives a fault on it: `sent` is the last one.
  let sent: number | undefined, chokeFaulted = false
  const inputs = givenInputsOf('silvia'), given = createGivenSignals(inputs.statuses, inputs.groups)
  const faults = createFaultSide(plantId, () => measurement, tag => {
    if (tag === inletChoke?.valveTag) return { failAction: 'fail-in-place', travel: inletChoke.travel, set: fault => {
      sent ??= inletChoke!.travel(); chokeFaulted = fault !== undefined
      inletChoke!.move(chokeFaulted ? inletChoke!.travel() : sent)
    } }
    const control = valveTags.includes(tag), failAction = control ? tank(tag).failAction as FailAction : elements.failAction(tag)
    return failAction === undefined ? undefined : { failAction, travel: () => (control ? travel(tag) : elements.travel(tag)), ...(control ? {} : { set: (fault, t_s, size) => elements.fail(tag, fault, t_s, size), stopsShort: true }) }
  }, given)
  const driven = (tag: string) => faults.demand(tag, demands.get(tag) ?? NaN)
  let measurement: Measurement = faults.on(createMeasurement(bindings))
  // interfaces-rc53: every shutdown, blowdown and isolation valve and HX-6 as final elements; no node scans before `arm`.
  const [xv1, xv2, xv3, xv4, xv5, xv6, xv7, xv9] = ['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5003', 'OP01.S.20XV5004', 'OP01.S.20XV5005', 'OP01.S.20XV5006', 'OP01.S.20XV5007', 'OP01.S.20XV5009'] as const // those the process here flows through
  const elements = createPlatformElements([...new Set([xv1, xv2, xv3, xv4, xv5, xv6, xv7, xv9, ...silviaOnOffTags()])], heater.heaterTag, scanPeriod_s)
  let truth: ProcessValues | undefined, inletChoke: HandValve | undefined // both from the field, at the start
  const holding = (tag: string) => armed?.safety.holding(tag) ?? []
  /** What a permissive reads: the transmitters, a valve's open limit switch, a loop in auto (`BA`). */
  const permissiveRead = (tag: string): number | undefined => {
    if (tag.endsWith('.BA')) return Number(controllers?.[loops.findIndex(l => `${l.loopTag}.BA` === tag)]?.mode === 'auto')
    if (!tag.endsWith('.BCH')) return inletChoke === undefined || measurement.read(tag).quality !== undefined ? undefined : measurement.read(tag).value
    return Number(elements.port.status(tag, elements.now()))
  }
  const openPermissives: Readonly<Record<string, string>> = { [xv3]: '20XV5003-restart', [xv4]: '20XV5004-open', [xv7]: '20XV5007-open' }
  /** What takes the operator's commands: the five loops, the on/off valves and the heater, and the inlet choke by hand. */
  const operated = (tag: string): OperatorTarget | undefined => {
    const k = loops.findIndex(l => l.loopTag === tag), state = controllers?.[k]
    if (state !== undefined) return { validate: command => validateWrite(loops[k]!, command, state.externalSetPoint), apply: command => { applyWrite(loops[k]!, state, command, measurement.read(loops[k]!.controlledVariableTag)); return loops[k]!.variableId } }
    if (tag !== inletChoke?.valveTag) return shutdownTarget(armed?.safety.shutdown, tag) ?? elementTarget(elements, tag, holding, valve => (openPermissives[valve] === undefined ? drainValveRefusal(valve) : permissiveRefusal(openPermissives[valve]!, permissiveRead, pointId)))
    return {
      validate: command => {
        if (command.kind !== 'opening') return refuseWrite('mode-not-allowed', `${tag} is set by hand; it takes no ${command.kind} command`)
        if (!(command.value >= 0 && command.value <= 1)) return refuseWrite('out-of-range', `${tag} opening ${command.value} is outside 0–1`)
        const term = command.value <= inletChokeMinimumTravel() ? undefined : permissiveRefusal('20HV5001-ramp', permissiveRead, pointId)
        return term === undefined ? { ok: true } : refuseWrite('ramp-permissive-false', `${tag} may not open past its minimum travel: ${term} is not where its permissive needs it`)
      },
      apply: command => { if (command.kind === 'opening') { sent = command.value; if (!chokeFaulted) inletChoke!.move(sent) } return undefined },
    }
  }
  let armed: { readonly truth: ProcessValues; readonly safety: PlatformSafety } | undefined
  const condensate = { valveTag: 'OP01.S.20LV5001', label: 'held-drop (W-17)' as const, capacity_m3_per_s: op01SHubInlet.get('liquidOutletCapacity_m3_per_s'), max_m3_per_s: 0 }
  // The F0 train at Silvia's point, its recycles at this point's rates where the field hot reference states them.
  const s1 = trainInputsAt(feed.streamId, feed.fieldLifePoint, loadPropertyTable())
  const recycles = new Set(s1.recycleValveTags)
  const s2Streams = (op01FieldHotReference.get('fieldStreams') as ReadonlyArray<{ streamId: string; tag: string; pointId: string; massFlow_kg_per_s: number; pressure_Pa: number; temperature_K: number; moleFraction_mol_per_mol: number[] }>).filter(s => s.pointId === pointId)
  const streams = s1.streams.map(s => { const at = recycles.has(s.tag) ? s2Streams.find(x => x.streamId === s.streamId) : undefined; return at === undefined ? s : { ...s, massFlow_kg_per_s: at.massFlow_kg_per_s, moleFraction_mol_per_mol: at.moleFraction_mol_per_mol } })
  const train = assembleTrain({ ...s1, streams })
  const held = (node: string) => heldStateAt(node, pointId, feed.fieldLifePoint)
  const trainFace = (volumeId: string, streamId?: string) => (streamId === undefined ? faceOf(table, volumeId) : streamFaceOf(table, volumeId, streamId))
  const silviaFeed = silviaFeedAt(feed, pointId, table)
  const feedEntry: TrainEntry = { streamId: feed.streamId, to: train.entry.to, component_mol_per_s: silviaFeed.moles, enthalpy_W: silviaFeed.state.H_J }
  const [p27, p3] = [held('27VG001').pressure_Pa, held('20VA003').pressure_Pa]
  const gasLink: GasLink = { linkId: '20PV5001-link', elements: ['OP01.S.20PV5001', 'OP01.S.20NRV5001'], downstream: 'f0-held', check: { valveTag: 'OP01.S.20NRV5001', label: directionOnlyLabel, setting: directionOnlySetting } }
  const drops = new Map<string, number>() // frozen at the start
  const downstreamOf: Readonly<Record<string, () => number>> = { 'OP01.S.20LV5001': () => v2!.state.pressure_Pa, '20LV2001': () => p3 }
  const dropOf = (tag: string, upstream: number): number => drops.get(tag) ?? upstream - downstreamOf[tag]!()
  const references = new Map<string, { readonly flow_m3_per_s: number; readonly opening_fraction: number; readonly characteristic: string }>()
  /** D2-24: Q_ref (the point's hot-reference outlet stream, its phase density on the volume's face, PRC-01) and h_ref
   * (owner D2-26: the duty opening of the sizing rule C_max = 1.25 × C at duty on a linear valve; no block key carries 1.25). */
  const referenceOf = (tag: string, volumeId: string, phase: 'aqueous') => references.get(tag) ?? (() => {
    const s = fieldStream(streamOf[tag]!, pointId), face = faceOf(table, volumeId), characteristic = String(tank(tag).characteristic)
    if (characteristic !== 'linear') throw new Error(`unsupported: D2-26's h_ref is the linear duty opening; ${tag} is ${characteristic}`)
    const ref = { flow_m3_per_s: s.massFlow_kg_per_s / face.propertyAt(phase, 'density_kg_per_m3', s.pressure_Pa, s.temperature_K), opening_fraction: referenceOpening, characteristic }
    references.set(tag, ref)
    return ref
  })()
  let v5: F2InventoryView | undefined, v2: F2InventoryView | undefined, weir_m3_per_s = 0, waterInBay_m3 = 0, y: Float64Array = new Float64Array(layout.size)
  let guesses = [{ pressure_Pa: NaN, temperature_K: NaN }, { pressure_Pa: NaN, temperature_K: NaN }]
  let demands = new Map<string, number>(), outputs = new Float64Array(loops.length), mpGas_mol_per_s = NaN, controllers: ControllerState[] | undefined
  let check: DirectionOnlyState = { open: true, switches: 0, reverseBlocked: false }, steadyMode = false, f0: F0Solution | undefined, last: ReturnType<typeof outflows> | undefined
  const run = { min: Infinity, max: -Infinity }
  let shut: ReadonlyArray<boolean> = [] // the control valves at rest shut at the last scan
  // D2-66 (armed only): the hold's mode, its switches, the highest p while floating, the last evaluation's rest of 20VA002.
  let hold: { mode: MpHoldMode; switches: ReadonlyArray<MpHoldSwitch>; floatingMax_Pa?: number | undefined } = { mode: 'held', switches: [] }, lastRest: InventoryFlow | undefined
  const evaluate = (yy: Float64Array) => {
    y = yy
    v5 = f2InventoryView(inv5, yy, face5, guesses[0]!, flash, liquids => { const l = slugCatcherLevels(g5, liquids); return { level: l.level_m, interfaceLevel: l.interfaceLevel_m } })
    v2 = f2InventoryView(inv2, yy, face2, guesses[1]!, flash, liquids => {
      const l = vesselLevels(g2, { separationOil_m3: liquids.oil_m3, separationAqueous_m3: liquids.aqueous_m3, oilBay_m3: liquids.oilBay_m3! })
      weir_m3_per_s = l.weirFlow_m3_per_s; waterInBay_m3 = l.waterInBay_m3
      return { level: l.level_m, interfaceLevel: l.interfaceLevel_m, oilBayLevel: l.oilBayLevel_m }
    })
    guesses = [v5, v2].map(v => ({ pressure_Pa: v!.state.pressure_Pa, temperature_K: v!.state.temperature_K }))
  }
  const phaseOf = (v: F2InventoryView, phase: 'gas' | 'oil' | 'aqueous') => v.state.phases.find(p => p.phase === phase) ?? unsupportedPort(plantId, `${phase} in ${v.volumeId}`)
  /** A liquid valve's C f(h) with an on/off valve of `inSeries_m2` in its line, over that without. */
  const share = (tag: string, h: number, inSeries_m2: number) => seriesShare(Number(tank(tag).flowCoefficientMax_m2) * inherentCharacteristic(String(tank(tag).characteristic), h), inSeries_m2)
  const liquid = (tag: string, v: F2InventoryView, phase: 'oil' | 'aqueous', h: number, inSeries_m2 = Infinity, held_mol?: number) =>
    drawLayer(v, phase, h, density => heldDropLiquidFlow(heldDropLiquid(tag, dropOf(tag, v.state.pressure_Pa)), h, density) * share(tag, h, inSeries_m2), held_mol)
  const referenced = (tag: string, v: F2InventoryView, h: number, inSeries_m2 = Infinity) => {
    const ref = referenceOf(tag, v.volumeId, 'aqueous')
    return drawLayer(v, 'aqueous', h, () => ref.flow_m3_per_s * inherentCharacteristic(ref.characteristic, h) / inherentCharacteristic(ref.characteristic, ref.opening_fraction) * share(tag, h, inSeries_m2))
  }
  const travel = (tag: string) => { const k = valveTags.indexOf(tag); return shut[k] === true ? 0 : y[travelAt[k]!]! }
  /** Where water has run over the weir (validity.ts, `water-over-weir`): the oil outlet draws oil and water by their volumes in the bay. */
  const mixedBay = (v: F2InventoryView) => inVolume(v.volumeId, () => {
    const at = { oil: v.state.phases.find(p => p.phase === 'oil'), aqueous: phaseOf(v, 'aqueous') }, bay_mol = y[inv2.offset + nc + 1]!
    const oil_m3 = at.oil === undefined ? 0 : Math.min(Math.max(bay_mol, 0), at.oil.moles) * at.oil.molarVolume_m3_per_mol, share = oil_m3 / (oil_m3 + waterInBay_m3)
    const density = share * (at.oil?.massDensity_kg_per_m3 ?? 0) + (1 - share) * at.aqueous.massDensity_kg_per_m3, tag = '20LV2001'
    const q = heldDropLiquidFlow(heldDropLiquid(tag, dropOf(tag, v.state.pressure_Pa)), travel(tag), density)
    const oil = at.oil === undefined || share === 0 ? noFlow(nc) : drawPhase(v.state, 'oil', q * share / at.oil.molarVolume_m3_per_mol, bay_mol)
    const water = drawPhase(v.state, 'aqueous', q * (1 - share) / at.aqueous.molarVolume_m3_per_mol, waterInBay_m3 / at.aqueous.molarVolume_m3_per_mol)
    return { oil, all: { component_mol_per_s: oil.component_mol_per_s.map((n, i) => n + water.component_mol_per_s[i]!), enthalpy_W: oil.enthalpy_W + water.enthalpy_W } }
  })
  const drawGas = (v: F2InventoryView, rate_mol_per_s: number) => inVolume(v.volumeId, () => drawPhase(v.state, 'gas', rate_mol_per_s))
  const outflows = () => {
    const [a, b] = [v5!, v2!]
    const holdsGas = a.state.phases.some(p => p.phase === 'gas'), gas = holdsGas ? gasLinkFlow(gasLink, travel('OP01.S.20PV5001'), { state: a.state, face: face5 }, p27, check) : 0
    // 20XV5007 and, at the far end of the pipe, 20XV5009 in series with 20PV5001: with one closed the link carries nothing.
    // Open they add no loss: their rows have no flow coefficient.
    const pv = elements.closed(xv7) || elements.closed(xv9) ? noFlow(nc) : drawGas(a, holdsGas ? gas / phaseOf(a, 'gas').molarMass_kg_per_mol : 0)
    // 20XV5001 and 20XV5002 in series with 20LV5001 and 20LV5002: closed, the link carries nothing (no law evaluated).
    const oil5 = elements.closed(xv1) ? noFlow(nc) : liquid('OP01.S.20LV5001', a, 'oil', travel('OP01.S.20LV5001'), elements.coefficient_m2(xv1)), aq5 = elements.closed(xv2) ? noFlow(nc) : referenced('OP01.S.20LV5002', a, travel('OP01.S.20LV5002'), elements.coefficient_m2(xv2))
    const bayOil2 = waterInBay_m3 > 0 ? noFlow(nc) : liquid('20LV2001', b, 'oil', travel('20LV2001'), Infinity, y[inv2.offset + nc + 1]!)
    const { oil: bayOut, all: oil2 } = waterInBay_m3 > 0 ? mixedBay(b) : { oil: bayOil2, all: bayOil2 }, water2 = referenced('20LV2002', b, travel('20LV2002'))
    const mpGas = drawGas(b, mpGas_mol_per_s)
    return { pv, oil5, aq5, oil2, bayOut, water2, mpGas, heated: heaterOutlet(heaterAt(heater, elements.heaterTrip(), elements.now()), negate(oil5), oil5.drawnShare) }
  }
  const entries = (o: ReturnType<typeof outflows>): TrainEntry[] => [feedEntry,
    { streamId: '20PV5001-gas', to: '27VG001', ...negate(o.pv) }, { streamId: '20VA002-gas', to: gasRoute(s1, 'mp-gas').id, ...negate(o.mpGas) },
    { streamId: '20VA002-oil', to: '20VA003', ...negate(o.oil2) }, { streamId: '20VA002-water', to: 'mp-water', ...negate(o.water2) }]
  // perf-props (D2-36): the F0 solve is a pure function of its entries (train, faces and held states are fixed at the
  // point), so where every entry is bit-identical (Object.is per value) to one of the last solves' (`f0Kept`; the slug
  // catcher's warm-started UV solve cycles at round-off between two roots, so its gas entry alternates), that solution
  // is reused unchanged, its presence-log entries replayed: the F0 hold per accepted step at a state that has not moved,
  // and the steady residual's repeats.
  type F0Memo = { readonly entries: ReadonlyArray<TrainEntry>; readonly solution: F0Solution; readonly mismatches: ReadonlyArray<PresenceMismatch>; readonly states: ReadonlyArray<LoggedState>; readonly warnings: ReadonlyArray<ValidityWarning> }
  let f0Memo: ReadonlyArray<F0Memo> = []
  const sameEntries = (a: ReadonlyArray<TrainEntry>, b: ReadonlyArray<TrainEntry>) => a.length === b.length && a.every((e, k) => {
    const f = b[k]!
    return e.streamId === f.streamId && e.to === f.to && Object.is(e.enthalpy_W, f.enthalpy_W) && e.component_mol_per_s.length === f.component_mol_per_s.length && e.component_mol_per_s.every((v, i) => Object.is(v, f.component_mol_per_s[i]))
  })
  const solveF0 = (o: ReturnType<typeof outflows>) => {
    const e = entries(o), hit = f0Memo.find(m => sameEntries(m.entries, e))
    if (hit !== undefined) { replayPresenceMismatches(hit.mismatches, hit.states); replayWarnings(hit.warnings); return hit.solution }
    const { value: { value: solution, mismatches, states }, warnings } = holdWarnings(() => recordPresenceMismatches(() => solveF0WithBoundaries(train, e, [mp, 'OP01.S.27VG001'], trainFace, held)))
    replayWarnings(warnings)
    f0Memo = [{ entries: e, solution, mismatches, states, warnings }, ...f0Memo.slice(0, f0Kept - 1)]
    return solution
  }
  const values = {
    read: (id: string): number => {
      const [kind, volumeId] = [id.slice(0, id.indexOf('.')), id.slice(id.indexOf('.') + 1)]
      if (kind === 'travel') return travel(volumeId)
      if (kind === 'status') return Number(armed?.safety.latch(volumeId)?.latched === true)
      const v = volumeId === slug ? v5 : volumeId === mp ? v2 : undefined
      if (v === undefined) return unsupportedPort(plantId, id)
      if (kind === 'pressure') return v.state.pressure_Pa
      const lv = v.levels_m!, read = kind === 'level' ? lv.level : kind === 'interfaceLevel' ? lv.interfaceLevel : kind === 'oilBayLevel' ? lv.oilBayLevel : undefined
      return read ?? unsupportedPort(plantId, id)
    },
  }
  let crossing: ReadonlyArray<InventoryFlow> = []
  const portDerivative = (_: number, yy: Float64Array, inflows: ReadonlyMap<string, InventoryFlow>, dy: Float64Array) => {
    if (yy !== y) evaluate(yy)
    let o = outflows()
    const solved = steadyMode || f0 === undefined ? (f0 = solveF0(o)) : f0
    const back = solved.crossings.filter(c => c.direction === 'f0-to-f2').map(c => c.flow)
    // D2-40: in the run (after the start, never in the steady residual), the MP gas draw holds 20VA002's p.
    if (config.mpPressureHeld === true && !steadyMode && controllers !== undefined) {
      const rest = [o.heated.flow, o.oil2, o.water2, ...back].reduce((s, f) => ({ component_mol_per_s: s.component_mol_per_s.map((n, i) => n + f.component_mol_per_s[i]!), enthalpy_W: s.enthalpy_W + f.enthalpy_W }), { component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
      if (armed === undefined) mpGas_mol_per_s = heldPressureDraw(face2, Float64Array.from(yy.subarray(inv2.offset, inv2.offset + nc)), yy[inv2.offset + nc]!, inv2.volume_m3, v2!.state, rest, flash)
      else {
        // D2-66: the mode is the accepted state's; held, a rate below 0 within the step draws 0 (no reverse draw).
        lastRest = rest
        mpGas_mol_per_s = hold.mode === 'floating' ? 0 : Math.max(0, heldPressureRate(face2, Float64Array.from(yy.subarray(inv2.offset, inv2.offset + nc)), yy[inv2.offset + nc]!, inv2.volume_m3, v2!.state, rest, flash))
      }
      o = { ...o, mpGas: drawGas(v2!, mpGas_mol_per_s) }
    }
    last = o
    crossing = [o.pv, o.oil5, o.aq5, o.heated.flow, o.mpGas, o.oil2, o.water2, ...back] // the heater's duty is in the difference of oil5 and heated
    f2InventoryDerivative(inv5, [inflows.get(config.inletPortId) ?? unsupportedPort(plantId, config.inletPortId), o.pv, o.oil5, o.aq5], dy)
    const oil = v2!.state.phases.find(p => p.phase === 'oil'), overWeir = weir_m3_per_s === 0 || oil === undefined ? 0 : weir_m3_per_s / oil.molarVolume_m3_per_mol // no oil layer (E-14), no flow over the weir
    f2InventoryDerivative(inv2, [o.heated.flow, o.mpGas, o.oil2, o.water2, ...back], dy, overWeir + o.bayOut.component_mol_per_s.reduce((s, n) => s + n, 0))
    travels.forEach((t, k) => { dy[travelAt[k]!] = chokeTravelDerivative(t, driven(valveTags[k]!), yy[travelAt[k]!]!) })
  }
  const silviaState = () => ({ drops: [...drops], guesses, demands, outputs, mpGas_mol_per_s, controllers, check, hold, lastRest, f0, run, condensateMax_m3_per_s: condensate.max_m3_per_s, elements: elements.saveState(), measurement: measurement.saveState(), operator: operator.saveState(), faults: faults.saveState(), inletChoke: { sent, chokeFaulted }, safety: armed?.safety.saveState() })
  const steady: F2Steady = {
    inventories: layout.inventories,
    openings: [...loops.map((l, k) => ({ valveTag: valveTags[k]!, target: { kind: 'loop' as const, loopTag: l.loopTag } })),
      // D2-17: the MP gas rate that holds 20VA002 at its set point; an interface gap (the target kind has no set-point form).
      { valveTag: '20VA002-gas (MP p held (W2-23))', target: { kind: 'pressure', volumeId: mp, ref: 'op01-design-basis#pressureStacks[volumeId=20VA002].operatingPressure_Pa' as never } }],
    openingResidual: r => {
      loops.forEach((l, k) => { r[k] = (values.read(l.variableId) - setPoints[k]!) / (l.setPointRangeHigh_si - l.setPointRangeLow_si) })
      r[loops.length] = (v2!.state.pressure_Pa - mpSetPoint) / mpSetPoint
    },
    openingReads: [...loops.map(l => (l.variableId.endsWith(slug) ? range(inv5.offset, nc + 1) : range(inv2.offset, nc + 2))), range(inv2.offset, nc + 2)],
    startGuess: (point, yy) => {
      const s5 = fieldStream('20VA005-gas', point), s2 = fieldStream('20VA002-gas', point)
      // Every start level is read unchanged; an absent one raises, naming key, element and point: E-14's absent layer
      // at the start is not built, and no level is defaulted (CR-46: 20VA002's interface level at RC-49; Q-RP3-1 (a)).
      const level = (tag: string, key: 'liquidLevel_m' | 'oilBayLevel_m' | 'interfaceLevel_m'): number => {
        const element = `op01-field-hot-reference#fieldEquipment[tag=${tag},pointId=${point}]`
        const value = one(op01FieldHotReference.get('fieldEquipment') as ReadonlyArray<Row>, e => e.tag === tag && e.pointId === point, element)[key]
        return typeof value === 'number' ? value : unsupported('a deepen- unit (E-14: a layer absent at the start)', `${element}.${key} (absent at the pin)`)
      }
      const shell = (h: number) => compartmentVolume(g5, 'shell', h).volume_m3
      f2InventoryStart(inv5, face5, { pressure_Pa: s5.pressure_Pa, temperature_K: s5.temperature_K, feed_mol_per_mol: fieldStream('line-arrival', point).moleFraction_mol_per_mol, liquids: { aqueous_m3: shell(level(slug, 'interfaceLevel_m')), oil_m3: shell(level(slug, 'liquidLevel_m')) - shell(level(slug, 'interfaceLevel_m')) } }, yy)
      const z = ['20VA002-gas', '20VA002-oil', '20VA002-water'].map(id => fieldStream(id, point)).reduce((sum, s) => sum.map((v, i) => v + molesOf(s.massFlow_kg_per_s, s.moleFraction_mol_per_mol)[i]!), new Float64Array(nc))
      f2InventoryStart(inv2, face2, { pressure_Pa: s2.pressure_Pa, temperature_K: s2.temperature_K, feed_mol_per_mol: Array.from(z, v => v / z.reduce((a, b) => a + b, 0)), liquids: { oil_m3: compartmentVolume(g2, 'separation', level(mp, 'liquidLevel_m')).volume_m3, oilBay_m3: compartmentVolume(g2, 'oilBay', level(mp, 'oilBayLevel_m')).volume_m3, aqueous_m3: bootArea * (boot.height_m + level(mp, 'interfaceLevel_m')) } }, yy)
      guesses = [s5, s2].map(s => ({ pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K }))
      evaluate(yy)
      mpGas_mol_per_s = s2.massFlow_kg_per_s / phaseOf(v2!, 'gas').molarMass_kg_per_mol
      const flowOf = (tag: string) => (h: number) => { yy[travelAt[valveTags.indexOf(tag)]!] = h; return massOf(negate(pick(outflows(), tag))) - fieldStream(streamOf[tag]!, point).massFlow_kg_per_s }
      valveTags.forEach((tag, k) => { yy[travelAt[k]!] = openingRoot(flowOf(tag), tag); outputs[k] = yy[travelAt[k]!]!; demands.set(tag, outputs[k]!) })
    },
    openingGuess: () => Float64Array.from([...(controllers?.map(c => c.output) ?? outputs), mpGas_mol_per_s]),
    applyOpenings: u => {
      loops.forEach((l, k) => { outputs[k] = u[k]!; for (const d of valveDemands(l, u[k]!)) demands.set(d.valveTag, d.demand_fraction) })
      mpGas_mol_per_s = u[loops.length]!
    },
    rowOwner: row => (row < inv2.offset ? `${slug}.${row < nc ? `N[${row}]` : 'U'}` : row < inv2.offset + nc + 2 ? `${mp}.${row - inv2.offset < nc ? `N[${row - inv2.offset}]` : row - inv2.offset === nc ? 'U' : 'bay'}` : `${valveTags[travelAt.indexOf(row)]}.h`),
    scale: () => Float64Array.from({ length: layout.size }, (_, i) => {
      const at = i < inv2.offset ? i : i - inv2.offset
      if (i >= travelAt[0]!) return 1 / travels[travelAt.indexOf(i)]!.strokeTime_s
      return at === nc ? scales.heatCapacity_W_per_K : scales.inflow_mol_per_s
    }),
    blocks: [[0, travelAt[0]!, 0, layout.size], ...travelAt.map(o => [o, o + 1, o, o + 1] as const)],
    ends: { [config.inletPortId]: [[0, inv2.offset]] },
    phaseState: () => [v5, v2].flatMap(v => (v === undefined ? [] : [{ volumeId: v.volumeId, phases: v.state.phases.map(p => p.phase), gasVolumeFraction: v.state.gasVolumeFraction, dry: !v.state.held.phases.some(p => p.phase === 'aqueous'), lineCell: false, temperature_K: v.state.temperature_K }])),
    crossing: () => ({ flows: crossing, heat_W: 0 }),
    balance: () => {
      const o = last!, out = f0!, heatedAt = fieldStream('20HA5001-outlet', pointId)
      return {
        flows: [
          { streamId: '20PV5001-gas', from: 'hub-inlet-train' as const, to: 'silvia-train' as const, flow: negate(o.pv), heatCapacity_W_per_K: heatCapacityFlow(face5, gasOnly(v5!.state), massOf(negate(o.pv))) },
          { streamId: '20LV5002-aqueous', from: 'hub-inlet-train' as const, to: 'outside' as const, flow: negate(o.aq5) },
          { streamId: '20HA5001-outlet', from: 'hub-inlet-train' as const, to: 'silvia-train' as const, flow: o.heated.flow,
            heatCapacity_W_per_K: heatCapacityFlow(face2, stateAtPT(face2, o.heated.flow.component_mol_per_s, heatedAt.pressure_Pa, heatedAt.temperature_K, false), massOf(o.heated.flow)) },
          { streamId: feed.streamId, from: 'outside' as const, to: 'silvia-train' as const, flow: feedEntry, heatCapacity_W_per_K: heatCapacityFlow(silviaFeed.face, silviaFeed.state, massOf(feedEntry)) },
          ...out.boundaryOutflows.map(b => ({ streamId: b.target, from: 'silvia-train' as const, to: 'outside' as const, flow: b.flow })),
        ],
        heats: [{ segment: 'hub-inlet-train' as const, label: 'HX-6 duty', W: o.heated.duty_W }, ...out.heldTemperatureHeat_W.map(q => ({ segment: 'silvia-train' as const, label: `f0HeldTemperatureHeat_W ${q.nodeId}`, W: q.W }))],
      }
    },
    rest: yy => {
      travels.forEach((t, k) => { yy[travelAt[k]!] = travelAtScan(t, driven(valveTags[k]!), yy[travelAt[k]!]!, scanPeriod_s) })
      // Where the run went on over an oil bay outside the oil there is, the bay's share is put back inside it. It is a share
      // of 20VA002's own moles, so no mass moves.
      const bay = inv2.offset + nc + 1
      if (goesOn()) yy[bay] = Math.min(Math.max(yy[bay]!, 0), v2!.state.phases.find(p => p.phase === 'oil')?.moles ?? 0)
    },
    endStops: yy => travelStops(valveTags, travelAt, yy),
    started: () => {
      for (const [tag, v] of [['OP01.S.20LV5001', v5], ['20LV2001', v2]] as const) drops.set(tag, dropOf(tag, v!.state.pressure_Pa))
      measurement.sample(0, truth ?? values)
      controllers = loops.map((l, k) => startController(l, setPoints[k]!, outputs[k]!, measurement.read(l.controlledVariableTag)))
      f0 = solveF0(outflows())
    },
    setSteady: on => { steadyMode = on },
    keep: () => {
      const restoreElements = elements.keep(), saved = { v5, v2, weir_m3_per_s, waterInBay_m3, y: Float64Array.from(y), guesses, demands: new Map(demands), outputs: Float64Array.from(outputs), mpGas_mol_per_s, check, steadyMode, f0, last, run: { ...run }, hold, lastRest, shut }
      return () => { ({ v5, v2, weir_m3_per_s, waterInBay_m3, guesses, mpGas_mol_per_s, check, steadyMode, f0, last, hold, lastRest, shut } = saved); y = Float64Array.from(saved.y); demands = new Map(saved.demands); outputs = Float64Array.from(saved.outputs); Object.assign(run, saved.run); restoreElements() }
    },
    saveState: silviaState,
    loadState: (s: ReturnType<typeof silviaState>) => {
      if ((s.safety === undefined) !== (armed === undefined)) unsupported('no case', `a state of ${plantId} ${s.safety === undefined ? 'without' : 'with'} shutdown logic in a field ${armed === undefined ? 'without' : 'with'} it`)
      drops.clear(); for (const [k, v] of s.drops) drops.set(k, v)
      ;({ demands, outputs, mpGas_mol_per_s, check, hold, lastRest, f0 } = s)
      controllers?.forEach((c, k) => Object.assign(c, s.controllers![k]))
      Object.assign(run, s.run); condensate.max_m3_per_s = s.condensateMax_m3_per_s
      elements.loadState(s.elements); if (s.faults !== undefined) faults.loadState(s.faults)
      if (s.inletChoke !== undefined) ({ sent, chokeFaulted } = s.inletChoke)
      measurement.loadState(s.measurement)
      if (s.operator !== undefined) operator.loadState(s.operator) // absent in a state saved before the operator's side
      if (s.safety !== undefined) armed!.safety.loadState(s.safety)
      guesses = s.guesses; evaluate(y); guesses = s.guesses
    },
    accepted: t_s => {
      check = directionOnlyUpdate(gasLink.check!, check, v5!.state.pressure_Pa, p27)
      if (armed !== undefined && lastRest !== undefined) holdAt(t_s, lastRest)
      f0 = solveF0((last = outflows()))
    },
    lawRecords: () => [],
    donorSides: () => new Int8Array(0),
    gammaStates: () => [gasGamma('20PV5001 inlet', face5, v5!.state), gasGamma('MP gas link (s2s3-mp-sep, 20XV2004, 20NRV2001) inlet', face2, v2!.state)],
    valveRecords: () => ({ opening: { valveTag: 'OP01.S.20PV5001', runMin: run.min, runMax: run.max, now: travel('OP01.S.20PV5001') }, directionOnly: { valveTag: 'OP01.S.20NRV5001', label: directionOnlyLabel, setting: directionOnlySetting, ...check }, mpGas_mol_per_s, heldDrops: Object.fromEntries(drops), f0HeatLog: f0?.heldTemperatureLog ?? [], ...(armed === undefined ? {} : { condensateOutlet: { ...condensate }, mpHold: { label: directionOnlyHoldLabel, boundaryLimited: true as const, setPoint_Pa: mpSetPoint, ...hold, switches: [...hold.switches], pahh: mpPahhWhileFloating } }) }),
    observe: (from, hand) => {
      truth = from; inletChoke = hand[0]
      if (inletChoke === undefined) return
      bindings = [...bindings, { tag: 'OP01.S.20ZT5001', variableId: `travel.${inletChoke.valveTag}` }, { tag: 'OP01.S.20ZT5004', variableId: 'travel.OP01.S.20PV5001' }, { tag: 'OP01.S.20PT5003', variableId: `pressure.${inletChoke.itemId}.arrival` }]
      measurement = faults.on(createMeasurement(bindings))
    },
    // interfaces §13: D2-40's form only (RC-53 and RC-14 run with MP p held; the MP gas link waits for CR-43).
    arm: (arming, live) => {
      if (config.mpPressureHeld !== true) unsupported('CR-43 (the MP gas link)', `arming ${plantId} without MP p held (D2-40)`)
      if (armed !== undefined) unsupported('a later case', `${plantId} armed twice`)
      const at = armPlatform('silvia', arming, elements, bindings, { computes: v => [slug, mp].some(id => v.endsWith(`.${id}`)), mpPressureHeld: true, given }, scanPeriod_s, undefined, faults.on)
      measurement = at.measurement
      armed = { truth: live, safety: at.safety }
    },
    distances: () => (truth === undefined ? [] : [...alarms.limits(), ...(armed?.safety.limits() ?? [])].map(({ variableId, limit }) => ({ variableId, limit, value: truth!.read(variableId) }))),
    safety: () => ({ nodes: armed?.safety.records() ?? [], valves: elements.valves() }),
  }
  /** D2-66 at an accepted state (y, v2 its evaluation): the switch rule, each switch logged; the draw for the next step
   * set from the accepted state's rate (floating: 0). Immutable records, so `keep` restores them by reference. */
  const holdAt = (t_s: number, rest: InventoryFlow) => {
    const p = v2!.state.pressure_Pa
    if (hold.mode === 'floating') hold = { ...hold, floatingMax_Pa: Math.max(hold.floatingMax_Pa ?? p, p) }
    const next = mpHoldNext(hold.mode, p, mpSetPoint, () => heldPressureRate(face2, Float64Array.from(y.subarray(inv2.offset, inv2.offset + nc)), y[inv2.offset + nc]!, inv2.volume_m3, v2!.state, rest, flash))
    if (next.mode === hold.mode) return
    hold = { ...hold, mode: next.mode, switches: [...hold.switches, { t_s, direction: next.mode === 'floating' ? 'held-to-floating' : 'floating-to-held', pressure_Pa: p, rate_mol_per_s: next.rate_mol_per_s! }] }
    mpGas_mol_per_s = next.mode === 'floating' ? 0 : next.rate_mol_per_s!
  }
  const shown = (['pressure', 'level', 'interfaceLevel'] as const).flatMap(kind => [slug, mp].map(id => `${kind}.${id}` as const)).concat(`oilBayLevel.${mp}` as never)
  // 20XV5003 and the two HIPPS valves stand in series, all of one size: the inlet's coefficient is the most closed one's.
  const inletValves = [xv3, xv5, xv6]
  const portValve = (valveTag: string) => ({ valveTag, open: !elements.closed(valveTag), coefficient_m2: elements.coefficient_m2(valveTag) })
  const boundary: F0Boundary = { volumeIds: [mp, 'OP01.S.27VG001'], crossings: (): ReadonlyArray<F0BoundaryCrossing> => f0?.crossings ?? [] }
  return {
    plantId, process: 'silvia-hub-f2' /* the train beyond 20VA002 stays F0 */, ports: config.ports, size: layout.size, steady, f0Boundary: boundary, values,
    state: () => Float64Array.from(y), setState: yy => { y = Float64Array.from(yy); shut = travelAt.map(o => yy[o] === 0) },
    evaluate: (_, yy) => evaluate(yy),
    derivative: () => { throw new Error('unsupported: an F2 platform takes its derivative through portDerivative') },
    portVolume: portId => (portId === config.inletPortId && v5 !== undefined ? { ...portStateOf(plantId, portId, v5), portValve: { ...portValve(xv3), open: inletValves.every(tag => !elements.closed(tag)), coefficient_m2: Math.min(...inletValves.map(tag => elements.coefficient_m2(tag))) }, lineValve: portValve(xv4) } : unsupportedPort(plantId, portId)),
    portDerivative,
    scan: (t_s, emit) => {
      // The elements at this scan, then the operator's commands, then the nodes on this scan's indications (their demands
      // released at it).
      elements.at(t_s); faults.take(t_s)
      measurement.sample(t_s, armed?.truth ?? truth ?? values)
      operator.take(t_s, emit)
      if (armed !== undefined) {
        armed.safety.scan(t_s)
        const oil = v5!.state.phases.find(p => p.phase === 'oil')
        if (oil !== undefined && !elements.closed(xv1)) condensate.max_m3_per_s = Math.max(condensate.max_m3_per_s, heldDropLiquidFlow(heldDropLiquid(condensate.valveTag, dropOf(condensate.valveTag, v5!.state.pressure_Pa)), travel(condensate.valveTag), oil.massDensity_kg_per_m3))
      }
      // A loop without its reading holds its output.
      controllers?.forEach((c, k) => { if (measurement.read(loops[k]!.controlledVariableTag).quality !== 'unavailable') scanController(loops[k]!, c, measurement.read(loops[k]!.controlledVariableTag), scanPeriod_s); outputs[k] = c.output })
      loops.forEach((l, k) => { for (const d of valveDemands(l, outputs[k]!)) demands.set(d.valveTag, d.demand_fraction) })
      elements.supervise()
      operator.scan(t_s, { indication: measurement.read, conflict: elements.conflicts, latch: tag => armed?.safety.latch(tag), cause: id => armed?.safety.cause(id) === true, given }, emit)
      const h = travel('OP01.S.20PV5001')
      run.min = Math.min(run.min, h); run.max = Math.max(run.max, h)
    },
    truth: () => ({ pressures_Pa: v5 === undefined ? ({} as Readonly<Record<string, number>>) : { [slug]: v5.state.pressure_Pa, [mp]: v2!.state.pressure_Pa }, 
      values: v5 === undefined ? [] : shown.map(id => variableValue(id, values.read(id))),
      loops: loops.map((l, k) => ({ loopTag: l.loopTag, variableId: l.variableId, volumeId: l.variableId.slice(l.variableId.indexOf('.') + 1), unit: String(loopElement(l.loopTag).unit), rangeLow: l.setPointRangeLow_si, rangeHigh: l.setPointRangeHigh_si, setPoint: controllers?.[k]?.setPoint ?? setPoints[k]!, ...(controllers?.[k]?.externalSetPoint === undefined ? {} : { externalSetPoint: controllers[k]!.externalSetPoint }), mode: controllers?.[k]?.mode ?? 'auto', output_fraction: outputs[k]! })),
      valves: [...valveTags.map(tag => ({ tag, travel_fraction: travel(tag) })), ...(inletChoke === undefined ? [] : [{ tag: inletChoke.valveTag, travel_fraction: inletChoke.travel() }]), ...elementTruths(elements, holding)],
      shutdowns: shutdownTruths(armed?.safety.shutdown),
      drives: [{ tag: heater.heaterTag, running: elements.heaterTrip().trippedAt_s === undefined, heldBy: holding(heater.heaterTag) }],
      alarms: alarms.truth(),
    }),
    ...f2Idle(plantId), write: operator.write, fault: faults.command, acknowledge: operator.acknowledge,
  }
}
/** D2-66: whether the 20VA002 PAHH row reads the floating p. It does not: the row binds 20PT2002 by an S1 stack key
 * (op01-design-basis#pressureStacks[volumeId=20VA002].tripHighPressure_Pa), which injection.ts `tripBindingOf` does not
 * bind, and a node's rows are compiled once at arm (ce.ts `s2BindingOf`); the row stays `MP p held (W2-23)`. */
const mpPahhWhileFloating = 'not evaluated while floating: 20PT2002 is bound by an S1 stack key that tripBindingOf does not bind, and rows compile once at arm; the row stays MP p held (W2-23), boundary-limited; floatingMax_Pa is logged for comparison'
const range = (start: number, length: number) => Array.from({ length }, (_, i) => start + i)
const streamOf: Readonly<Record<string, string>> = { 'OP01.S.20PV5001': '20VA005-gas', 'OP01.S.20LV5001': '20VA005-condensate', 'OP01.S.20LV5002': '20VA005-aqueous', '20LV2001': '20VA002-oil', '20LV2002': '20VA002-water' }
const pick = (o: { pv: InventoryFlow; oil5: InventoryFlow; aq5: InventoryFlow; oil2: InventoryFlow; water2: InventoryFlow }, tag: string): InventoryFlow =>
  ({ 'OP01.S.20PV5001': o.pv, 'OP01.S.20LV5001': o.oil5, 'OP01.S.20LV5002': o.aq5, '20LV2001': o.oil2, '20LV2002': o.water2 } as Record<string, InventoryFlow>)[tag]!
const noFlow = (nc: number): InventoryFlow => ({ component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
const gasOnly = (state: FlashState): FlashState => ({ ...state, phases: state.phases.filter(p => p.phase === 'gas') })
