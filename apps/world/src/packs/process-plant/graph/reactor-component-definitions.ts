import { z } from 'zod'
import { idSchema } from '../../../core/model/index.ts'
import type { CompiledComponent, ComponentDefinition, ComponentKind } from './model.ts'
import { defineComponent, normalized, variable } from './component-definition-helpers.ts'
import { aspect, fixedSemantics } from './semantics.ts'

const primaryLoopIdsFrom = (parameters: unknown): ReadonlyArray<string> => {
  const parsed = z.object({
    primaryLoopIds: z.array(idSchema).min(1).max(64).optional(),
  }).passthrough().parse(parameters)
  return parsed.primaryLoopIds ?? []
}

/**
 * What the ex-core nuclear instruments can indicate, declared as their
 * instrument spans so displays tell a pinned reading from a value; a reading
 * beyond pins at the end of its span: the power range 0 to 120 % of rated power, the
 * intermediate range's compensated ion chamber 1e-11 A to 1e-3 A and its
 * startup-rate meter -0.5 to +5 decades a minute, the source range's
 * proportional counter up to 1e6 counts a second and its startup-rate meter
 * over the same -0.5 to +5 decades a minute.
 */
export const nuclearInstrumentSpans = {
  powerRangePercent: { min: 0, max: 120 },
  intermediateRangeCurrentAmps: { min: 1e-11, max: 1e-3 },
  intermediateRangeStartupRateDpm: { min: -0.5, max: 5 },
  sourceRangeCountRateCps: { min: 0, max: 1e6 },
  sourceRangeStartupRateDpm: { min: -0.5, max: 5 },
} as const

// How a core behaves once it is shut down, as its parameters declare it. The
// reference four-loop core declares:
// - Keepin's six delayed-neutron groups for thermal fission of U-235, beta
//   0.0065 (G. R. Keepin, Physics of Nuclear Kinetics, 1965; Lamarsh and
//   Baratta, Introduction to Nuclear Engineering, Table 7.4);
// - seven decay-heat groups fitted, within 3 % from 10 s to two days, to the
//   Wigner-Way fit of the ANS-5.1 curve for a core a year at power,
//   P / P0 = 0.0622 (t^-0.2 - (t + T)^-0.2): 6 % at shutdown, 3.7 % at 10 s,
//   2.3 % at 100 s, 1.5 % at ten minutes, 1 % at an hour;
// - the 4 % dk/k total trip reactivity and 2.7 s drop to dashpot entry that
//   Westinghouse four-loop safety analyses assume for the falling rods (FSAR
//   Chapter 15.0, rod cluster control assembly insertion characteristics),
//   the drop time the standard technical specifications hold each rod to
//   (NUREG-1431, LCO 3.1.4). The rod position indication follows the drop
//   over that time, and its rod bottom bistable reads the rods on the bottom
//   at 20 steps withdrawn of their 228-step travel, as a Westinghouse plant's
//   rod bottom lights come on.

// Where the rods stand as a Westinghouse four-loop plant's rod position
// indication reads them: four control banks (A to D) and four shutdown banks
// (SA to SD), each 228 steps of travel. The control banks move in the overlap
// program, each starting out as the bank before it reaches the bank spacing,
// full out less the overlap (228 - 100 = 128 steps); the rod demand's range,
// the 1,200 pcm the model's rods are worth, spans the last two banks (C and D,
// 128 + 228 = 356 program steps), and the program is anchored where full power
// holds the rods: the last bank 220 steps out at the critical insertion, the
// others full out. The rods are one aligned group, so a bank's position is the
// program's, not a measurement of its own; the shutdown banks stand full out
// until a trip, and no withdrawal of them is modelled. Once the trip breakers
// open, every bank falls together, at the full travel over the rods' drop time.

/** The rod banks, in the order a rod position indication shows them. */
export const shutdownRodBanks = ['A', 'B', 'C', 'D'] as const
export const controlRodBanks = ['A', 'B', 'C', 'D'] as const
/** Steps of a rod's travel, from fully inserted (0) to fully withdrawn. */
export const rodTravelSteps = 228

const rodBanksSchema = z.object({
  /** Program steps between successive control banks: full out less the overlap. */
  bankSpacingSteps: z.number().int().positive().max(rodTravelSteps),
  /** The last control bank's steps withdrawn at the critical insertion, where full power holds the rods. */
  lastBankStepsAtCriticalInsertion: z.number().finite().nonnegative().max(rodTravelSteps),
}).strict()

export type ReactorRodBanks = z.infer<typeof rodBanksSchema>

/** Delayed-neutron precursor groups the core's kinetics carries. */
export const delayedNeutronGroupCount = 6
/** Fission-product decay-heat groups the core's thermal power carries. */
export const decayHeatGroupCount = 7

const delayedNeutronsSchema = z.object({
  /** The share of fission neutrons born delayed, beta. */
  fraction: z.number().finite().gt(0).lt(0.02),
  /** Each precursor group's share of the delayed neutrons and its decay constant. */
  groups: z.array(z.object({
    relativeYield: z.number().finite().gt(0).lt(1),
    decayConstantPerS: z.number().finite().positive(),
  }).strict()).length(delayedNeutronGroupCount),
}).strict().refine(neutrons => Math.abs(neutrons.groups.reduce((sum, group) => sum + group.relativeYield, 0) - 1) < 1e-6, {
  message: 'delayed-neutron group yields must add up to 1',
})

const decayHeatGroupsSchema = z.array(z.object({
  /** The group's decay heat at equilibrium, as a share of fission power. */
  fractionOfFissionPower: z.number().finite().gt(0).lt(0.2),
  timeConstantS: z.number().finite().positive(),
}).strict()).length(decayHeatGroupCount).refine(groups => groups.reduce((sum, group) => sum + group.fractionOfFissionPower, 0) < 0.2, {
  message: 'decay heat groups must add up to less than a fifth of fission power',
})

const scramSchema = z.object({
  /** The negative reactivity all control rods insert, falling from their at-power positions, once the trip breakers open. */
  reactivityPcm: z.number().finite().positive(),
  /** The time the falling rods take to insert it. */
  insertionTimeS: z.number().finite().positive(),
  /**
   * The rod bottom bistable: the insertion at and beyond which the rod
   * position indication reads the rods on the bottom, a fraction of their
   * travel.
   */
  rodBottomInsertionFraction: normalized,
  /** The reactor trip breakers in series on the rod drive power: either one open drops the rods. */
  reactorTripBreakers: z.array(idSchema).min(1),
}).strict()

const temperatureProgramSchema = z.object({
  /** The average coolant temperature the program asks for with the turbine unloaded. */
  noLoadAverageTemperatureC: z.number().finite(),
  /** The average coolant temperature the program asks for at full turbine load. */
  fullLoadAverageTemperatureC: z.number().finite(),
  /** The turbine whose load, its steam flow over its rated flow as its first-stage pressure reads it, sets the program. */
  turbine: idSchema,
}).strict().refine(program => program.fullLoadAverageTemperatureC > program.noLoadAverageTemperatureC, {
  message: 'average temperature program full-load temperature must be above its no-load temperature',
})

export type ReactorTemperatureProgram = z.infer<typeof temperatureProgramSchema>

const temperatureProgramByComponent = new WeakMap<CompiledComponent, ReactorTemperatureProgram>()

/** A core's average temperature program, Tref against turbine load, as its parameters declare it. */
export const reactorTemperatureProgram = (component: CompiledComponent): ReactorTemperatureProgram => {
  const cached = temperatureProgramByComponent.get(component)
  if (cached !== undefined) return cached
  const parsed = temperatureProgramSchema.parse((component.parameters as Readonly<Record<string, unknown>>).temperatureProgram)
  temperatureProgramByComponent.set(component, parsed)
  return parsed
}

const reactorNeutronicsSchema = z.object({
  delayedNeutrons: delayedNeutronsSchema,
  decayHeatGroups: decayHeatGroupsSchema,
  scram: scramSchema,
  rodBanks: rodBanksSchema,
}).passthrough()

export type ReactorNeutronics = z.infer<typeof reactorNeutronicsSchema>

const neutronicsByComponent = new WeakMap<CompiledComponent, ReactorNeutronics>()

/** A core's delayed neutrons, decay heat and scram, as its parameters declare them. */
export const reactorNeutronics = (component: CompiledComponent): ReactorNeutronics => {
  const cached = neutronicsByComponent.get(component)
  if (cached !== undefined) return cached
  const parsed = reactorNeutronicsSchema.parse(component.parameters)
  neutronicsByComponent.set(component, parsed)
  return parsed
}

export const reactorComponentDefinitions: ReadonlyArray<ComponentDefinition> = [
  defineComponent({
    kind: 'reactorCore' as ComponentKind,
    label: 'Reactor Core',
    ports: {
      hotLegA: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      hotLegB: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      hotLegC: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      hotLegD: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      hotLegE: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      hotLegF: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      coldLegA: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      coldLegB: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      coldLegC: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      coldLegD: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      coldLegE: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      coldLegF: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      vesselThermal: { kind: 'thermal', direction: 'out' },
      rodDemand: { kind: 'controlSignal', direction: 'in' },
      tripSignal: { kind: 'logicSignal', direction: 'in' },
    },
    resolveAdditionalPorts: ({ parameters }) =>
      Object.fromEntries(primaryLoopIdsFrom(parameters).flatMap(loopId => [
        [`hotLeg${loopId}`, { kind: 'hydraulicThermal' as const, direction: 'out' as const, circuit: 'coolant' }],
        [`coldLeg${loopId}`, { kind: 'hydraulicThermal' as const, direction: 'in' as const, circuit: 'coolant' }],
      ])),
    parametersSchema: z.object({
      ratedPowerMw: z.number().finite().positive(),
      /** Reactor coolant pressure at which the initial coolant temperatures are sized. */
      nominalCoolantPressureMPa: z.number().finite().positive(),
      primaryLoopIds: z.array(idSchema).min(1).max(64).optional(),
      initialPowerFraction: normalized,
      initialCoolantInletTemperatureC: z.number().finite().optional(),
      coolantThermalTimeConstantS: z.number().finite().positive().optional(),
      fuelThermalTimeConstantS: z.number().finite().positive().optional(),
      fuelTemperatureRiseAtRatedPowerC: z.number().finite().positive().optional(),
      /** Delayed-neutron precursor groups, which set how fission power falls once the core is shut down. */
      delayedNeutrons: delayedNeutronsSchema,
      /** Fission-product decay heat as exponential groups; together their share of fission power at equilibrium. */
      decayHeatGroups: decayHeatGroupsSchema,
      /** What the reactor trip does to the core. */
      scram: scramSchema,
      /** How the rods' position indication reads them, bank by bank, in steps. */
      rodBanks: rodBanksSchema,
      /** The rod control's reference average coolant temperature, Tref, programmed from turbine load. */
      temperatureProgram: temperatureProgramSchema,
      referenceCoolantOutletTemperatureC: z.number().finite().optional(),
      referenceFuelTemperatureC: z.number().finite().optional(),
      coolantTemperatureFeedbackPcmPerC: z.number().finite().optional(),
      fuelTemperatureFeedbackPcmPerC: z.number().finite().optional(),
      referenceBoronConcentrationPpm: z.number().finite().nonnegative().optional(),
      boronFeedbackPcmPerPpm: z.number().finite().optional(),
      /** Reactivity per percent of the coolant's volume that is steam. */
      voidFeedbackPcmPerPercent: z.number().finite().nonpositive().optional(),
      criticalRodInsertionFraction: normalized.optional(),
      rodWorthPcm: z.number().finite().positive().optional(),
      kineticsPcmPerEfoldPerSecond: z.number().finite().positive().optional(),
      maxPowerRampFractionPerS: z.number().finite().positive().optional(),
      fuelThermalCapacityMjPerC: z.number().finite().positive(),
      nominalPrimaryFlowKgPerS: z.number().finite().positive().optional(),
      /**
       * The coolant's pressure drop through the reactor vessel, cold-leg nozzles
       * to hot-leg nozzles, at nominal primary flow: the path every loop shares.
       */
      nominalPressureDropMPa: z.number().finite().positive().optional(),
      /** The share of vessel flow that bypasses the fuel (head, baffle and guide-thimble flow), so carries no core heat. */
      coreBypassFlowFraction: z.number().finite().min(0).max(0.3).optional(),
      /** Design shaft power the running reactor coolant pumps put into the coolant; sizes the initial loop temperatures. */
      reactorCoolantPumpHeatMw: z.number().finite().nonnegative().optional(),
      /** Source-range count rate at P-6, where its high voltage is cut. */
      nominalSourceRangeCountRateCps: z.number().finite().positive().optional(),
      /** Intermediate-range current at rated power. */
      nominalIntermediateRangeCurrentAmps: z.number().finite().positive().optional(),
      /** P-6: the intermediate-range current above which the source range's high voltage is cut. */
      p6IntermediateRangeCurrentAmps: z.number().finite().positive(),
      /** P-10: the power-range reading, in percent of rated power, above which the low-power trips may be blocked. */
      p10PowerRangePercent: z.number().finite().positive().max(100),
      minimumNaturalCirculationCoolingFraction: normalized.optional(),
    }),
    semantics: fixedSemantics({
      // The core-exit thermocouples are the instrument an operator reads the core's outlet by; the mixed outlet
      // temperature beside them is the model's, at the same point (HMI review of run 23: a detail repeated both).
      keyValues: ['coreExitTemperatureC'],
      // The core is drawn filled by the coolant over it: the collapsed liquid level the vessel it heats computes.
      aspects: [aspect('level', { variable: 'collapsedLiquidLevelPercent', reading: 'value', via: 'vesselThermal' })],
      // One neutron flux read by three instruments: the source range counts it until P-6, where its high voltage is
      // cut and the intermediate range reads it as a current; above P-10 the power range reads it in percent of
      // rated power.
      widerRanges: [
        { reading: 'sourceRangeCountRateCps', wider: 'intermediateRangeCurrentAmps', while: 'aboveP6' },
        { reading: 'intermediateRangeCurrentAmps', wider: 'powerRangePercent', while: 'aboveP10' },
      ],
      // Above P-6 the source range's high voltage is cut: it counts nothing and its startup rate measures nothing.
      meaningfulWhile: [{ flag: 'sourceRangeEnergized', variables: ['sourceRangeCountRateCps', 'sourceRangeStartupRateDpm'] }],
      permissives: ['aboveP6', 'aboveP10'],
      // Rod control holds the coolant's average temperature, as the vessel the core heats reads it, to Tref.
      programs: [{ reading: 'meanPrimaryCoolantTemperatureC', via: 'vesselThermal', program: 'referenceAverageTemperatureC', deviation: 'averageTemperatureDeviationC' }],
      // After a reactor trip the rod bottom indication reads the rods on the bottom, their steps fall to none, the
      // power range falls to decay power and the intermediate range's current and startup rate fall: what E-0
      // verifies the trip by, in the order a faceplate reads them.
      shutdownReadings: ['rodsOnBottom', 'rodStepsWithdrawn', 'powerRangePercent', 'intermediateRangeCurrentAmps', 'intermediateRangeStartupRateDpm'],
      energy: [{ role: 'source', circuit: 'coolant', rate: 'totalThermalPowerMw' }],
      // The rods' average steps, bank by bank: the shutdown banks, then the control banks, each in at no steps withdrawn.
      insertion: {
        reading: 'rodStepsWithdrawn',
        insertedAt: 'min',
        groups: [shutdownRodBanks.map(bank => `shutdownBank${bank}StepsWithdrawn`), controlRodBanks.map(bank => `controlBank${bank}StepsWithdrawn`)],
      },
    }),
    variables: [
      // Fission power is what the power-range channels read: calibrated so that
      // at equilibrium it equals core thermal power, the prompt share of
      // fission energy plus the decay heat of earlier fissions.
      variable({ path: 'powerMw', label: 'Core fission power', kind: 'state', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW' }),
      variable({ path: 'fissionPowerMw', label: 'Core fission power diagnostic', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'totalThermalPowerMw', label: 'Core thermal power', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW' }),
      variable({ path: 'reactivityPcm', label: 'Reactivity', kind: 'state', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'promptReactivityPcm', label: 'Rod-programmed reactivity', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'temperatureFeedbackPcm', label: 'Temperature feedback reactivity', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'boronFeedbackPcm', label: 'Boron feedback reactivity', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'voidFeedbackPcm', label: 'Void feedback reactivity', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'effectiveReactivityPcm', label: 'Effective core reactivity', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'reactivity', unit: 'pcm', simulatorOnly: true }),
      variable({ path: 'rodInsertionFraction', label: 'Rod insertion demand', kind: 'control', discipline: 'control', writable: true, publish: 'telemetry', actuation: 'command', measurand: 'insertion', quantity: 'ratio', unit: 'fraction', limits: { hardRange: { min: 0, max: 1 } } }),
      variable({ path: 'sourceRangeEnergized', label: 'Source-range detector high voltage on', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'boolean', unit: 'boolean' }),
      variable({ path: 'sourceRangeCountRateCps', label: 'Source-range neutron count rate', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'countRate', unit: 'cps', limits: { hardRange: nuclearInstrumentSpans.sourceRangeCountRateCps, instrumentSpan: nuclearInstrumentSpans.sourceRangeCountRateCps } }),
      variable({ path: 'intermediateRangeCurrentAmps', label: 'Intermediate-range neutron current', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'electricalCurrent', unit: 'amps', limits: { hardRange: nuclearInstrumentSpans.intermediateRangeCurrentAmps, instrumentSpan: nuclearInstrumentSpans.intermediateRangeCurrentAmps } }),
      variable({ path: 'coolantInletTemperatureC', label: 'Core coolant inlet temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC' }),
      variable({ path: 'coolantOutletTemperatureC', label: 'Core coolant outlet temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC' }),
      variable({ path: 'coreExitTemperatureC', label: 'Core-exit temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC' }),
      variable({ path: 'primaryLoopNetFlowKgPerS', label: 'Net primary-loop flow through core', description: 'Signed sum of forward minus reverse loop flow; excludes external injection and RHR return. A negative value does not establish qualified reverse-core thermal behavior.', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRateDelta', unit: 'kg/s' }),
      variable({ path: 'fuelTemperatureC', label: 'Core fuel temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC', simulatorOnly: true }),
      variable({ path: 'fuelLowerTemperatureC', label: 'Lower fuel temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC', simulatorOnly: true }),
      variable({ path: 'fuelMidTemperatureC', label: 'Mid-core fuel temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC', simulatorOnly: true }),
      variable({ path: 'fuelUpperTemperatureC', label: 'Upper fuel temperature', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC', simulatorOnly: true }),
      variable({ path: 'fuelStoredEnergyMj', label: 'Fuel stored heat energy', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'energy', unit: 'MJ', simulatorOnly: true }),
      variable({ path: 'coreCoolingAvailabilityFraction', label: 'Core cooling availability', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', measurand: 'availability', quantity: 'ratio', unit: 'fraction', simulatorOnly: true }),
      variable({ path: 'coreHeatRemovalDeficitMw', label: 'Positive modeled primary heat load', description: 'Positive part of core and pump heat less SG transfer and actual liquid-boundary cooling; instantaneous diagnostic, not proof of adequate core cooling or a complete energy balance.', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'powerDelta', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'primaryLiquidBoundaryCoolingMw', label: 'Primary liquid transport cooling', description: 'Signed sensible cooling effect of actual liquid crossing the RCS boundary, referenced to hot-primary enthalpy. Closed RHR withdrawal and return are counted once; excludes steam relief, pressure work and stored energy.', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'powerDelta', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'primaryNetHeatLoadMw', label: 'Modeled primary net heat load', description: 'Signed core and pump heat less SG transfer and actual liquid-boundary cooling. A negative instantaneous value is not sustained cooldown, inventory adequacy or a complete energy residual.', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'powerDelta', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'fuelHeatupRateCPerS', label: 'Fuel heatup rate', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperatureRate', unit: 'degC/s', simulatorOnly: true }),
      variable({ path: 'decayHeatMw', label: 'Decay heat', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW', simulatorOnly: true }),
      // Each delayed-neutron precursor group as the fission power it sustains at equilibrium.
      ...Array.from({ length: delayedNeutronGroupCount }, (_, index) => variable({ path: `delayedNeutronGroup${index + 1}PowerMw`, label: `Delayed-neutron precursor group ${index + 1}`, kind: 'state', discipline: 'nuclear', writable: false, publish: 'internal', quantity: 'power', unit: 'MW' })),
      ...Array.from({ length: decayHeatGroupCount }, (_, index) => variable({ path: `decayHeatGroup${index + 1}Mw`, label: `Decay heat group ${index + 1}`, kind: 'state', discipline: 'thermal', writable: false, publish: 'internal', quantity: 'power', unit: 'MW' })),
      variable({ path: 'pumpHeatMw', label: 'Reactor coolant pump heat', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'heatToCoolantMw', label: 'Heat to coolant', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'power', unit: 'MW', simulatorOnly: true }),
      variable({ path: 'vapourGenerationKgPerS', label: 'Reactor coolant steam generation', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'flowRateDelta', unit: 'kg/s', simulatorOnly: true }),
      variable({ path: 'powerRangePercent', label: 'Power-range neutron flux', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'power', unit: 'percent', limits: { hardRange: nuclearInstrumentSpans.powerRangePercent, instrumentSpan: nuclearInstrumentSpans.powerRangePercent } }),
      variable({ path: 'aboveP10', label: 'P-10 power range above setpoint', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'boolean', unit: 'boolean' }),
      variable({ path: 'intermediateRangeStartupRateDpm', label: 'Intermediate-range startup rate', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'startupRate', unit: 'DPM', limits: { hardRange: nuclearInstrumentSpans.intermediateRangeStartupRateDpm, instrumentSpan: nuclearInstrumentSpans.intermediateRangeStartupRateDpm } }),
      variable({ path: 'aboveP6', label: 'P-6 intermediate range above setpoint', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'boolean', unit: 'boolean' }),
      variable({ path: 'referenceAverageTemperatureC', label: 'Reference average coolant temperature', kind: 'derived', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC' }),
      variable({ path: 'averageTemperatureDeviationC', label: 'Average coolant temperature deviation from reference', kind: 'derived', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'temperatureDelta', unit: 'degC' }),
      // Where the rods are, as their position indication reads it: the demand,
      // which the drives follow, until the trip breakers drop them.
      // The rods' travel bounds it; no instrument saturates there, so it declares no span.
      variable({ path: 'rodInsertedFraction', label: 'Rod position', kind: 'state', discipline: 'control', writable: false, publish: 'telemetry', measurand: 'insertion', quantity: 'ratio', unit: 'fraction', limits: { hardRange: { min: 0, max: 1 } } }),
      variable({ path: 'rodsOnBottom', label: 'Rods on bottom', kind: 'derived', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'boolean', unit: 'boolean' }),
      // Declared last, so the variables before them keep their places.
      variable({ path: 'sourceRangeStartupRateDpm', label: 'Source-range startup rate', kind: 'derived', discipline: 'nuclear', writable: false, publish: 'telemetry', quantity: 'startupRate', unit: 'DPM', limits: { hardRange: nuclearInstrumentSpans.sourceRangeStartupRateDpm, instrumentSpan: nuclearInstrumentSpans.sourceRangeStartupRateDpm } }),
      // The rods in steps withdrawn, as their position indication reads them: on average, and bank by bank.
      variable({ path: 'rodStepsWithdrawn', label: 'Rod position, steps withdrawn', kind: 'derived', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'count', unit: 'count', limits: { hardRange: { min: 0, max: rodTravelSteps } } }),
      ...shutdownRodBanks.map(bank => variable({ path: `shutdownBank${bank}StepsWithdrawn`, label: `Shutdown bank S${bank} position`, kind: 'state', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'count', unit: 'count', limits: { hardRange: { min: 0, max: rodTravelSteps } } })),
      // How fast the core-exit temperature moves, which natural circulation checks stable or falling.
      variable({ path: 'coreExitTemperatureRateCPerS', label: 'Core-exit temperature rate', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperatureRate', unit: 'degC/s' }),
      ...controlRodBanks.map(bank => variable({ path: `controlBank${bank}StepsWithdrawn`, label: `Control bank ${bank} position`, kind: 'state', discipline: 'control', writable: false, publish: 'telemetry', quantity: 'count', unit: 'count', limits: { hardRange: { min: 0, max: rodTravelSteps } } })),
    ],
  }),
  defineComponent({
    kind: 'reactorVessel' as ComponentKind,
    label: 'Reactor Vessel',
    ports: {
      coreThermal: { kind: 'thermal', direction: 'in' },
      lowerPlenum: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      upperPlenum: { kind: 'hydraulicThermal', direction: 'in', circuit: 'coolant' },
      pressurizerSurge: { kind: 'hydraulicThermal', direction: 'bidirectional', circuit: 'coolant' },
      releaseOutlet: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      letdownOutlet: { kind: 'hydraulicThermal', direction: 'out', circuit: 'coolant' },
      shutdownCoolingOutlet: { kind: 'hydraulicThermal', direction: 'out', circuit: 'shutdownCoolingSupply' },
    },
    parametersSchema: z.object({
      /** Loop coolant at the operating point's temperatures and pressure: the reference inventory deviations are read from. */
      nominalPrimaryCoolantInventoryKg: z.number().finite().positive(),
      /** The share of the loops' volume that starts filled with water; steam fills the rest. */
      initialPrimaryCoolantInventoryFraction: normalized,
      /** The loops' volume outside the pressurizer. */
      primaryCoolantVolumeM3: z.number().finite().positive(),
      /** Water-solid stiffness of the reactor coolant system, its liquid and the piping's stretch together. */
      effectiveBulkModulusMPa: z.number().finite().positive(),
      referencePrimaryCoolantTemperatureC: z.number().finite(),
      /** How fast loop water above saturation flashes to steam. */
      flashingTimeConstantS: z.number().finite().positive(),
      /** How fast loop water below saturation takes steam back. */
      condensationTimeConstantS: z.number().finite().positive(),
      /** How fast the surge line's water follows the loops' expansion and contraction. */
      surgeLineTimeConstantS: z.number().finite().positive(),
      /** Letdown flow through the orifices while the coolant is well above the letdown line's backpressure. */
      normalLetdownFlowKgPerS: z.number().finite().nonnegative().optional(),
      /** Pressure the letdown backpressure valve holds behind the orifices. */
      letdownBackpressureMPa: z.number().finite().positive(),
      /** Radiation the primary release path carries while the primary boundary is intact. */
      primaryReleaseRadiationIntactMSvPerH: z.number().finite().nonnegative().optional(),
      /** Radiation the primary release path carries while the primary boundary leaks. */
      primaryReleaseRadiationLeakingMSvPerH: z.number().finite().nonnegative().optional(),
      initialBoronConcentrationPpm: z.number().finite().nonnegative().optional(),
      collapsedLevelReferenceInventoryFraction: normalized.optional(),
    }),
    semantics: fixedSemantics({
      keyValues: ['subcoolingMarginC', 'collapsedLiquidLevelPercent'],
      aspects: [aspect('level', { variable: 'collapsedLiquidLevelPercent', reading: 'value' })],
      ratedOutflow: [{ port: 'letdownOutlet', parameter: 'normalLetdownFlowKgPerS' }],
    }),
    variables: [
      variable({ path: 'primaryCoolantInventoryKg', label: 'Primary coolant inventory', kind: 'state', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'mass', unit: 'kg', simulatorOnly: true }),
      variable({ path: 'primaryCoolantInventoryDeviationKg', label: 'Primary coolant inventory deviation', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'massDelta', unit: 'kg', simulatorOnly: true }),
      // The liquid share of the loops' volume, which a vessel level instrument (RVLIS) reads in its stead: the model
      // has no vessel-head geometry, so no RVLIS ranges, and the share reads the same with pumps running or not.
      variable({ path: 'collapsedLiquidLevelPercent', label: 'RCS collapsed liquid level (RVLIS-equivalent)', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', measurand: 'level', quantity: 'ratio', unit: 'percent' }),
      variable({ path: 'meanPrimaryCoolantTemperatureC', label: 'Mean primary coolant temperature', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperature', unit: 'degC' }),
      variable({ path: 'subcoolingMarginC', label: 'RCS subcooling margin', kind: 'derived', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'temperatureDelta', unit: 'degC' }),
      variable({ path: 'loopSteamMassKg', label: 'Reactor coolant loop steam', kind: 'state', discipline: 'thermal', writable: false, publish: 'telemetry', quantity: 'mass', unit: 'kg', simulatorOnly: true }),
      variable({ path: 'loopSteamVolumeM3', label: 'Reactor coolant loop steam volume', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'volume', unit: 'm3', simulatorOnly: true }),
      variable({ path: 'loopVoidFraction', label: 'Reactor coolant loop void fraction', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', measurand: 'void', quantity: 'ratio', unit: 'fraction', simulatorOnly: true }),
      variable({ path: 'surgeFlowKgPerS', label: 'Pressurizer surge flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRateDelta', unit: 'kg/s', simulatorOnly: true }),
      variable({ path: 'chargingFlowKgPerS', label: 'Primary charging flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s' }),
      variable({ path: 'safetyInjectionFlowKgPerS', label: 'Primary safety injection flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s' }),
      variable({ path: 'shutdownCoolingWithdrawalFlowKgPerS', label: 'RCS shutdown-cooling withdrawal flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s' }),
      variable({ path: 'letdownFlowKgPerS', label: 'Primary letdown flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s' }),
      variable({ path: 'reliefOutflowKgPerS', label: 'Primary relief outflow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s', simulatorOnly: true }),
      variable({ path: 'primaryLeakFlowKgPerS', label: 'Primary coolant boundary leak flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s', simulatorOnly: true, faultTruth: true }),
      variable({ path: 'tubeLeakFlowKgPerS', label: 'Primary-to-secondary tube leak flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRate', unit: 'kg/s', simulatorOnly: true, faultTruth: true }),
      variable({ path: 'netInventoryFlowKgPerS', label: 'Primary inventory net flow', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'flowRateDelta', unit: 'kg/s', simulatorOnly: true }),
      variable({ path: 'primaryInventoryBalanceResidualKg', label: 'Primary inventory balance residual', kind: 'derived', discipline: 'hydraulic', writable: false, publish: 'telemetry', quantity: 'massDelta', unit: 'kg', simulatorOnly: true }),
      variable({ path: 'boronConcentrationPpm', label: 'Primary coolant boron concentration', kind: 'state', discipline: 'chemical', writable: false, publish: 'telemetry', quantity: 'concentration', unit: 'ppm' }),
      variable({ path: 'primaryReleaseRadiationMSvPerH', label: 'Primary release radiation source term', kind: 'derived', discipline: 'radiological', writable: false, publish: 'telemetry', quantity: 'radiationDoseRate', unit: 'mSv/h', simulatorOnly: true }),
    ],
  }),
]
