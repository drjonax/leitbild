// The F1 train subsystem (NUM, join): wires inventory, valves, measurement, controllers and alarms behind
// `PlatformSubsystem`. Only the entry vessel (20VA001) holds inventory, p held at its pressure hold's set point and T at
// the hot-reference gas outlet; the inflow's gas leaves in the same evaluation (no gas holdup) and only its liquid
// enters N. The other volumes stay F0 split nodes behind the inventory's cut (train/solve.ts), solved at every scan
// instant from the scanned state, warm-started from the last scan's flows, so that a validity event downstream stops
// the field in the scan where it occurs (D-24); they feed nothing back into the step. Scan order is
// op01-icss#logicNodes[PCS-1].scanOrder: measurement samples, then `sequence-writes` (the queued writes and
// acknowledgements), `loops`, `alarms`; the unbuilt members are listed. F1 checkpoints are refused (RC-40). Every write
// to a pressure hold is refused at F1 (`mode-not-allowed`; its set point is parked to RC-05, where p is live).
import { one } from '../../blocks/reader.ts'
import { heldDropFlow, valveTravelDerivative, type HeldDropValve } from '../equipment/valve.ts'
import type { VesselGeometry } from '../equipment/vessel.ts'
import { inventoryDerivative, inventoryStart, inventoryView, type F1StateLayout, type InventoryView } from '../inventory/inventory.ts'
import { acknowledgeAlarm, maAlarm, stepAlarm, type AlarmRecord, type AlarmTransition } from '../logic/alarms.ts'
import { applyWrite, scanController, startController, validateWrite, valveDemands, type LevelLoop } from '../logic/controllers.ts'
import type { LogicInputs } from '../logic/inputs.ts'
import { pressureHolds } from '../logic/pressure-holds.ts'
import { bindingOf, createMeasurement, type VariableId } from '../measurement/measurement.ts'
import { splitPhases, type PhaseSplit, type VolumeFace } from '../properties/node-split.ts'
import type { TableLayout } from '../properties/table-reader.ts'
import type { PetroleumRefusalId, PlatformSubsystem, ProcessValues, SubnetworkPort, SubsystemCheckpoint, WriteCommand, WriteResult } from './subsystem.ts'
import { solveNetwork, type NetworkFlows } from './train/solve.ts'
import { quantityOf, volumeOf } from './variables.ts'
import type { Train } from './train/topology.ts'

/** Component flows into the train's entry at t_s, mol/s, op01-fluid-basis#components order (kernel/case/field.ts). */
export type BoundarySource = (t_s: number) => Float64Array

/** `vessel`: the one inventory of `layout` (face, geometry, held T, hot-reference start); `valves` follow `layout`;
 * `alarms`: the MA records in scope (20VA001 LAH/LAL and the PAH); `substeps`: RK4 steps per scan, so the travel law's
 * rate-clip Δt is scanPeriod_s / substeps (valve.ts); `grid`: the table's `layout.grid`. */
export interface F1TrainConfig {
  readonly plantId: string; readonly ports: ReadonlyArray<SubnetworkPort>; readonly train: Train; readonly logic: LogicInputs
  readonly layout: F1StateLayout; readonly grid: TableLayout['grid']
  readonly vessel: { readonly face: VolumeFace; readonly geometry: VesselGeometry; readonly temperature_K: number; readonly levels_m: InventoryView['levels_m']; readonly feed_mol_per_mol: ReadonlyArray<number> }
  readonly valves: ReadonlyArray<HeldDropValve>; readonly loops: ReadonlyArray<LevelLoop>; readonly alarms: ReadonlyArray<AlarmRecord>
  readonly scanOrder: ReadonlyArray<string>; readonly boundary: BoundarySource; readonly scanPeriod_s: number; readonly substeps: number
  readonly start?: SubsystemCheckpoint | undefined
}

/** `PlatformSubsystem` with `acknowledge`, the start residual f(y₀) and the inventory's split gas β (receipt lines);
 * `flows()`, also `truth().flows` (LB-24), gives the network behind the cut, the inventory's draws as the cut's outlets,
 * as solved at the last scan (before the first scan, solved at the start state). */
export interface F1TrainSubsystem extends PlatformSubsystem {
  readonly acknowledge: NonNullable<PlatformSubsystem['acknowledge']>
  readonly flows: () => NetworkFlows
  readonly startResidual: () => Float64Array
  readonly gasBeta: () => number
  readonly unbuiltScanMembers: ReadonlyArray<string>
}

const built = ['sequence-writes', 'loops', 'alarms']
const refuse = (reasonId: PetroleumRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })
const sum = (values: ArrayLike<number>): number => Array.from(values).reduce((s, v) => s + v, 0)

/** The members of `scanOrder` F1-RC03 does not build (each runs empty and is listed in the receipt). */
// spec: model/computational-design-review.md#grid-rule-evaluation-order-and-scanorder
export const unbuiltScanMembers = (scanOrder: ReadonlyArray<string>): ReadonlyArray<string> => {
  const at = built.map(member => scanOrder.indexOf(member))
  if (at.some((index, k) => index < 0 || (k > 0 && index < at[k - 1]!))) throw new Error(`unsupported: scan order ${scanOrder.join(', ')} lacks ${built.join(', ')} in that order`)
  return scanOrder.filter(member => !built.includes(member))
}

// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createF1TrainSubsystem = (config: F1TrainConfig): F1TrainSubsystem => {
  const { layout, logic, train, vessel, valves, loops, grid } = config
  if (config.start !== undefined) throw new Error('unsupported: an F1 start from a checkpoint is parked (RC-40)')
  const unbuilt = unbuiltScanMembers(config.scanOrder)
  const inv = layout.inventories[0]!
  if (layout.inventories.length !== 1 || inv.volumeId !== train.entry.to || vessel.face.volumeId !== inv.volumeId) throw new Error(`unsupported: F1-RC03 holds inventory in the entry vessel ${train.entry.to} only`)
  if (valves.map(v => v.tag).join() !== layout.valves.map(v => v.valveTag).join()) throw new Error('unsupported: the valves do not follow the layout')
  const holds = pressureHolds(logic.pressureLoops, logic.startSetPoint)
  const holdOf = (match: (hold: (typeof holds)[number]) => boolean, what: string) => one(holds, match, `pressure hold of ${what}`)
  const held = () => ({ pressure_Pa: holdOf(hold => hold.volumeId === inv.volumeId, inv.volumeId).setPoint, temperature_K: vessel.temperature_K })
  const node = one(train.nodes, item => item.id === inv.volumeId, `train node ${inv.volumeId}`)
  const y = new Float64Array(layout.size)
  inventoryStart(inv, vessel.face, grid, vessel.geometry, { ...held(), levels_m: vessel.levels_m, feed_mol_per_mol: vessel.feed_mol_per_mol }, y)
  layout.valves.forEach(({ offset }, k) => { y[offset] = y[offset + 1] = valves[k]!.referenceOpening_fraction })
  const view = (state: Float64Array) => inventoryView(inv, state, vessel.face, grid, vessel.geometry, held())
  const phaseIndex = (split: PhaseSplit, phase: string) => split.phases.indexOf(phase as PhaseSplit['phases'][number])
  // The inflow's split at the held state (re-split only when the boundary changes): its gas leaves now, its liquid enters N.
  let inflow: { feed: Float64Array; gas: Float64Array; liquid: Float64Array } | undefined
  const inflowAt = (t_s: number, feed = config.boundary(t_s)) => {
    if (inflow !== undefined && inflow.feed.every((v, i) => v === feed[i])) return inflow
    const split = splitPhases(feed, vessel.face.ksetAt(held().pressure_Pa, held().temperature_K))
    const gas = split.moles[phaseIndex(split, 'gas')] ?? new Float64Array(feed.length)
    return (inflow = { feed, gas, liquid: feed.map((v, i) => v - gas[i]!) })
  }
  const draws = (state: Float64Array) => valves.map((valve, k) => ({ phase: valve.phase, flow_m3_per_s: heldDropFlow(valve, state[layout.valves[k]!.offset + 1]!) }))
  let current = view(y)
  const values: ProcessValues = {
    read: variableId => {
      const [kind = '', volumeId] = variableId.split('.', 2)
      const level = kind === 'pressure' ? holdOf(hold => hold.volumeId === volumeId, String(volumeId)).setPoint : volumeId === current.volumeId ? (current.levels_m as Readonly<Record<string, number>>)[kind] : undefined
      return level ?? one([], () => true, `process variable ${variableId} on ${config.plantId}`)
    },
  }
  const points = config.alarms.map(record => ({ priority: record.priority ?? one([], () => true, `op01-alarms#alarms[alarmId=${record.alarmId}].priority`), point: maAlarm(record, ref => ({ value: logic.limitValue(ref), variableId: bindingOf(record.tag ?? '', ref).variableId })) }))
  const measurement = createMeasurement([...loops.map(loop => ({ tag: loop.controlledVariableTag, variableId: loop.variableId })), ...points.map(({ point }) => ({ tag: point.tag, variableId: point.variableId }))])
  measurement.sample(0, values)
  const states = loops.map(loop => startController(loop, logic.startSetPoint(loop.loopTag), logic.controllerOutput(loop.loopTag), measurement.read(loop.controlledVariableTag)))
  const demands = new Map<string, number>()
  const demand = () => loops.forEach((loop, k) => valveDemands(loop, states[k]!.output).forEach(d => demands.set(d.valveTag, d.demand_fraction)))
  demand()
  for (const valve of valves) if (!demands.has(valve.tag)) throw new Error(`unsupported: no loop drives ${valve.tag}`)
  type Queued = { readonly target: string; readonly command: WriteCommand } | { readonly alarmId: string; readonly commandId?: string | undefined }
  const queued: Queued[] = []
  let last: NetworkFlows | undefined
  // The network behind the cut at (t_s, state): the gas outlet takes the inflow's gas; each liquid outlet its draws at
  // the inventory's phase composition. Warm-started from the last solve.
  const solveAt = (t_s: number, state: Float64Array, at: InventoryView): NetworkFlows => {
    const drawn = draws(state).map(d => { const n = at.split.moles[phaseIndex(at.split, d.phase)]!; return { phase: d.phase, moles: n.map(v => v * d.flow_m3_per_s / at.molarVolume_m3_per_mol[d.phase] / sum(n)) } })
    const cut = node.outlets.map((outlet, j) => outlet.gas ? inflowAt(t_s).gas : drawn.filter(o => node.outletPhases[j]!.includes(o.phase)).reduce((total, o) => total.map((v, i) => v + o.moles[i]!), new Float64Array(train.components.length)))
    return (last = solveNetwork(train, sum(inflowAt(t_s).feed) / sum(train.entry.moleFraction), last, new Map([[node.id, cut]])))
  }
  let scanned: NetworkFlows | undefined
  const derivative = (t_s: number, state: Float64Array, dy: Float64Array) => {
    const at = view(state)
    layout.valves.forEach(({ valveTag, offset }, k) => {
      const d = valveTravelDerivative(valves[k]!, demands.get(valveTag)!, { hStar: state[offset]!, h: state[offset + 1]! }, config.scanPeriod_s / config.substeps)
      dy.set([d.hStar, d.h], offset)
    })
    inventoryDerivative(inv, at, inflowAt(t_s).liquid, draws(state), dy)
  }
  const y0 = Float64Array.from(y)
  const lastFlows = () => (scanned ??= solveAt(0, y0, view(y0)))
  return {
    plantId: config.plantId, process: 's1-train', ports: config.ports, size: layout.size, values, unbuiltScanMembers: unbuilt, derivative,
    state: () => Float64Array.from(y),
    setState: state => { if (state.length !== y.length) throw new Error(`unsupported: a state of ${state.length} for ${y.length}`); y.set(state) },
    // A validity event of the downstream solve raises here, at the scan instant (the field stops at the last scan).
    evaluate: (t_s, state) => { current = view(state); scanned = solveAt(t_s, state, current) },
    flows: lastFlows,
    scan: (t_s, emit: (transition: AlarmTransition) => void) => {
      measurement.sample(t_s, values)
      const causes = new Map<string, string>()
      for (const item of queued.splice(0)) {
        if ('alarmId' in item) { const ack = acknowledgeAlarm(one(points, p => p.point.alarmId === item.alarmId, item.alarmId).point, t_s, item.commandId); if ('alarmId' in ack) emit(ack); continue }
        const k = loops.findIndex(loop => loop.loopTag === item.target)
        applyWrite(loops[k]!, states[k]!, item.command, measurement.read(loops[k]!.controlledVariableTag))
        if (item.command.commandId !== undefined) causes.set(loops[k]!.variableId, item.command.commandId)
      }
      loops.forEach((loop, k) => scanController(loop, states[k]!, measurement.read(loop.controlledVariableTag), config.scanPeriod_s))
      demand()
      for (const { point } of points) {
        const transition = stepAlarm(point, measurement.read(point.tag))
        const causationId = causes.get(point.variableId)
        if (transition) emit(causationId === undefined ? transition : { ...transition, causationId })
      }
    },
    write: (target, command) => {
      const loop = loops.find(item => item.loopTag === target)
      const hold = holds.find(item => item.loopTag === target)
      if (loop === undefined && hold === undefined) return refuse('unknown-target', `no loop ${target} on ${config.plantId}`)
      const result = loop !== undefined ? (command.kind === 'set-point' ? refuse('mode-not-allowed', `${loop.loopTag}: a level set-point write is not built at F1 (RC-04)`) : validateWrite(loop, command)) : refuse('mode-not-allowed', `${target} is a pressure hold at F1-RC03; it takes no ${command.kind} write (its set point is parked to RC-05)`)
      if (result.ok) queued.push({ target, command })
      return result
    },
    // AS-2, queued like a write and applied at the next scan; a second acknowledgement before it is refused.
    acknowledge: (alarmId, commandId) => {
      const found = points.find(p => p.point.alarmId === alarmId)
      if (found === undefined) return refuse('unknown-alarm', `no alarm ${alarmId} on ${config.plantId}`)
      const { phase } = found.point
      if (!phase.endsWith('Unacknowledged') || queued.some(item => 'alarmId' in item && item.alarmId === alarmId)) return refuse('not-unacknowledged', `${alarmId} is ${phase}${phase.endsWith('Unacknowledged') ? ', its acknowledgement already queued' : ''}`)
      queued.push({ alarmId, commandId })
      return { ok: true }
    },
    truth: () => ({
      pressures_Pa: Object.fromEntries(holds.map(hold => [hold.volumeId, hold.setPoint])),
      values: [...holds.map(hold => `pressure.${hold.volumeId}` as const), ...(['level', 'interfaceLevel', 'oilBayLevel'] as const).map(kind => `${kind}.${current.volumeId}` as const)]
        .map((variableId: VariableId) => ({ variableId, unit: quantityOf(variableId).unit, value: values.read(variableId) })),
      loops: [...holds.map(({ loopTag, volumeId, unit, rangeLow, rangeHigh, setPoint }) => ({ loopTag, variableId: `pressure.${volumeId}` as const, volumeId, unit, rangeLow, rangeHigh, setPoint })),
        ...loops.map((loop, k) => ({ loopTag: loop.loopTag, variableId: loop.variableId, volumeId: volumeOf(loop.variableId), unit: quantityOf(loop.variableId).unit, rangeLow: loop.setPointRangeLow_si, rangeHigh: loop.setPointRangeHigh_si, setPoint: states[k]!.setPoint }))],
      alarms: points.map(({ priority, point }) => ({ alarmId: point.alarmId, tag: point.tag, variableId: point.variableId, volumeId: volumeOf(point.variableId), unit: quantityOf(point.variableId).unit, direction: point.direction, active: point.phase.startsWith('active'), since_s: point.since_s, limit: point.limit, priority, phase: point.phase })),
      flows: lastFlows(),
    }),
    checkpoint: () => { throw new Error('unsupported: the F1 checkpoint is parked (RC-40)') },
    startResidual: () => { const dy = new Float64Array(y0.length); derivative(0, y0, dy); return dy },
    gasBeta: () => { const j = phaseIndex(current.split, 'gas'); return j < 0 ? 0 : current.split.amounts[j]! / sum(current.split.amounts) },
  }
}
