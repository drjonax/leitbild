// Silvia with her separation as joined parts (silvia/separation.ts) in place of subsystem-f2-silvia.ts's one detailed
// separator and steady train: live pressure in 20VA001, 20VA002 and 20VA003, levels there and in the coalescer. The
// slug catcher stays in the field's solver (silvia/hub-inlet.ts); the parts step 0.1 s at each scan, also at the scans
// inside a long step, so that every limit, relief valve and check valve is met on the scan it is reached. Around them the
// same elements, faults, operator, alarms and shutdown nodes as there. Without a field point the platform stands alone, on
// her own wells, at one of her own life points.
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01LoopsHubInlet } from '../../blocks/op01-loops-hub-inlet.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01SCoalescerStabilisation } from '../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { op01SLpSeparator } from '../../blocks/op01-s-lp-separator.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { op01SReliefBlowdown } from '../../blocks/op01-s-relief-blowdown.ts'
import { one } from '../../blocks/reader.ts'
import { chokeTravelDerivative, travelAtScan } from '../equipment/choke.ts'
import { heaterOf } from '../equipment/heater.ts'
import { silviaOnOffTags } from '../equipment/on-off-valve.ts'
import { createAlarmList, pumpFlowTag } from '../logic/alarm-list.ts'
import type { AlarmRecord } from '../logic/alarms.ts'
import { givenInputsOf } from '../logic/ce.ts'
import { applyWrite, levelLoop, scanController, startController, trackingHolds, validateWrite, valveDemands, type ControllerState, type LevelLoop } from '../logic/controllers.ts'
import { createGivenSignals } from '../logic/given-signals.ts'
import { controlNodeScanPeriodAtPin } from '../logic/inputs.ts'
import { drainValveRefusal, inletChokeMinimumTravel, permissiveRefusal, secondOilValveRefusal } from '../logic/permissives.ts'
import type { PlatformSafety } from '../logic/safety-node.ts'
import { bindingOf, createMeasurement, type Measurement, type VariableId } from '../measurement/measurement.ts'
import type { PropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { withWarnings, type ValidityWarning } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { controlValveOf } from './silvia/flow-laws.ts'
import { createHubInlet, hubValveFailAction, hubValves } from './silvia/hub-inlet.ts'
import { joinParts, type JoinedParts, type LoadJump, type PhaseValues } from './silvia/part.ts'
import { separationReference, type SeparationPoint, type SeparationReference } from './silvia/reference.ts'
import { machines, pumps, reliefValves, separationParts, type SeparationChoice } from './silvia/separation.ts'
import { totalOf } from './silvia/simple-vessel.ts'
import { createFaultSide } from './subsystem-f2-faults.ts'
import { createOperatorSide, elementTarget, elementTruths, refuseWrite, shutdownTarget, shutdownTruths, type OperatorTarget } from './subsystem-f2-operator.ts'
import { armPlatform, createPlatformElements } from './subsystem-f2-safety.ts'
import { referenceValue } from './subsystem-f2-silvia-held.ts'
import { f2Idle, portStateOf, travelValve, unsupportedPort, type F2Context, type F2Platform, type F2Steady, type HandValve } from './subsystem-f2.ts'
import type { ProcessValues, SubnetworkPort } from './subsystem.ts'
import { variableValue, volumeOf } from './variables.ts'

type Row = Readonly<Record<string, unknown>>
const mp = 'OP01.S.20VA002'
const hubLoops = ['OP01.S.20PIC5001', 'OP01.S.20LIC5001', 'OP01.S.20LIC5002'] as const
/** The separation's loops, all of the page's: three pressure masters, six levels, the pumps' least flow. */
const separationLoops = ['20PIC1001', '20LIC1001', '20LIC1002', '20PIC2001', '20LIC2001', '20LIC2002', '20PIC3001', '20LIC3001', '20LIC4001', '20FIC4001'] as const
const rowOf = (tag: string): Row => one([...op01LoopsHubInlet.get('loops'), ...op01LoopsSeparation.get('loops')] as ReadonlyArray<Row>, r => r.loopTag === tag, `loop row ${tag}`)
/** The loop on the variable its set point names; the pumps' flow loop names none, and reads their common flow. */
const loopOf = (tag: string): LevelLoop => {
  const row = rowOf(tag), at = typeof row.setPointRef === 'string' ? bindingOf(tag, row.setPointRef, true).variableId : `volumeFlow.${pumpFlowTag}` as const
  return levelLoop(row, at === `pressure.${op01SMpSeparator.get('vesselTag')}` ? `pressure.${mp}` : at, true)
}
const blocks = [op01DesignBasis, op01HotReference, op01SHpSeparator, op01SMpSeparator, op01SLpSeparator, op01SCoalescerStabilisation, op01SReliefBlowdown].map(block => block.meta.blockSha256.slice(0, 16)).join(' ') // xbuild:literal enough of a hash to tell versions apart

export interface SilviaPartsConfig {
  readonly plantId: string
  readonly ports: ReadonlyArray<SubnetworkPort>
  /** The port the line arrives at; with none she stands alone. */
  readonly inletPortId?: string | undefined
  readonly fieldLifePoint: string
  readonly separation: SeparationChoice
  readonly alarms?: ReadonlyArray<AlarmRecord> | undefined
}
export interface SilviaPartsPlatform extends F2Platform {
  readonly separation: { readonly parts: JoinedParts; readonly choice: SeparationChoice; readonly reference: SeparationReference
    /** What her own wells send besides their steady flow, kg/s (RC-03's surge, a trial's input; not saved). */ readonly surge: (at: (t_s: number) => PhaseValues) => void }
}

/** Silvia at `context.pointId` in a field, or alone. */
// spec: systems/separation/train-overview.md#topology-and-interfaces
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createSilviaParts = (config: SilviaPartsConfig, context: { readonly table: PropertyTableS2; readonly field?: F2Context | undefined }): SilviaPartsPlatform => {
  const { plantId, fieldLifePoint, inletPortId, separation: choice } = config, { table, field } = context, pointId = field?.pointId
  const scanPeriod_s = controlNodeScanPeriodAtPin(), point: SeparationPoint = { fieldLifePoint, pointId }, reference = separationReference(point, table)
  const inputs = givenInputsOf('silvia'), given = createGivenSignals(inputs.statuses, inputs.groups)
  const heaterTag = heaterOf('OP01.S.20HA5001', pointId ?? 'rf1').heaterTag
  const [xvIn, xvLine, hipps1, hipps2] = ['OP01.S.20XV5003', 'OP01.S.20XV5004', 'OP01.S.20XV5005', 'OP01.S.20XV5006'] as const
  const elements = createPlatformElements([...new Set(silviaOnOffTags())], heaterTag, scanPeriod_s)
  let armed: { readonly truth: ProcessValues; readonly safety: PlatformSafety } | undefined
  let truth: ProcessValues | undefined, inletChoke: HandValve | undefined, sent: number | undefined, chokeFaulted = false

  // What the parts read between scans: travels, open relief valves, running machines and pumps.
  let demands = new Map<string, number>(), travels = new Map<string, number>(), relieving = new Set<string>(), stopped = new Set<string>([pumps[1]])
  const loops = [...(pointId === undefined ? [] : hubLoops), ...separationLoops].map(loopOf), rows = loops.map(l => rowOf(l.loopTag))
  const setPoints = rows.map(row => (typeof row.setPointRef === 'string' ? referenceValue(row.setPointRef) : Number(row.setPointNormal_si)))
  const valves = new Map([...new Set(loops.flatMap(l => l.legs.map(leg => leg.valveTag)))].filter(tag => !/PIC/.test(tag) && !hubValves.some(v => v === tag)).map(tag => [tag, controlValveOf(tag)] as const))
  const strokes = new Map([...valves].map(([tag, v]) => [tag, travelValve(tag, v as unknown as Row)] as const))
  const signalOf = (id: string): number | undefined => {
    const tag = id.slice(id.indexOf('.') + 1)
    if (id.startsWith('status.')) return [...machines, ...pumps].some(m => m === tag) ? Number(!stopped.has(tag)) : undefined
    if (!id.startsWith('travel.')) return undefined
    if (travels.has(tag)) return travels.get(tag)
    if (reliefValves.some(v => v.tag === tag)) return Number(relieving.has(tag))
    return elements.signal.has(id) ? elements.signal.read(id) : valves.has(tag) ? NaN : demands.get(tag)
  }
  const masters = loops.filter(l => l.legs[0]!.valveTag.includes('PIC')), masterOutput = (l: LevelLoop) => Number(one(op01HotReference.get('equipment') as ReadonlyArray<Row>, e => e.tag === l.loopTag && e.fieldLifePoint === fieldLifePoint, `the output of ${l.loopTag} at ${fieldLifePoint}`).controllerOutput_fraction)
  for (const l of masters) for (const d of valveDemands(l, masterOutput(l))) demands.set(d.valveTag, d.demand_fraction)
  const own = reference.streams.wells!, hot = reference.streams['hub-condensate']!, hotTotal = totalOf(hot)
  let hubFlow = hot, now_s = 0, surge: ((t_s: number) => PhaseValues) | undefined
  const wells = (): PhaseValues => { const more = surge?.(now_s); return more === undefined ? own : { gas: own.gas + more.gas, oil: own.oil + more.oil, water: own.water + more.water } }
  const built = separationParts(reference, choice, table, { wells, hub: () => hubFlow, demand_fraction: demands.get(masters[0]!.legs[0]!.valveTag)! })
  for (const [tag] of valves) { const h = built.openings.get(tag) ?? 0; travels.set(tag, h); demands.set(tag, h) }
  // The second shutdown valve of an oil line stands in the same line as the first: the parts read the less open of the two.
  const secondIn: Readonly<Record<string, string>> = { 'travel.20XV1001': 'travel.OP01.S.20XV1006', 'travel.20XV2001': 'travel.OP01.S.20XV2006' }
  const joined = joinParts(built.parts, { has: id => signalOf(id) !== undefined, read: id => Math.min(signalOf(id)!, ...(secondIn[id] === undefined ? [] : [signalOf(secondIn[id]!)!])) })
  const hub = field === undefined || inletPortId === undefined ? undefined : createHubInlet({ field, fieldLifePoint, inletPortId, elements, driven: tag => faults.demand(tag, demands.get(tag) ?? NaN), separator_Pa: () => joined.read(`pressure.${mp}`) })
  // What a blowdown gives is shown once its valve has let gas out, and stays shown; before that a shut-in section's pressure
  // isn't calculated (its machine runs), and a separator's temperature is held.
  const start_kg = new Map(built.sections.filter(s => s.trapped).map(s => [s.volumeId, joined.read(`gasMass.${s.volumeId}`)] as const))
  const opened = (s: typeof built.sections[number]) => elements.travel(s.valveTag) > 0 || (s.trapped ? joined.read(`gasMass.${s.volumeId}`) !== start_kg.get(s.volumeId) : joined.read(`wallTemperature.${s.volumeId}`) !== joined.read(`temperature.${s.volumeId}`))
  const emptying = (tag: string) => { const s = built.sections.find(at => at.valveTag === tag); return s === undefined ? undefined : { flow_kg_per_s: joined.read(`flow.${tag}`), empties: s.volumeId } }
  const psvs = reliefValves.map(v => ({ ...v, variableId: `pressure.${v.vessel === '20VA002' ? mp : v.vessel}` as VariableId }))

  const values: ProcessValues = {
    read: id => {
      const kind = id.slice(0, id.indexOf('.')), item = volumeOf(id as VariableId)
      if (kind === 'travel' && hub !== undefined && hubValves.some(v => v === item)) return hub.travel(item)
      if (kind === 'status') return signalOf(id) ?? Number(armed?.safety.latch(item)?.latched === true)
      if (id === `volumeFlow.${pumpFlowTag}`) return pumps.reduce((sum, tag) => sum + joined.read(`volumeFlow.${tag}`), 0)
      return joined.has(id) ? joined.read(id) : signalOf(id) ?? (item === hub?.volumeId ? hub.read(kind) : undefined) ?? unsupportedPort(plantId, id)
    },
  }
  const alarms = createAlarmList(config.alarms ?? []), operator = createOperatorSide(plantId, alarms, tag => operated(tag))
  let bindings = [...loops.map(l => ({ tag: l.controlledVariableTag, variableId: l.variableId })), ...alarms.bindings]
  const faults = createFaultSide(plantId, () => measurement, tag => {
    if (tag === inletChoke?.valveTag) return { failAction: 'fail-in-place', travel: inletChoke.travel, set: fault => { sent ??= inletChoke!.travel(); chokeFaulted = fault !== undefined; inletChoke!.move(chokeFaulted ? inletChoke!.travel() : sent) } }
    const failAction = valves.get(tag)?.failAction ?? (hub !== undefined && hubValves.some(v => v === tag) ? hubValveFailAction(tag) : undefined)
    if (failAction !== undefined) return { failAction, travel: () => values.read(`travel.${tag}`) }
    const fails = elements.failAction(tag)
    return fails === undefined ? undefined : { failAction: fails, travel: () => elements.travel(tag), set: (fault, t_s, size) => elements.fail(tag, fault, t_s, size), stopsShort: true }
  }, given)
  let measurement: Measurement = faults.on(createMeasurement(bindings)), controllers: ControllerState[] | undefined, met: ValidityWarning[] = [], jumps: LoadJump[] = []
  const holding = (tag: string) => armed?.safety.holding(tag) ?? []
  /** The latched shutdowns' standing stop of a machine or a pump, as the nodes have it. */
  const demanded = (tag: string) => armed?.safety.records().some(node => node.finalElements.some(e => e.tag === tag && e.commanded_s !== undefined)) === true
  const permissiveRead = (tag: string): number | undefined => {
    if (tag.endsWith('.BA')) return Number(controllers?.[loops.findIndex(l => `${l.loopTag}.BA` === tag)]?.mode === 'auto')
    if (!tag.endsWith('.BCH')) return inletChoke === undefined || measurement.read(tag).quality !== undefined ? undefined : measurement.read(tag).value
    return Number(elements.port.status(tag, elements.now()))
  }
  const bay_m = (vessel: string) => joined.read(`oilBayLevel.${vessel === '20VA002' ? mp : vessel}`)
  const openPermissives: Readonly<Record<string, string>> = { [xvIn]: '20XV5003-restart', [xvLine]: '20XV5004-open', 'OP01.S.20XV5007': '20XV5007-open' }
  const drive = (tag: string): OperatorTarget => ({
    validate: command => {
      if (command.kind !== 'drive') return refuseWrite('mode-not-allowed', `${tag} takes no ${command.kind} command`)
      if (!command.running || !stopped.has(tag)) return { ok: true }
      if (demanded(tag)) return refuseWrite('held-by-shutdown', `${tag} is held stopped by a latched shutdown; reset that first`)
      return pumps.some(p => p === tag) ? { ok: true } : refuseWrite('not-built', `${tag} doesn't start again: the compressors' start isn't built`)
    },
    apply: command => { if (command.kind === 'drive') { stopped = new Set(stopped); if (command.running) stopped.delete(tag); else stopped.add(tag) } return undefined },
  })
  const operated = (tag: string): OperatorTarget | undefined => {
    const k = loops.findIndex(l => l.loopTag === tag), state = controllers?.[k]
    if (state !== undefined) return { validate: command => validateWrite(loops[k]!, command, state.externalSetPoint), apply: command => { applyWrite(loops[k]!, state, command, measurement.read(loops[k]!.controlledVariableTag)); return loops[k]!.variableId } }
    if ([...machines, ...pumps].some(m => m === tag)) return drive(tag)
    if (tag !== inletChoke?.valveTag) return shutdownTarget(armed?.safety.shutdown, tag) ?? elementTarget(elements, tag, holding, valve => (openPermissives[valve] === undefined ? secondOilValveRefusal(valve, bay_m) ?? drainValveRefusal(valve) : permissiveRefusal(openPermissives[valve]!, permissiveRead, pointId ?? '')))
    return {
      validate: command => {
        if (command.kind !== 'opening') return refuseWrite('mode-not-allowed', `${tag} is set by hand; it takes no ${command.kind} command`)
        if (!(command.value >= 0 && command.value <= 1)) return refuseWrite('out-of-range', `${tag} opening ${command.value} is outside 0–1`)
        const term = command.value <= inletChokeMinimumTravel() ? undefined : permissiveRefusal('20HV5001-ramp', permissiveRead, pointId ?? '')
        return term === undefined ? { ok: true } : refuseWrite('ramp-permissive-false', `${tag} may not open past its minimum travel: ${term} is not where its permissive needs it`)
      },
      apply: command => { if (command.kind === 'opening') { sent = command.value; if (!chokeFaulted) inletChoke!.move(sent) } return undefined },
    }
  }
  /** A tracking term as it reads at a scan: whether a machine or a pump runs (`BCH`) or has stopped (`tripStatus`). */
  const status = (term: string): boolean | undefined => {
    const [, tag, bit] = /\[tagId=([^\]]+)\.(BCH|tripStatus)\]$/.exec(term) ?? [], runs = tag === undefined ? undefined : signalOf(`status.${tag}`)
    return runs === undefined ? undefined : (runs === 1) === (bit === 'BCH')
  }

  /** One step of 0.1 s of the parts to `t_s` (RK4; called where a warning is taken, which also finds each vessel's new state for
   * every later read), with the travels as they stood at the last scan; then the travels and the
   * relief valves for the next. */
  const n = joined.size, work = Array.from({ length: 5 }, () => new Float64Array(n)) as [Float64Array, Float64Array, Float64Array, Float64Array, Float64Array] // xbuild:literal RK4's four slopes and a state
  const advance = (t_s: number) => {
    if (hub !== undefined) {
      const { liquid_kg, gas_kg } = hub.handOver(), rate = liquid_kg / scanPeriod_s / hotTotal
      hubFlow = { gas: hot.gas * rate + gas_kg / scanPeriod_s, oil: hot.oil * rate, water: hot.water * rate }
    }
    const y0 = joined.state(), [k1, k2, k3, k4, y] = work, h = scanPeriod_s
    const at = (k: Float64Array, part: number) => { for (let i = 0; i < n; i++) y[i] = y0[i]! + part * h * k[i]!; return y }
    joined.derivative(y0, k1); joined.derivative(at(k1, 1 / 2), k2); joined.derivative(at(k2, 1 / 2), k3); joined.derivative(at(k3, 1), k4) // xbuild:literal RK4
    joined.setState(y0.map((v, i) => v + h / 6 * (k1[i]! + 2 * (k2[i]! + k3[i]!) + k4[i]!))) // xbuild:literal RK4
    now_s = t_s
    travels = new Map([...travels].map(([tag, was]) => { const v = strokes.get(tag)!, to = faults.demand(tag, demands.get(tag)!); return [tag, travelAtScan(v, to, Math.min(Math.max(was + h * chokeTravelDerivative(v, to, was), 0), 1), h)] as const }))
    relieving = new Set(psvs.filter(v => { const p = joined.read(v.variableId); return p >= v.set_Pa || (relieving.has(v.tag) && p > v.reseatPressure_Pa) }).map(v => v.tag))
  }
  const partsState = () => ({ blocks, choice, y: joined.state(), saved: joined.save(), demands: new Map(demands), travels: new Map(travels), relieving: new Set(relieving), stopped: new Set(stopped), controllers: controllers?.map(c => ({ ...c })), now_s, hub: hub?.saveState(), elements: elements.saveState(), measurement: measurement.saveState(), operator: operator.saveState(), faults: faults.saveState(), inletChoke: { sent, chokeFaulted }, safety: armed?.safety.saveState() })
  const hubLoopCount = hub === undefined ? 0 : hubLoops.length
  const steady: F2Steady = {
    inventories: hub?.inventories ?? [],
    openings: loops.slice(0, hubLoopCount).map(l => ({ valveTag: l.legs[0]!.valveTag, target: { kind: 'loop' as const, loopTag: l.loopTag } })),
    openingResidual: r => { for (let k = 0; k < hubLoopCount; k++) r[k] = (values.read(loops[k]!.variableId) - setPoints[k]!) / (loops[k]!.setPointRangeHigh_si - loops[k]!.setPointRangeLow_si) },
    openingReads: Array.from({ length: hubLoopCount }, () => hub!.residualColumns),
    startGuess: (at, yy) => { hub?.start(at, yy).forEach((h, k) => demands.set(hubValves[k]!, h)) },
    openingGuess: () => Float64Array.from({ length: hubLoopCount }, (_, k) => controllers?.[k]?.output ?? demands.get(hubValves[k]!)!),
    applyOpenings: u => { for (let k = 0; k < hubLoopCount; k++) for (const d of valveDemands(loops[k]!, u[k]!)) demands.set(d.valveTag, d.demand_fraction) },
    rowOwner: r => hub!.rowOwner(r), scale: () => hub?.scale() ?? new Float64Array(0), blocks: hub?.blocks ?? [], ends: hub?.ends ?? {}, phaseState: () => hub?.phaseState() ?? [],
    balance: () => unsupported('no case', `the steady balance of ${plantId} with her separation as parts (the run's own balance is separation.parts.mass_kg)`),
    crossing: () => hub?.crossing()!() ?? { flows: [], heat_W: 0 },
    rest: yy => hub?.rest(yy, scanPeriod_s), endStops: yy => hub?.endStops(yy) ?? [],
    started: () => {
      hub?.started()
      measurement.sample(0, truth ?? values)
      controllers = loops.map((l, k) => {
        const leg = [...l.legs].reverse().find(d => (demands.get(d.valveTag) ?? 0) > 0) ?? l.legs[0]!
        return startController(l, setPoints[k]!, leg.outputStart_fraction + (demands.get(leg.valveTag) ?? 0) * (leg.outputEnd_fraction - leg.outputStart_fraction), measurement.read(l.controlledVariableTag))
      })
    },
    setSteady: on => hub?.setSteady(on),
    keep: () => hub?.keep() ?? (() => {}),
    saveState: partsState,
    loadState: (s: ReturnType<typeof partsState>) => {
      if ((s.safety === undefined) !== (armed === undefined)) unsupported('no case', `a state of ${plantId} ${s.safety === undefined ? 'without' : 'with'} shutdown logic in a field ${armed === undefined ? 'without' : 'with'} it`)
      if (s.blocks !== blocks) unsupported('no case', `a state of ${plantId}'s separation saved under other values from the pages`)
      ;({ now_s } = s); [demands, travels, relieving, stopped] = [new Map(s.demands), new Map(s.travels), new Set(s.relieving), new Set(s.stopped)]
      jumps = []; withWarnings(() => { joined.load(s.saved, jump => { jumps.push(jump) }); for (const v of psvs) joined.read(v.variableId) })
      if (JSON.stringify(s.choice) === JSON.stringify(choice)) { joined.setState(s.y); withWarnings(() => { for (const v of psvs) joined.read(v.variableId) }); jumps = [] } // the same parts go on from the same state, to the last bit
      controllers?.forEach((c, k) => Object.assign(c, s.controllers![k]))
      elements.loadState(s.elements); faults.loadState(s.faults); ({ sent, chokeFaulted } = s.inletChoke)
      measurement.loadState(s.measurement); operator.loadState(s.operator)
      if (s.safety !== undefined) armed!.safety.loadState(s.safety)
      if (s.hub !== undefined) hub!.loadState(s.hub)
    },
    accepted: () => hub?.accepted(),
    lawRecords: () => [], donorSides: () => new Int8Array(0), gammaStates: () => hub?.gammaStates() ?? [],
    observe: (from, hand) => {
      truth = from; inletChoke = hand[0]
      if (inletChoke === undefined) return
      bindings = [...bindings, { tag: 'OP01.S.20ZT5001', variableId: `travel.${inletChoke.valveTag}` }, { tag: 'OP01.S.20ZT5004', variableId: `travel.${hubValves[0]}` }, { tag: 'OP01.S.20PT5003', variableId: `pressure.${inletChoke.itemId}.arrival` }]
      measurement = faults.on(createMeasurement(bindings))
    },
    arm: (arming, live) => {
      if (armed !== undefined) unsupported('a later case', `${plantId} armed twice`)
      const at = armPlatform('silvia', arming, elements, bindings, { computes: v => joined.has(v) || (hub !== undefined && v.endsWith(`.${hub.volumeId}`)), mpPressureHeld: false, given }, scanPeriod_s, undefined, faults.on)
      measurement = at.measurement
      armed = { truth: live, safety: at.safety }
    },
    distances: () => [...alarms.limits(), ...(armed?.safety.limits() ?? []), ...psvs.flatMap(v => [v.set_Pa, v.reseatPressure_Pa].map(limit => ({ variableId: v.variableId, limit })))].map(({ variableId, limit }) => ({ variableId, limit, value: (truth ?? values).read(variableId) })),
    safety: () => ({ nodes: armed?.safety.records() ?? [], valves: elements.valves() }),
    warnings: () => { const out = met; met = []; return out },
    loadJumps: () => jumps,
  }
  const gives = [...(hub === undefined ? [] : (['pressure', 'level', 'interfaceLevel'] as const).map(kind => `${kind}.${hub.volumeId}`)), ...built.parts.flatMap(p => p.tags.gives).filter(tag => /^(pressure|level|interfaceLevel|oilBayLevel|temperature|wallTemperature|volumeFlow|flow)\./.test(tag))] as ReadonlyArray<VariableId>
  const ofSection = new Map(built.sections.flatMap(s => [...(s.trapped ? ['pressure'] : []), 'temperature', 'wallTemperature'].map(kind => [`${kind}.${s.volumeId}`, s] as const).concat([[`flow.${s.valveTag}`, s]])))
  const portValve = (valveTag: string) => ({ valveTag, open: !elements.closed(valveTag), coefficient_m2: elements.coefficient_m2(valveTag) }), inlet = [xvIn, hipps1, hipps2]
  return {
    plantId, process: 'silvia-hub-f2', ports: config.ports, size: hub?.size ?? 0, steady, values,
    separation: { parts: joined, choice, reference, surge: at => { surge = at } },
    state: () => Float64Array.from(hub?.state() ?? []), setState: yy => hub?.setState(yy),
    evaluate: (_, yy) => hub?.evaluate(yy),
    derivative: () => { throw new Error('unsupported: an F2 platform takes its derivative through portDerivative') },
    portVolume: portId => { const v = hub?.view(); return portId !== inletPortId || v === undefined ? unsupportedPort(plantId, portId) : { ...portStateOf(plantId, portId, v), portValve: { ...portValve(xvIn), open: inlet.every(tag => !elements.closed(tag)), coefficient_m2: Math.min(...inlet.map(tag => elements.coefficient_m2(tag))) }, lineValve: portValve(xvLine) } },
    portDerivative: (_, yy, inflows, dy) => hub?.derivative(yy, inflows, dy),
    scan: (t_s, emit) => {
      met.push(...withWarnings(() => advance(t_s)).warnings)
      elements.at(t_s); faults.take(t_s)
      measurement.sample(t_s, armed?.truth ?? truth ?? values)
      const tracks = loops.map(l => l.tracking !== undefined && trackingHolds(l.tracking, status)) // a term reads as it stood before this scan's logic
      operator.take(t_s, emit)
      if (armed !== undefined) {
        armed.safety.scan(t_s)
        const trips = [...machines, ...pumps].filter(tag => !stopped.has(tag) && demanded(tag))
        if (trips.length > 0) stopped = new Set([...stopped, ...trips])
      }
      // A loop without its reading holds its output.
      controllers?.forEach((c, k) => {
        const l = loops[k]!, reading = measurement.read(l.controlledVariableTag)
        if (reading.quality !== 'unavailable') scanController(l, c, reading, scanPeriod_s, tracks[k])
        for (const d of valveDemands(l, c.output)) demands.set(d.valveTag, d.demand_fraction)
      })
      elements.supervise()
      operator.scan(t_s, { indication: measurement.read, conflict: elements.conflicts, latch: tag => armed?.safety.latch(tag), cause: id => armed?.safety.cause(id) === true, given }, emit)
    },
    truth: () => {
      const shown = ofSection.size === 0 ? gives : gives.filter(id => { const s = ofSection.get(id); return s === undefined || opened(s) })
      return {
      pressures_Pa: Object.fromEntries(shown.filter(id => id.startsWith('pressure.') && (hub?.view() !== undefined || joined.has(id))).map(id => [volumeOf(id as VariableId), values.read(id)])),
      values: hub !== undefined && hub.view() === undefined ? [] : shown.map(id => variableValue(id as VariableId, values.read(id))),
      loops: loops.map((l, k) => ({ loopTag: l.loopTag, variableId: l.variableId, volumeId: volumeOf(l.variableId), unit: String(rows[k]!.unit), rangeLow: l.setPointRangeLow_si, rangeHigh: l.setPointRangeHigh_si, setPoint: controllers?.[k]?.setPoint ?? setPoints[k]!, ...(controllers?.[k]?.externalSetPoint === undefined ? {} : { externalSetPoint: controllers[k]!.externalSetPoint }), mode: controllers?.[k]?.mode ?? 'auto', output_fraction: controllers?.[k]?.output ?? 0 })),
      valves: [...(hub === undefined ? [] : hubValves), ...valves.keys()].map((tag): ReturnType<typeof elementTruths>[number] => ({ tag, travel_fraction: values.read(`travel.${tag}`) })).concat(inletChoke === undefined ? [] : [{ tag: inletChoke.valveTag, travel_fraction: inletChoke.travel() }], psvs.map(({ tag }) => ({ tag, travel_fraction: Number(relieving.has(tag)), command: relieving.has(tag) ? 'open' : 'closed' })), elementTruths(elements, holding, emptying)),
      shutdowns: shutdownTruths(armed?.safety.shutdown),
      drives: [{ tag: heaterTag, running: elements.heaterTrip().trippedAt_s === undefined, heldBy: holding(heaterTag) }, ...[...machines, ...pumps].map(tag => ({ tag, running: !stopped.has(tag), heldBy: holding(tag) }))],
      alarms: alarms.truth(),
      }
    },
    ...f2Idle(plantId), write: operator.write, fault: faults.command, acknowledge: operator.acknowledge,
  }
}
