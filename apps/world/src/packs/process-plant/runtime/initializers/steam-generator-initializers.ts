import { optionalParameterNumber, parameterNumber, libraryParameterNumber } from '../component-helpers.ts'
import type { ComponentInitialValueDefinition } from './model.ts'
import { steamGeneratorFeedToSteamEnthalpyMjPerKg, steamGeneratorLevelOnSpanPercent, steamGeneratorOperatingLevel, steamGeneratorWideRange } from '../../steam-generator-operating-level.ts'
import { steamGeneratorDomeState } from '../steam-generator-dome.ts'

export const steamGeneratorInitialValueDefinitions: ReadonlyArray<ComponentInitialValueDefinition> = [
  {
    componentKind: 'steamGenerator',
    initialValueFor: (component, localPath) => {
      const level = steamGeneratorOperatingLevel(component.parameters as Record<string, unknown>)
      const initialSteamFlow = libraryParameterNumber(component, 'nominalSteamFlowKgPerS')
        * libraryParameterNumber(component, 'initialSteamFlowFraction')
      if (localPath === 'levelPercent') return parameterNumber(component, 'nominalLevelPercent') * 100
      if (localPath === 'wideRangeLevelPercent') return steamGeneratorLevelOnSpanPercent(steamGeneratorWideRange(component.parameters as Record<string, unknown>), level.collapsed + level.swell)
      if (localPath === 'pressureMPa') return parameterNumber(component, 'nominalPressureMPa')
      if (localPath === 'heatTransferMw' || localPath === 'secondaryHeatTransferMw') return initialSteamFlow * steamGeneratorFeedToSteamEnthalpyMjPerKg(component.parameters as Record<string, unknown>)
      if (localPath === 'metalStoredEnergyRateMw' || localPath === 'metalEnergyBalanceResidualMw') return 0
      if (localPath === 'primaryInletTemperatureC') return libraryParameterNumber(component, 'initialPrimaryInletTemperatureC')
      if (localPath === 'primaryOutletTemperatureC') return libraryParameterNumber(component, 'initialPrimaryOutletTemperatureC')
      if (localPath === 'tubeMetalTemperatureC') {
        const primary = libraryParameterNumber(component, 'initialPrimaryInletTemperatureC')
        const secondary = optionalParameterNumber(component, 'initialSecondaryTemperatureC', 285)
        return optionalParameterNumber(component, 'tubeMetalInitialTemperatureC', (primary + secondary) / 2)
      }
      if (localPath === 'secondaryTemperatureC') return optionalParameterNumber(component, 'initialSecondaryTemperatureC', 285)
      if (localPath === 'steamFlowKgPerS') return initialSteamFlow
      if (localPath === 'boilingRateKgPerS') return initialSteamFlow
      if (localPath === 'feedwaterFlowKgPerS') return initialSteamFlow
      if (localPath === 'steamOutflowKgPerS') return initialSteamFlow
      if (localPath === 'steamQualityFraction') return 1
      if (localPath === 'secondaryInventoryKg') return libraryParameterNumber(component, 'nominalSecondaryInventoryKg') * level.collapsed / 100
      if (localPath === 'collapsedLevelPercent') return level.collapsed
      if (localPath === 'voidFraction') return level.voidFraction
      if (localPath === 'swellLevelPercent') return level.swell
      if (localPath === 'tubeCoverageFraction') return 1
      if (localPath === 'tubeUncoveredFraction') return 0
      if (localPath === 'availableHeatTransferFraction') return 1
      if (localPath === 'steamMassKg') return libraryParameterNumber(component, 'nominalSteamMassKg')
      if (localPath === 'pressureTargetMPa') return parameterNumber(component, 'nominalPressureMPa')
      if (localPath === 'steamSpaceVolumeM3') {
        const dome = steamGeneratorDomeState(component, {
          liquidInventoryKg: libraryParameterNumber(component, 'nominalSecondaryInventoryKg') * level.collapsed / 100,
          liquidTemperatureC: optionalParameterNumber(component, 'initialSecondaryTemperatureC', 285),
          steamMassKg: libraryParameterNumber(component, 'nominalSteamMassKg'), pressureMPa: parameterNumber(component, 'nominalPressureMPa'),
        })
        return dome[localPath]
      }
      if (localPath === 'secondaryInventoryBalanceResidualKg') return 0
      if (localPath === 'steamMassBalanceResidualKg') return 0
      if (localPath === 'boilingEnergyResidualMw') return 0
      if (localPath === 'tubeLeakFraction') return 0
      if (localPath === 'primaryToSecondaryLeakKgPerS') return 0
      if (localPath === 'secondaryRadiationMSvPerH') return 0.02
      if (localPath === 'saturationTemperatureRateCPerS') return 0
      return undefined
    },
  },
]
