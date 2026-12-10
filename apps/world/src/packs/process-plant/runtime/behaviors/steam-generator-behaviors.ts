import { componentVariablePath, type ComponentBehaviorDefinition } from '../behavior-contract.ts'
import { clamp, optionalParameterNumber, parameterNumber, relaxToward, libraryParameterNumber } from '../component-helpers.ts'
import {
  averageIncomingComponentLinkValue as averageIncomingLinkValue,
  averageOutgoingComponentLinkValue as averageOutgoingLinkValue,
  incomingComponentLinks,
  sumOutgoingComponentLinkValue,
} from '../component-link-helpers.ts'
import { primaryLoopLegReversed } from '../primary-loop-hydraulics.ts'
import { inventoryBalanceStep } from '../physics.ts'
import { primarySystemPressurizer, primarySystemReactorCore } from '../system-topology.ts'
import { steamGeneratorFeedToSteamEnthalpyMjPerKg, steamGeneratorLevelOnSpanPercent, steamGeneratorNarrowRange, steamGeneratorWideRange } from '../../steam-generator-operating-level.ts'
import {
  heatMwFromWaterFlowAndDeltaT,
  saturationTemperatureCFromPressureMPa,
} from '../thermophysics.ts'
import { liquidEnthalpyKjPerKg, liquidTemperatureCFromEnthalpy } from '../water-properties.ts'
import { steamGeneratorDomeState } from '../steam-generator-dome.ts'
import { finiteSteamGeneratorMetalRates } from '../steam-generator-thermal.ts'

type SteamGeneratorBehaviorInput = Parameters<ComponentBehaviorDefinition['update']>[0]

const primaryCoolantPressureMPa = ({ system, component, context }: SteamGeneratorBehaviorInput): number => {
  // The reduced primary thermal balance and its initialized enthalpies use
  // one bulk pressure. Local hydraulic pressure drops remain in the links;
  // mixing those local pressures into only the SG's h(T,p) would introduce
  // an unaccounted thermal reference change at an otherwise steady point.
  const pressurizer = primarySystemPressurizer(system)
  if (pressurizer !== null) return context.readNumber(componentVariablePath(pressurizer, 'pressureMPa'))
  const inlet = averageIncomingLinkValue(system, component, 'pressureMPa', context, link => link.service === 'primaryCoolant')
  if (inlet === null) throw new Error(`steam generator ${component.id} requires a primary thermodynamic pressure from its bulk pressurizer or declared primary inlet`)
  return inlet
}

/** The temperature of the reactor coolant entering a generator's tubes: from
 * its hot leg, or, while the other loops drive its loop backwards, from its
 * cold side, the downcomer's water coming back through its pump. */
const enteringPrimaryCoolantTemperatureC = ({ system, component, context }: SteamGeneratorBehaviorInput): number | null => {
  const reversed = incomingComponentLinks(system, component).some(link => link.service === 'primaryCoolant' && primaryLoopLegReversed(system, link, context))
  return reversed
    ? averageOutgoingLinkValue(system, component, 'temperatureC', context, link => link.service === 'primaryCoolant')
    : averageIncomingLinkValue(system, component, 'temperatureC', context, link => link.service === 'primaryCoolant')
}

/** Heat the reactor coolant gives up cooling from one temperature to another,
 * from its enthalpy at coolant pressure: hot coolant holds 5.2–6.4 kJ/kg K. */
const primaryCoolantHeatMw = (flowKgPerS: number, fromTemperatureC: number, toTemperatureC: number, pressureMPa: number): number =>
  fromTemperatureC <= toTemperatureC
    ? 0
    : flowKgPerS * (liquidEnthalpyKjPerKg(fromTemperatureC, pressureMPa) - liquidEnthalpyKjPerKg(toTemperatureC, pressureMPa)) / 1_000

export const steamGeneratorBehaviorDefinitions: ReadonlyArray<ComponentBehaviorDefinition> = [
  {
    id: 'steam-generator-heat-transfer',
    phase: 'solveThermalTransfer',
    componentKind: 'steamGenerator',
    reads: ['tubeMetalTemperatureC', 'secondaryTemperatureC', 'secondaryInventoryKg', 'collapsedLevelPercent', 'swellLevelPercent', 'voidFraction', 'incoming:primaryCoolant.temperatureC', 'incoming:primaryCoolant.flowKgPerS'],
    writes: ['heatTransferMw', 'secondaryHeatTransferMw', 'steamFlowKgPerS', 'boilingRateKgPerS', 'tubeCoverageFraction', 'tubeUncoveredFraction', 'availableHeatTransferFraction'],
    update: (input): void => {
      const { system, component, context } = input
      const primaryWaterTemperature = enteringPrimaryCoolantTemperatureC(input)
        ?? context.readNumber(componentVariablePath(component, 'primaryInletTemperatureC'))
      const primaryWaterFlow = averageIncomingLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'primaryCoolant') ?? 0
      const secondaryTemperature = context.readNumber(componentVariablePath(component, 'secondaryTemperatureC'))
      const tubeMetalTemperature = context.readNumber(componentVariablePath(component, 'tubeMetalTemperatureC'))
      // The tubes are covered while the two-phase mixture (collapsed water and
      // its boiling swell, in fractions of the full-scale inventory) stands
      // above the bundle. The narrow range spans the region above it, so they
      // transfer heat in full at any narrow-range level, the low-low trip set
      // point included, and uncover only as the generator boils toward dry.
      // The mixture swells by the voids in the water there is, so a generator
      // boiled dry has no mixture left to cover them, however hard it boiled.
      const collapsedLevel = context.readNumber(componentVariablePath(component, 'collapsedLevelPercent'))
      const voidFraction = clamp(context.readNumber(componentVariablePath(component, 'voidFraction')), 0, 0.95)
      const mixtureSwell = Math.min(context.readNumber(componentVariablePath(component, 'swellLevelPercent')), collapsedLevel * voidFraction / (1 - voidFraction))
      const levelFraction = clamp((collapsedLevel + mixtureSwell) / 100, 0, 1)
      const tubeBottomLevel = libraryParameterNumber(component, 'tubeBundleBottomLevelPercent')
      const tubeTopLevel = optionalParameterNumber(component, 'tubeBundleTopLevelPercent', tubeBottomLevel + 0.05)
      const tubeCoverage = clamp((levelFraction - tubeBottomLevel) / Math.max(0.01, tubeTopLevel - tubeBottomLevel), 0, 1)
      const tubeUncovered = 1 - tubeCoverage
      const minimumHeatTransferFraction = libraryParameterNumber(component, 'minimumUncoveredTubeHeatTransferFraction')
      const availableHeatTransferFraction = clamp(minimumHeatTransferFraction + (1 - minimumHeatTransferFraction) * tubeCoverage, minimumHeatTransferFraction, 1)
      const recirculationRatio = optionalParameterNumber(component, 'recirculationRatio', 4)
      const recirculationHeatTransferFactor = clamp(0.65 + recirculationRatio * 0.09, 0.8, 1.35)
      const secondaryTransferCapacity = parameterNumber(component, 'heatTransferCoefficientMwPerK')
        * recirculationHeatTransferFactor
        * Math.max(0, tubeMetalTemperature - secondaryTemperature)
      // The coolant cannot give more than cooling it to the secondary
      // temperature. Cold water's specific heat is the least any liquid water
      // has, so while the tubes take less than that bound, they limit and the
      // coolant's enthalpy need not be evaluated.
      const primaryTransferCapacity = parameterNumber(component, 'heatTransferCoefficientMwPerK') * Math.max(0, primaryWaterTemperature - tubeMetalTemperature)
      const coldWaterFlowCapacity = heatMwFromWaterFlowAndDeltaT(primaryWaterFlow, Math.max(0, primaryWaterTemperature - tubeMetalTemperature))
      const primaryRequested = primaryTransferCapacity <= coldWaterFlowCapacity ? primaryTransferCapacity
        : Math.min(primaryTransferCapacity, primaryCoolantHeatMw(primaryWaterFlow, primaryWaterTemperature, tubeMetalTemperature, primaryCoolantPressureMPa(input)))
      const feedToSteamEnthalpy = steamGeneratorFeedToSteamEnthalpyMjPerKg(component.parameters as Record<string, unknown>)
      const liquidInventory = Math.max(0, context.readNumber(componentVariablePath(component, 'secondaryInventoryKg')))
      const finiteBoilingCapacity = context.dtSeconds > 0 ? liquidInventory / context.dtSeconds : liquidInventory > 0 ? Number.POSITIVE_INFINITY : 0
      const rates = finiteSteamGeneratorMetalRates({ metalTemperatureC: tubeMetalTemperature, primaryTemperatureC: primaryWaterTemperature,
        secondaryTemperatureC: secondaryTemperature, capacityMjPerC: libraryParameterNumber(component, 'tubeMetalThermalCapacityMjPerK'),
        primaryRequestedMw: primaryRequested, secondaryRequestedMw: secondaryTransferCapacity * availableHeatTransferFraction,
        evaporationCapacityMw: finiteBoilingCapacity * feedToSteamEnthalpy, dtSeconds: context.dtSeconds })
      // This retains the declared design-feed enthalpy approximation; the
      // saturated-dome pressure closure does not establish a two-phase energy
      // equation of state or calibrated off-design feedwater sensible energy.
      const boilingRate = rates.secondaryMw / feedToSteamEnthalpy
      context.write(componentVariablePath(component, 'heatTransferMw'), rates.primaryMw)
      context.write(componentVariablePath(component, 'secondaryHeatTransferMw'), rates.secondaryMw)
      context.write(componentVariablePath(component, 'boilingRateKgPerS'), boilingRate)
      context.write(componentVariablePath(component, 'steamFlowKgPerS'), Math.min(boilingRate, libraryParameterNumber(component, 'nominalSteamFlowKgPerS') * 1.25))
      context.write(componentVariablePath(component, 'tubeCoverageFraction'), tubeCoverage)
      context.write(componentVariablePath(component, 'tubeUncoveredFraction'), tubeUncovered)
      context.write(componentVariablePath(component, 'availableHeatTransferFraction'), availableHeatTransferFraction)
    },
  },
  {
    id: 'steam-generator-tube-leak-transfer',
    phase: 'solveThermalTransfer',
    componentKind: 'steamGenerator',
    reads: ['tubeLeakFraction', 'pressureMPa', 'secondaryRadiationMSvPerH', 'primary pressure source', 'reactorCore.powerMw'],
    writes: ['primaryToSecondaryLeakKgPerS', 'secondaryRadiationMSvPerH'],
    update: ({ system, component, context }): void => {
      const leakFraction = clamp(context.readNumber(componentVariablePath(component, 'tubeLeakFraction')), 0, 1)
      const primaryPressure = averageIncomingLinkValue(system, component, 'pressureMPa', context, link => link.service === 'primaryCoolant') ?? 0
      const secondaryPressure = context.readNumber(componentVariablePath(component, 'pressureMPa'))
      const pressureDelta = Math.max(0, primaryPressure - secondaryPressure)
      const leakCoefficient = libraryParameterNumber(component, 'tubeLeakFlowCoefficientKgPerSPerSqrtMPa')
      const leakFlow = leakFraction * leakCoefficient * Math.sqrt(pressureDelta)
      // The steam-line monitor reads N-16, which fast neutrons make from the
      // coolant's oxygen in the core and which decays with a 7 s half-life:
      // the leaking coolant carries it in proportion to fission power, so after
      // a reactor trip the reading falls with it, to background within minutes. The
      // gain is the reading per kg/s of leak at rated power; with no core
      // there are no neutrons and no N-16.
      const core = primarySystemReactorCore(system)
      const powerFraction = core === null ? 0 : clamp(context.readNumber(componentVariablePath(core, 'powerMw')) / parameterNumber(core, 'ratedPowerMw'), 0, 1.2)
      const radiationTarget = 0.02 + leakFlow * libraryParameterNumber(component, 'tubeLeakRadiationGainMSvPerHPerKgS') * powerFraction
      context.write(componentVariablePath(component, 'primaryToSecondaryLeakKgPerS'), leakFlow)
      context.write(
        componentVariablePath(component, 'secondaryRadiationMSvPerH'),
        relaxToward(
          context.readNumber(componentVariablePath(component, 'secondaryRadiationMSvPerH')),
          radiationTarget,
          context.dtSeconds,
          libraryParameterNumber(component, 'tubeLeakRadiationTimeConstantS'),
        ),
      )
    },
  },
  {
    id: 'steam-generator-inventory-pressure-state',
    phase: 'updateComponentState',
    componentKind: 'steamGenerator',
    reads: [
      'pressureMPa',
      'levelPercent',
      'collapsedLevelPercent',
      'voidFraction',
      'swellLevelPercent',
      'steamMassKg',
      'heatTransferMw',
      'secondaryHeatTransferMw',
      'steamFlowKgPerS',
      'boilingRateKgPerS',
      'feedwaterFlowKgPerS',
      'steamOutflowKgPerS',
      'steamQualityFraction',
      'primaryInletTemperatureC',
      'primaryOutletTemperatureC',
      'tubeMetalTemperatureC',
      'secondaryTemperatureC',
      'secondaryInventoryKg',
      'pressureTargetMPa',
      'steamSpaceVolumeM3',
      'secondaryInventoryBalanceResidualKg',
      'steamMassBalanceResidualKg',
      'boilingEnergyResidualMw',
      'metalStoredEnergyRateMw',
      'metalEnergyBalanceResidualMw',
      'incoming:primaryCoolant.temperatureC',
      'incoming:primaryCoolant.flowKgPerS',
    ],
    writes: [
      'pressureMPa',
      'levelPercent',
      'wideRangeLevelPercent',
      'collapsedLevelPercent',
      'voidFraction',
      'swellLevelPercent',
      'steamMassKg',
      'primaryInletTemperatureC',
      'primaryOutletTemperatureC',
      'tubeMetalTemperatureC',
      'secondaryTemperatureC',
      'secondaryInventoryKg',
      'feedwaterFlowKgPerS',
      'steamOutflowKgPerS',
      'steamQualityFraction',
      'pressureTargetMPa',
      'steamSpaceVolumeM3',
      'secondaryInventoryBalanceResidualKg',
      'steamMassBalanceResidualKg',
      'boilingEnergyResidualMw',
      'metalStoredEnergyRateMw',
      'metalEnergyBalanceResidualMw',
      'saturationTemperatureRateCPerS',
    ],
    update: (input): void => {
      const { system, component, context } = input
      const feedwaterFlow = (averageIncomingLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'feedwater') ?? 0)
        + (averageIncomingLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'auxFeedwater') ?? 0)
      const tubeLeakFlow = context.readNumber(componentVariablePath(component, 'primaryToSecondaryLeakKgPerS'))
      context.write(componentVariablePath(component, 'feedwaterFlowKgPerS'), feedwaterFlow)
      // A generator's steam leaves by every main steam line: by its steam outlet to its isolation valve and by its
      // relief outlet to its atmospheric relief valve. Its steam outlet flow is what the outlet's line carries alone.
      const mainSteamOutflow = sumOutgoingComponentLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'mainSteam')
      context.write(componentVariablePath(component, 'steamOutflowKgPerS'), sumOutgoingComponentLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'mainSteam' && String(link.fromPortName) === 'steamOutlet'))
      const pressurePath = componentVariablePath(component, 'pressureMPa')
      const levelPath = componentVariablePath(component, 'levelPercent')
      const heatTransfer = context.readNumber(componentVariablePath(component, 'heatTransferMw'))
      const secondaryHeatTransfer = context.readNumber(componentVariablePath(component, 'secondaryHeatTransferMw'))
      const primaryInletTemperature = enteringPrimaryCoolantTemperatureC(input)
        ?? context.readNumber(componentVariablePath(component, 'primaryInletTemperatureC'))
      const primaryFlow = Math.max(1, averageIncomingLinkValue(system, component, 'flowKgPerS', context, link => link.service === 'primaryCoolant') ?? 1)
      const primaryPressure = primaryCoolantPressureMPa(input)
      const primaryInletEnthalpy = liquidEnthalpyKjPerKg(primaryInletTemperature, primaryPressure)
      // The exchanger's actual transfer already limits cooling to its cold
      // receiver. A hot-operation 180 C floor prevented the modeled primary
      // from ever reaching shutdown-cooling admission.
      const primaryOutletTarget = Math.min(primaryInletTemperature, liquidTemperatureCFromEnthalpy(primaryPressure, primaryInletEnthalpy - heatTransfer * 1_000 / primaryFlow))
      const primaryTimeConstantSeconds = libraryParameterNumber(component, 'primaryThermalTimeConstantS')
      context.write(componentVariablePath(component, 'primaryInletTemperatureC'), relaxToward(context.readNumber(componentVariablePath(component, 'primaryInletTemperatureC')), primaryInletTemperature, context.dtSeconds, primaryTimeConstantSeconds))
      context.write(componentVariablePath(component, 'primaryOutletTemperatureC'), relaxToward(context.readNumber(componentVariablePath(component, 'primaryOutletTemperatureC')), primaryOutletTarget, context.dtSeconds, primaryTimeConstantSeconds))
      const tubeMetalTemperature = context.readNumber(componentVariablePath(component, 'tubeMetalTemperatureC'))
      const metalCapacity = libraryParameterNumber(component, 'tubeMetalThermalCapacityMjPerK')
      const storedEnergyRate = heatTransfer - secondaryHeatTransfer
      const nextMetalTemperature = tubeMetalTemperature + storedEnergyRate * context.dtSeconds / metalCapacity
      context.write(componentVariablePath(component, 'tubeMetalTemperatureC'), nextMetalTemperature)
      context.write(componentVariablePath(component, 'metalStoredEnergyRateMw'), storedEnergyRate)
      context.write(componentVariablePath(component, 'metalEnergyBalanceResidualMw'),
        metalCapacity * (nextMetalTemperature - tubeMetalTemperature) / context.dtSeconds - storedEnergyRate)

      const secondaryTemperatureTarget = saturationTemperatureCFromPressureMPa(context.readNumber(pressurePath))
      context.write(componentVariablePath(component, 'secondaryTemperatureC'), relaxToward(context.readNumber(componentVariablePath(component, 'secondaryTemperatureC')), secondaryTemperatureTarget, context.dtSeconds, libraryParameterNumber(component, 'secondaryThermalTimeConstantS')))
      const currentPressure = context.readNumber(pressurePath)
      const boilingRate = context.readNumber(componentVariablePath(component, 'boilingRateKgPerS'))
      context.write(componentVariablePath(component, 'boilingEnergyResidualMw'), boilingRate * steamGeneratorFeedToSteamEnthalpyMjPerKg(component.parameters as Record<string, unknown>) - secondaryHeatTransfer)
      const secondaryTemperature = context.readNumber(componentVariablePath(component, 'secondaryTemperatureC'))
      const currentSteamMass = context.readNumber(componentVariablePath(component, 'steamMassKg'))
      const steamMassTarget = inventoryBalanceStep({
        currentInventory: currentSteamMass,
        inflowKgPerS: boilingRate,
        outflowKgPerS: mainSteamOutflow,
        dtSeconds: context.dtSeconds,
        minInventory: 0,
        maxInventory: Number.POSITIVE_INFINITY,
      })
      const nextSteamMass = steamMassTarget
      context.write(componentVariablePath(component, 'steamMassKg'), nextSteamMass)
      context.write(
        componentVariablePath(component, 'steamMassBalanceResidualKg'),
        nextSteamMass - currentSteamMass - (boilingRate - mainSteamOutflow) * context.dtSeconds,
      )
      const steamQualityTarget = mainSteamOutflow <= 0
        ? 1
        : clamp(boilingRate / Math.max(1, mainSteamOutflow), 0.78, 1)
      context.write(
        componentVariablePath(component, 'steamQualityFraction'),
        relaxToward(
          context.readNumber(componentVariablePath(component, 'steamQualityFraction')),
          steamQualityTarget,
          context.dtSeconds,
          libraryParameterNumber(component, 'steamQualityTimeConstantS'),
        ),
      )
      const nominalInventory = libraryParameterNumber(component, 'nominalSecondaryInventoryKg')
      const currentInventory = context.readNumber(componentVariablePath(component, 'secondaryInventoryKg'))
      const nextInventory = inventoryBalanceStep({
        currentInventory,
        inflowKgPerS: feedwaterFlow + tubeLeakFlow,
        outflowKgPerS: boilingRate,
        dtSeconds: context.dtSeconds,
        minInventory: 0,
        maxInventory: nominalInventory,
      })
      context.write(componentVariablePath(component, 'secondaryInventoryKg'), nextInventory)
      context.write(
        componentVariablePath(component, 'secondaryInventoryBalanceResidualKg'),
        nextInventory - currentInventory - (feedwaterFlow + tubeLeakFlow - boilingRate) * context.dtSeconds,
      )
      const collapsedLevel = clamp((nextInventory / nominalInventory) * 100, 0, 100)
      context.write(componentVariablePath(component, 'collapsedLevelPercent'), collapsedLevel)
      const recirculationRatio = optionalParameterNumber(component, 'recirculationRatio', 1)
      const nominalSteamFlow = libraryParameterNumber(component, 'nominalSteamFlowKgPerS')
      const recirculationMultiplier = clamp(1 + (recirculationRatio - 1) * 0.06, 1, 1.35)
      const voidTarget = clamp(
        libraryParameterNumber(component, 'voidFractionAtNominalBoiling')
        * recirculationMultiplier
        * boilingRate / Math.max(1, nominalSteamFlow),
        0,
        0.45,
      )
      const voidFraction = relaxToward(
        context.readNumber(componentVariablePath(component, 'voidFraction')),
        voidTarget,
        context.dtSeconds,
        libraryParameterNumber(component, 'voidFractionTimeConstantS'),
      )
      context.write(componentVariablePath(component, 'voidFraction'), voidFraction)
      const swellLevel = clamp(voidFraction * libraryParameterNumber(component, 'swellLevelGainPercent'), 0, 35)
      context.write(componentVariablePath(component, 'swellLevelPercent'), swellLevel)
      // The indicated narrow-range level reads the mixture over its span: a
      // sudden fall in steaming collapses the voids and the level shrinks.
      // Below its span it reads 0 %; the wide range, from about the tube sheet,
      // reads the same mixture on.
      context.write(levelPath, steamGeneratorLevelOnSpanPercent(steamGeneratorNarrowRange(component.parameters as Record<string, unknown>), collapsedLevel + swellLevel))
      context.write(componentVariablePath(component, 'wideRangeLevelPercent'), steamGeneratorLevelOnSpanPercent(steamGeneratorWideRange(component.parameters as Record<string, unknown>), collapsedLevel + swellLevel))
      const dome = steamGeneratorDomeState(component, { liquidInventoryKg: nextInventory, liquidTemperatureC: secondaryTemperature,
        steamMassKg: nextSteamMass, pressureMPa: currentPressure })
      context.write(componentVariablePath(component, 'steamSpaceVolumeM3'), dome.steamSpaceVolumeM3)
      context.write(componentVariablePath(component, 'pressureTargetMPa'), dome.pressureMPa)
      const nextPressure = dome.pressureMPa
      context.write(pressurePath, nextPressure)
      // The pressure's trend, as the saturation temperature it sets moves over the step.
      context.write(componentVariablePath(component, 'saturationTemperatureRateCPerS'), (saturationTemperatureCFromPressureMPa(nextPressure) - saturationTemperatureCFromPressureMPa(currentPressure)) / context.dtSeconds)
    },
  },
]
