import { primaryLoopPumpForLink, ratedFlowForLink, type CompiledComponent, type CompiledProcessLink, type VariablePath } from '../../graph/index.ts'
import type { CompiledProcessPlant } from '../../plant-compiler.ts'
import { reactorInitialThermalState } from '../../reactor-initial-conditions.ts'
import {
  componentVariablePath,
  processLinkVariablePath,
  type ComponentBehaviorDefinition,
  type ComponentInitialReconciliationDefinition,
  type ProcessPlantBehaviorContext,
} from '../behavior-contract.ts'
import { deltaTChannelSpans } from '../../graph/instrumentation-component-definitions.ts'
import { clamp, parameterNumber, relaxToward } from '../component-helpers.ts'
import { primaryLoopLegReversed } from '../primary-loop-hydraulics.ts'
import { primarySystemPressurizer, primarySystemReactorCore, primarySystemReactorVessel } from '../system-topology.ts'
import { componentHasElectricalPower } from './electrical-behaviors.ts'

interface LoopLegs {
  readonly hotLeg: CompiledProcessLink
  readonly coldLeg: CompiledProcessLink
  /** The loop's reactor coolant pump, whose run feedback says the loop has forced flow. */
  readonly pump: CompiledComponent
  /** The flow the cold leg is rated for, the loop's share of the core's. */
  readonly ratedFlowKgPerS: number
}

const loopLegsCache = new WeakMap<CompiledComponent, LoopLegs>()

const required = <T>(value: T | null | undefined, message: string): T => {
  if (value === null || value === undefined) throw new Error(message)
  return value
}

// A channel's RTDs sit on its loop's legs: the hot leg runs from the core's
// hotLeg<loop> port to the loop's steam generator (the surge line leaves the
// same port for the pressurizer), and the cold leg is the primary coolant
// leaving that steam generator: the links the loop's TE hot and cold tags read.
const loopLegsFor = (system: CompiledProcessPlant, channel: CompiledComponent): LoopLegs => {
  const cached = loopLegsCache.get(channel)
  if (cached !== undefined) return cached
  const loopId = required(channel.metadata?.loopId, `delta-T channel ${channel.id} names no loop`)
  const core = required(primarySystemReactorCore(system), `delta-T channel ${channel.id} needs a reactor core`)
  const outgoing = (component: CompiledComponent) => (system.graph.outgoingLinksByComponent[component.index] ?? []).map(index => system.graph.links[index]!)
  const hotLeg = required(
    outgoing(core).find(link => link.service === 'primaryCoolant'
      && String(link.fromPortName) === `hotLeg${loopId}`
      && system.graph.components[link.toComponentIndex]?.kind === 'steamGenerator'),
    `delta-T channel ${channel.id} finds no hot leg ${loopId} from the core to a steam generator`,
  )
  const steamGenerator = system.graph.components[hotLeg.toComponentIndex]!
  const coldLeg = required(
    outgoing(steamGenerator).find(link => link.service === 'primaryCoolant'),
    `delta-T channel ${channel.id} finds no cold leg leaving ${steamGenerator.id}`,
  )
  const pump = required(primaryLoopPumpForLink(system.graph, coldLeg), `delta-T channel ${channel.id} finds no reactor coolant pump on cold leg ${coldLeg.id}`)
  const ratedFlowKgPerS = required(ratedFlowForLink(system.graph, coldLeg), `delta-T channel ${channel.id} finds no rated flow for cold leg ${coldLeg.id}`)
  const legs = { hotLeg, coldLeg, pump, ratedFlowKgPerS }
  loopLegsCache.set(channel, legs)
  return legs
}

const deltaTChannelReadings = (system: CompiledProcessPlant, channel: CompiledComponent, context: ProcessPlantBehaviorContext) => {
  const { hotLeg, coldLeg, pump, ratedFlowKgPerS } = loopLegsFor(system, channel)
  const core = primarySystemReactorCore(system)!
  const pressurizer = required(primarySystemPressurizer(system), `delta-T channel ${channel.id} needs a pressurizer pressure channel`)
  const hot = context.readNumber(processLinkVariablePath(hotLeg, 'temperatureC'))
  const cold = context.readNumber(processLinkVariablePath(coldLeg, 'temperatureC'))
  const deltaT = hot - cold
  const averageTemperature = (hot + cold) / 2
  // dT0 and T' are the loop delta-T and Tavg the core's own heat balance gives at rated power.
  const rated = reactorInitialThermalState({ ...core, parameters: { ...core.parameters as Record<string, unknown>, initialPowerFraction: 1 } })
  const ratedDeltaT = rated.outlet - rated.inlet
  const ratedAverageTemperature = (rated.outlet + rated.inlet) / 2
  const pressureDeviation = context.readNumber(componentVariablePath(pressurizer, 'pressureMPa')) - parameterNumber(pressurizer, 'nominalPressureMPa')
  const temperatureDeviation = averageTemperature - ratedAverageTemperature
  // A setpoint is a delta-T, so the channel's output stops at zero.
  const overtemperatureSetpoint = Math.max(0, ratedDeltaT * (
    parameterNumber(channel, 'overtemperatureK1')
    - parameterNumber(channel, 'overtemperatureK2PerC') * temperatureDeviation
    + parameterNumber(channel, 'overtemperatureK3PerMPa') * pressureDeviation
  ))
  const overpowerSetpoint = Math.max(0, ratedDeltaT * (
    parameterNumber(channel, 'overpowerK4')
    - parameterNumber(channel, 'overpowerK6PerC') * Math.max(0, temperatureDeviation)
  ))
  // The cold leg carries the loop's flow forward, or, driven backwards by the other loops, none it would read.
  const forwardFlow = primaryLoopLegReversed(system, coldLeg, context) ? 0 : Math.max(0, context.readNumber(processLinkVariablePath(coldLeg, 'flowKgPerS')))
  return {
    deltaT,
    averageTemperature,
    overtemperatureSetpoint,
    overpowerSetpoint,
    deltaTPowerPercent: clamp(deltaT / ratedDeltaT * 100, deltaTChannelSpans.deltaTPowerPercent.min, deltaTChannelSpans.deltaTPowerPercent.max),
    forcedFlow: context.readBoolean(componentVariablePath(pump, 'runningState')),
    loopFlowFraction: clamp(forwardFlow / ratedFlowKgPerS, deltaTChannelSpans.loopFlowFraction.min, deltaTChannelSpans.loopFlowFraction.max),
  }
}

const deltaTChannelWrites = ['deltaTC', 'averageTemperatureC', 'overtemperatureSetpointC', 'overpowerSetpointC', 'overtemperatureMarginC', 'overpowerMarginC', 'deltaTPowerPercent', 'forcedFlow', 'supplyAvailable', 'powerIndicationAvailable', 'hotLegTemperatureRateCPerS', 'loopFlowFraction']

// The hot leg the channel read last, from its own delta-T and average temperature.
const previousHotLegC = (channel: CompiledComponent, context: ProcessPlantBehaviorContext): number =>
  context.readNumber(componentVariablePath(channel, 'averageTemperatureC')) + context.readNumber(componentVariablePath(channel, 'deltaTC')) / 2

const writeDeltaTChannel = (system: CompiledProcessPlant, channel: CompiledComponent, context: ProcessPlantBehaviorContext, hotLegRateCPerS: (hotLegC: number) => number): void => {
  const reading = deltaTChannelReadings(system, channel, context)
  const powered = componentHasElectricalPower(system, channel, context, 'power')
  context.write(componentVariablePath(channel, 'supplyAvailable'), powered)
  context.write(componentVariablePath(channel, 'hotLegTemperatureRateCPerS'), hotLegRateCPerS(reading.averageTemperature + reading.deltaT / 2))
  context.write(componentVariablePath(channel, 'deltaTC'), reading.deltaT)
  context.write(componentVariablePath(channel, 'averageTemperatureC'), reading.averageTemperature)
  context.write(componentVariablePath(channel, 'overtemperatureSetpointC'), reading.overtemperatureSetpoint)
  context.write(componentVariablePath(channel, 'overpowerSetpointC'), reading.overpowerSetpoint)
  context.write(componentVariablePath(channel, 'overtemperatureMarginC'), reading.overtemperatureSetpoint - reading.deltaT)
  context.write(componentVariablePath(channel, 'overpowerMarginC'), reading.overpowerSetpoint - reading.deltaT)
  context.write(componentVariablePath(channel, 'deltaTPowerPercent'), reading.deltaTPowerPercent)
  // This flag qualifies the indicated delta-T power. Physical loop flow and
  // private thermal calculations continue independently of instrument power.
  context.write(componentVariablePath(channel, 'forcedFlow'), reading.forcedFlow)
  context.write(componentVariablePath(channel, 'powerIndicationAvailable'), powered && reading.forcedFlow)
  context.write(componentVariablePath(channel, 'loopFlowFraction'), reading.loopFlowFraction)
}

const balanceVessel = (system: CompiledProcessPlant, balance: CompiledComponent): CompiledComponent =>
  required(primarySystemReactorVessel(system), `RCS inventory balance ${balance.id} needs a reactor vessel`)

// The reactor coolant system's water is the loops' and the pressurizer's: the
// surge between them, and the steam the pressurizer holds over its water,
// moves coolant inside the system and is no leak.
const rcsInventoryKg = (system: CompiledProcessPlant, balance: CompiledComponent, context: Pick<ProcessPlantBehaviorContext, 'readNumber'>): number => {
  const pressurizer = required(primarySystemPressurizer(system), `RCS inventory balance ${balance.id} needs a pressurizer`)
  return context.readNumber(componentVariablePath(balanceVessel(system, balance), 'primaryCoolantInventoryKg'))
    + context.readNumber(componentVariablePath(pressurizer, 'waterInventoryKg'))
    + context.readNumber(componentVariablePath(pressurizer, 'steamMassKg'))
}

const rcsInventoryReads = ['vessel.chargingFlowKgPerS', 'vessel.safetyInjectionFlowKgPerS', 'vessel.letdownFlowKgPerS', 'vessel.shutdownCoolingWithdrawalFlowKgPerS', 'pressurizer.reliefFlowKgPerS', 'pressurizer.safetyValveFlowKgPerS', 'vessel.primaryCoolantInventoryKg', 'pressurizer.waterInventoryKg', 'pressurizer.steamMassKg', 'leakRateKgPerS', 'balancedInventoryKg']

interface ActedReading {
  readonly path: VariablePath
  readonly equals: boolean
}

const actedReadingsCache = new WeakMap<CompiledComponent, ReadonlyArray<ActedReading>>()

// The readings a manual actuation is acted by, each an on/off variable of the Plant.
const actedReadingsFor = (system: CompiledProcessPlant, logic: CompiledComponent): ReadonlyArray<ActedReading> => {
  const cached = actedReadingsCache.get(logic)
  if (cached !== undefined) return cached
  const readings = (logic.parameters as { readonly actedWhen: ReadonlyArray<ActedReading> }).actedWhen.map(reading => {
    const variable = required(system.graph.variables.find(candidate => candidate.path === reading.path), `manual actuation ${logic.id} is acted when ${reading.path} reads ${reading.equals}, which is not a variable of the Plant`)
    if (variable.descriptor.quantity !== 'boolean') throw new Error(`manual actuation ${logic.id} is acted when ${reading.path} reads ${reading.equals}, which is not an on/off reading`)
    return reading
  })
  actedReadingsCache.set(logic, readings)
  return readings
}

const manualActuationWrites = ['pushbutton', 'demanded']

// The demand, held from a press until the actuation has acted; the pushbutton springs back.
const writeManualActuation = (system: CompiledProcessPlant, logic: CompiledComponent, context: ProcessPlantBehaviorContext): void => {
  const acted = actedReadingsFor(system, logic).every(reading => context.readBoolean(reading.path) === reading.equals)
  const pressed = context.readBoolean(componentVariablePath(logic, 'pushbutton'))
  context.write(componentVariablePath(logic, 'demanded'), !acted && (pressed || context.readBoolean(componentVariablePath(logic, 'demanded'))))
  context.write(componentVariablePath(logic, 'pushbutton'), false)
}

const siBlockWrites = ['blockPushbutton', 'blocked', 'belowP11']

// P-11, P-4 and the block memory, from this step's pressure and breaker contacts; the pushbutton springs back.
const writeSafetyInjectionBlock = (system: CompiledProcessPlant, logic: CompiledComponent, context: ProcessPlantBehaviorContext, held: boolean): void => {
  const pressurizer = required(primarySystemPressurizer(system), `SI block logic ${logic.id} needs a pressurizer pressure channel`)
  const breakers = (logic.parameters as { readonly reactorTripBreakers: ReadonlyArray<string> }).reactorTripBreakers.map(id =>
    required(system.graph.componentIndexById.get(id as never), `SI block logic ${logic.id} names reactor trip breaker ${id}, which is not a component of the Plant`))
  const belowP11 = context.readNumber(componentVariablePath(pressurizer, 'pressureMPa')) < parameterNumber(logic, 'p11PressureMPa')
  const reactorTripped = breakers.some(index => !context.readBoolean(componentVariablePath(system.graph.components[index]!, 'closedState')))
  const blocked = belowP11 && reactorTripped && (held || context.readBoolean(componentVariablePath(logic, 'blockPushbutton')))
  context.write(componentVariablePath(logic, 'belowP11'), belowP11)
  context.write(componentVariablePath(logic, 'blocked'), blocked)
  context.write(componentVariablePath(logic, 'blockPushbutton'), false)
}

export const instrumentationBehaviorDefinitions: ReadonlyArray<ComponentBehaviorDefinition> = [
  {
    id: 'delta-t-protection-channel',
    // Last in the step, so it reads the loop temperatures the step before
    // solved: a one-second RTD lag, shorter than a real RTD's few seconds.
    phase: 'updateComponentState',
    componentKind: 'deltaTProtectionChannel',
    reads: ['hot leg:temperatureC', 'cold leg:temperatureC', 'cold leg:flowKgPerS', 'loop pump runningState', 'loop pump loopReverseFlowKgPerS', 'pressurizer.pressureMPa', 'reactorCore rated heat balance'],
    writes: deltaTChannelWrites,
    update: ({ system, component, context }): void => {
      const previous = previousHotLegC(component, context)
      writeDeltaTChannel(system, component, context, hotLeg => (hotLeg - previous) / context.dtSeconds)
    },
  },
  {
    id: 'rcs-inventory-balance',
    // After the vessel's own update, so the flows and the inventory are this step's.
    phase: 'updateComponentState',
    componentKind: 'rcsInventoryBalance',
    reads: rcsInventoryReads,
    writes: ['leakRateKgPerS', 'balancedInventoryKg'],
    update: ({ system, component, context }): void => {
      const vessel = balanceVessel(system, component)
      const flow = (localPath: string) => context.readNumber(componentVariablePath(vessel, localPath))
      const inventory = rcsInventoryKg(system, component, context)
      const inventoryChange = (inventory - context.readNumber(componentVariablePath(component, 'balancedInventoryKg'))) / Math.max(context.dtSeconds, 1e-9)
      // Relief is the pressurizer's own this step, as its inventory is: the
      // relief line's flow trails it by a step, which a sudden change in
      // relief, as the pressurizer goes solid, would read as a leak.
      const pressurizer = required(primarySystemPressurizer(system), `RCS inventory balance ${component.id} needs a pressurizer`)
      const relief = context.readNumber(componentVariablePath(pressurizer, 'reliefFlowKgPerS'))
        + context.readNumber(componentVariablePath(pressurizer, 'safetyValveFlowKgPerS'))
      // The injection reading includes actual RHR return. Its corresponding
      // achieved RCS withdrawal is another identified boundary flow, not a
      // leak or makeup. Count both independently: a lost return still changes
      // inventory, while a separate unaccounted loss must remain visible.
      const unaccounted = flow('chargingFlowKgPerS') + flow('safetyInjectionFlowKgPerS')
        - flow('letdownFlowKgPerS') - flow('shutdownCoolingWithdrawalFlowKgPerS') - relief - inventoryChange
      const leakRate = context.readNumber(componentVariablePath(component, 'leakRateKgPerS'))
      context.write(componentVariablePath(component, 'leakRateKgPerS'), relaxToward(leakRate, unaccounted, context.dtSeconds, parameterNumber(component, 'averagingTimeConstantS')))
      context.write(componentVariablePath(component, 'balancedInventoryKg'), inventory)
    },
  },
  {
    id: 'safety-injection-block-logic',
    phase: 'updateComponentState',
    componentKind: 'safetyInjectionBlockLogic',
    reads: ['blockPushbutton', 'blocked', 'pressurizer.pressureMPa', 'reactor trip breakers closedState'],
    writes: siBlockWrites,
    update: ({ system, component, context }): void =>
      writeSafetyInjectionBlock(system, component, context, context.readBoolean(componentVariablePath(component, 'blocked'))),
  },
  {
    id: 'manual-actuation',
    // After the electrical solution, so the trip breakers' contacts and the generator's breaker are this step's.
    phase: 'updateComponentState',
    componentKind: 'manualActuation',
    reads: ['pushbutton', 'demanded', 'actedWhen readings'],
    writes: manualActuationWrites,
    update: ({ system, component, context }): void => writeManualActuation(system, component, context),
  },
]

export const instrumentationInitialReconciliationDefinitions: ReadonlyArray<ComponentInitialReconciliationDefinition> = [
  {
    id: 'delta-t-protection-channel-initial-state',
    componentKind: 'deltaTProtectionChannel',
    // Its RTDs read the loop legs, so it starts from their temperatures once the links are solved.
    afterLinks: true,
    reads: ['hot leg:temperatureC', 'cold leg:temperatureC', 'cold leg:flowKgPerS', 'loop pump runningState', 'loop pump loopReverseFlowKgPerS', 'pressurizer.pressureMPa', 'reactorCore rated heat balance'],
    writes: deltaTChannelWrites,
    // With no reading before it, the hot leg has no trend yet.
    reconcile: ({ system, component, context }): void => writeDeltaTChannel(system, component, context, () => 0),
  },
  {
    id: 'rcs-inventory-balance-initial-state',
    componentKind: 'rcsInventoryBalance',
    reads: ['vessel.primaryCoolantInventoryKg', 'pressurizer.waterInventoryKg', 'pressurizer.steamMassKg'],
    writes: ['leakRateKgPerS', 'balancedInventoryKg'],
    // After the pressurizer and the loops have taken their initial inventories.
    afterLinks: true,
    reconcile: ({ system, component, context }): void => {
      context.write(componentVariablePath(component, 'leakRateKgPerS'), 0)
      context.write(componentVariablePath(component, 'balancedInventoryKg'), rcsInventoryKg(system, component, context))
    },
  },
  {
    id: 'manual-actuation-initial-state',
    componentKind: 'manualActuation',
    reads: ['actedWhen readings'],
    writes: manualActuationWrites,
    // A Plant starts with no button pressed and nothing demanded; this checks what its actuation is acted by.
    afterLinks: true,
    reconcile: ({ system, component, context }): void => writeManualActuation(system, component, context),
  },
  {
    id: 'safety-injection-block-logic-initial-state',
    componentKind: 'safetyInjectionBlockLogic',
    reads: ['pressurizer.pressureMPa', 'reactor trip breakers closedState'],
    writes: siBlockWrites,
    // A Plant starts with no block set.
    reconcile: ({ system, component, context }): void => writeSafetyInjectionBlock(system, component, context, false),
  },
]
