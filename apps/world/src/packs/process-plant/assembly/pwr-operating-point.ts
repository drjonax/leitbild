import { z } from 'zod'
import type { ComponentInstanceSpec, PlantGraphSpec } from '../graph/index.ts'
import { reactorInitialThermalState } from '../reactor-initial-conditions.ts'
import { condenserThermalBalance } from '../runtime/condenser-thermodynamics.ts'
import { saturationTemperatureCFromPressureMPa, specificHeatWaterKjPerKgK } from '../runtime/thermophysics.ts'
import { compressedWaterState } from '../runtime/water-properties.ts'
import { optionalParameterNumber, libraryParameterNumber } from '../runtime/component-helpers.ts'
import { steamGeneratorFeedToSteamEnthalpyMjPerKg } from '../steam-generator-operating-level.ts'

/** Fixed total Plant rating, divided over the selected loops. These are model
 * sizing equations, evaluated once before compilation, never output corrections. */
export const pwrFullPowerParameters = (graph: PlantGraphSpec, authored: Readonly<Record<string, unknown>>): Record<string, Record<string, unknown>> => {
  const overrides = Object.fromEntries(Object.entries(authored).map(([id, value]) => [id, z.record(z.string(), z.unknown()).parse(value)]))
  const result: Record<string, Record<string, unknown>> = { ...overrides }
  const effective = (component: ComponentInstanceSpec) => ({ ...component.parameters as Record<string, unknown>, ...result[component.id] })
  // A component as sized so far: its own parameters with this function's results over them, for the parameter helpers.
  const sized = (component: ComponentInstanceSpec) => ({ id: component.id, kind: component.kind, parameters: effective(component) })
  const set = (component: ComponentInstanceSpec, values: Record<string, unknown>) => { result[component.id] = { ...values, ...overrides[component.id] } }
  const core = graph.components.find(component => component.kind === 'reactorCore')
  const turbine = graph.components.find(component => component.kind === 'turbineLoadSink')
  const condenser = graph.components.find(component => component.kind === 'condenserSink')
  const generators = graph.components.filter(component => component.kind === 'steamGenerator')
  if (!core || !turbine || !condenser || generators.length < 1) throw new Error('PWR operating point requires core, steam generators, turbine and condenser')
  set(core, { initialPowerFraction: 1 })
  const coreParameters = effective(core)
  const primaryFlow = Number(coreParameters.nominalPrimaryFlowKgPerS)
  const pumpsFor = (service: string) => graph.components.filter(component => component.kind === 'centrifugalPump' && graph.connections.some(link => String(link.from).startsWith(`${component.id}.`) && link.service === service))
  const sizePumps = (service: string, flow: number): void => {
    const pumps = pumpsFor(service)
    if (pumps.length === 0) throw new Error(`PWR operating point has no ${service} pump`)
    for (const pump of pumps) {
      const p = sized(pump)
      const loopId = p.parameters.primaryLoopId
      const loopResistance = service === 'primaryCoolant' ? graph.connections.filter(link => link.service === 'primaryCoolant' && link.metadata?.loopId === loopId).reduce((sum, link) => sum + Number(link.physical?.nominalResistance ?? 0), 0) / 0.5 : 0
      const resistanceFactor = 1 + loopResistance + libraryParameterNumber(p, 'loopResistanceCoefficient')
      set(pump, { nominalFlowKgPerS: flow / pumps.length * Math.sqrt(resistanceFactor) })
    }
  }
  sizePumps('primaryCoolant', primaryFlow)
  // Running reactor coolant pumps heat the coolant by their shaft power (flow
  // times head over density and hydraulic efficiency, the pump model's own
  // defaults), so the steam generators carry the core's heat and theirs.
  const pumpHeatMw = pumpsFor('primaryCoolant').reduce((sum, pump) => {
    const p = sized(pump)
    return p.parameters.initialRunning === false ? sum : sum + Number(p.parameters.nominalFlowKgPerS) * Number(p.parameters.nominalHeadPa) / libraryParameterNumber(p, 'fluidDensityKgPerM3') / libraryParameterNumber(p, 'hydraulicEfficiencyFraction') / 1_000_000
  }, 0)
  set(core, { ...result[core.id], reactorCoolantPumpHeatMw: pumpHeatMw })
  const thermal = reactorInitialThermalState(sized(core))
  const thermalMw = thermal.coreHeatMw + thermal.pumpHeatMw
  // Each generator boils its share of the heat at its feedwater-to-steam enthalpy rise.
  const generatorSteamFlow = (generator: ComponentInstanceSpec): number =>
    thermalMw / generators.length / steamGeneratorFeedToSteamEnthalpyMjPerKg(effective(generator))
  const steamFlow = generators.reduce((sum, generator) => sum + generatorSteamFlow(generator), 0)
  set(core, { ...result[core.id], referenceCoolantOutletTemperatureC: thermal.outlet, referenceFuelTemperatureC: thermal.average })
  for (const generator of generators) {
    const p = sized(generator)
    const secondary = saturationTemperatureCFromPressureMPa(Number(p.parameters.nominalPressureMPa))
    const recirculation = Math.max(0.8, Math.min(1.35, 0.65 + optionalParameterNumber(p, 'recirculationRatio', 4) * 0.09))
    // The lumped tube equation limits primary heat by the coolant's enthalpy
    // drop from hot leg to tube. At design balance the tube is the cold-end
    // datum, the steam generator outlet, not the hot/secondary mean.
    const tube = thermal.steamGeneratorOutlet
    if (tube <= secondary || thermal.outlet <= tube) throw new Error('PWR full-power operating point has no positive primary/secondary temperature approach')
    set(generator, {
      initialSteamFlowFraction: 1, nominalSteamFlowKgPerS: generatorSteamFlow(generator),
      heatTransferCoefficientMwPerK: thermalMw / generators.length / (recirculation * (tube - secondary)),
      initialPrimaryInletTemperatureC: thermal.outlet, initialPrimaryOutletTemperatureC: thermal.steamGeneratorOutlet,
      initialSecondaryTemperatureC: secondary, tubeMetalInitialTemperatureC: tube,
    })
  }
  const c = effective(condenser)
  const t = sized(turbine)
  const exhaustTemperature = libraryParameterNumber(t, 'exhaustTemperatureAtFullLoadC')
  const baseline = {
    steamFlow, steamTemperature: exhaustTemperature, nominalSteamFlow: steamFlow,
    coolingWaterInletTemperature: Number(c.coolingWaterTemperatureC),
    coolingWaterDesignDeltaT: Number(c.coolingWaterDesignDeltaTK), condensateApproach: Number(c.condensateApproachTemperatureK),
  }
  const heat = condenserThermalBalance({ ...baseline, coolingWaterFlow: Number(c.nominalCoolingWaterFlowKgPerS) }).requiredHeatRemoval
  const coolingWaterFlow = heat * 1_000 / (specificHeatWaterKjPerKgK * baseline.coolingWaterDesignDeltaT)
  const balancedCondenser = condenserThermalBalance({ ...baseline, coolingWaterFlow })
  set(condenser, { nominalSteamFlowKgPerS: steamFlow, maxCondensateOutletFlowKgPerS: steamFlow, nominalCoolingWaterFlowKgPerS: coolingWaterFlow,
    initialSteamFlowFraction: 1, initialSteamTemperatureC: exhaustTemperature })
  // The generator delivers the steam generators' heat at the turbine cycle's
  // gross efficiency.
  set(turbine, {
    initialLoadFraction: 1, nominalSteamFlowKgPerS: steamFlow, nominalSteamPressureMPa: Number(effective(generators[0]!).nominalPressureMPa), nominalBackPressurePa: balancedCondenser.targetBackPressure,
    nominalElectricMw: thermalMw * Number(t.parameters.grossCycleEfficiencyFraction),
  })
  // The feed regulating valves stand at the opening they declare (their
  // initialPositionFraction) at full power, with margin to pick up load: the
  // feed pumps and the feedwater tank's outlet are sized so that, wide open,
  // the valves pass the full-power feed over that opening.
  const feedsFeedwater = (component: ComponentInstanceSpec): boolean => graph.connections.some(link => String(link.from).startsWith(`${component.id}.`) && link.service === 'feedwater')
  const feedValveOpenings = [...new Set(graph.components.filter(component => component.kind === 'processValve' && feedsFeedwater(component)).map(valve => Number(effective(valve).initialPositionFraction)))]
  const feedValveOpening = feedValveOpenings[0]
  if (feedValveOpenings.length !== 1 || feedValveOpening === undefined || !(feedValveOpening > 0 && feedValveOpening <= 1)) {
    throw new Error('PWR operating point needs its feed regulating valves to declare one full-power opening above 0 and at most 1')
  }
  const feedCapacity = steamFlow / feedValveOpening
  for (const [service, flow] of [['feedwater', feedCapacity], ['condensate', steamFlow], ['coolingWater', coolingWaterFlow]] as const) sizePumps(service, flow)
  const meanTemperature = (thermal.inlet + thermal.outlet) / 2
  for (const component of graph.components) {
    if (component.kind === 'reactorVessel') {
      // The loops hold water at the operating point's mean temperature and pressure.
      const density = compressedWaterState(meanTemperature, Number(coreParameters.nominalCoolantPressureMPa)).densityKgPerM3
      set(component, { referencePrimaryCoolantTemperatureC: meanTemperature, nominalPrimaryCoolantInventoryKg: density * Number(effective(component).primaryCoolantVolumeM3) })
    }
    // Rod control's Tref program, and the pressurizer's level program, reach
    // their full-load ends at the operating point's mean coolant temperature.
    if (component.kind === 'reactorCore') {
      const temperatureProgram = z.record(z.string(), z.unknown()).parse(effective(component).temperatureProgram)
      set(component, { ...result[component.id], temperatureProgram: { ...temperatureProgram, fullLoadAverageTemperatureC: meanTemperature } })
    }
    if (component.kind === 'pressurizer') {
      const levelControl = z.record(z.string(), z.unknown()).parse(effective(component).levelControl)
      set(component, { levelControl: { ...levelControl, fullLoadAverageTemperatureC: meanTemperature } })
    }
    if (component.kind === 'processTank' && feedsFeedwater(component)) set(component, { makeupFlowKgPerS: 0, maxOutletFlowKgPerS: feedCapacity })
    // Letdown reaches the volume control tank at cold-leg temperature, since
    // the CVCS heat exchangers are not modelled, so in a steady plant the tank
    // and the charging it supplies are at that temperature too.
    if (component.kind === 'processTank' && graph.connections.some(link => String(link.to).startsWith(`${component.id}.`) && link.service === 'letdown')) set(component, { initialTemperatureC: thermal.inlet })
    if (component.kind === 'processTank' && graph.connections.some(link => String(link.from).startsWith(`${component.id}.`) && link.service === 'coolingWater')) {
      // This operating point sizes the condenser pumps from its thermal duty.
      // Size the source once for all pumps it feeds, including service water,
      // rather than granting the full source budget separately to each service.
      // Explicit authored capacity overrides still win through set(); the live
      // solver never enlarges this physical capacity to satisfy a demand.
      const outletPumpIds = new Set(graph.connections.filter(link => link.connectionKind === 'fluidFlow' && String(link.from).startsWith(`${component.id}.`))
        .map(link => String(link.to).slice(0, String(link.to).lastIndexOf('.'))))
      let sourceDesignFlow = 0
      for (const id of outletPumpIds) {
        const pump = graph.components.find(candidate => candidate.id === id)
        if (pump?.kind !== 'centrifugalPump') throw new Error(`PWR cooling-source sizing requires a pump at ${id}`)
        sourceDesignFlow += Number(effective(pump).nominalFlowKgPerS)
      }
      set(component, { makeupFlowKgPerS: coolingWaterFlow, maxOutletFlowKgPerS: sourceDesignFlow })
    }
    if (component.kind === 'processValve' && feedsFeedwater(component)) {
      const p = effective(component)
      const controller = z.record(z.string(), z.unknown()).parse(p.controller)
      set(component, { initialPositionFraction: feedValveOpening, controller: { ...controller, biasPositionFraction: feedValveOpening } })
    }
  }
  return result
}
