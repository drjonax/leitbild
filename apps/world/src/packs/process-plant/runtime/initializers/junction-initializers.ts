import { optionalParameterNumber, libraryParameterNumber } from '../component-helpers.ts'
import type { ComponentInitialValueDefinition } from './model.ts'
import { valvePositionController } from '../../graph/valve-controller.ts'

export const junctionInitialValueDefinitions: ReadonlyArray<ComponentInitialValueDefinition> = [
  {
    componentKind: 'processHeader',
    initialValueFor: (component, localPath) => headerInitialValueFor(component, localPath, false),
  },
  {
    componentKind: 'steamHeader',
    initialValueFor: (component, localPath) => headerInitialValueFor(component, localPath, true),
  },
  {
    componentKind: 'processValve',
    initialValueFor: (component, localPath) => valveInitialValueFor(component, localPath),
  },
  {
    componentKind: 'steamValve',
    initialValueFor: (component, localPath) => valveInitialValueFor(component, localPath),
  },
]

const headerInitialValueFor = (
  component: Parameters<ComponentInitialValueDefinition['initialValueFor']>[0],
  localPath: string,
  steam: boolean,
) => {
  if (localPath === 'inventoryKg') {
    const density = optionalParameterNumber(component, 'nominalDensityKgPerM3', steam ? 35 : 950)
    return libraryParameterNumber(component, 'headerVolumeM3') * density
  }
  if (localPath === 'inletFlowKgPerS') return 0
  if (localPath === 'outletFlowKgPerS') return 0
  if (localPath === 'flowBalanceResidualKgPerS') return 0
  if (localPath === 'mixedTemperatureC') return optionalParameterNumber(component, 'initialTemperatureC', steam ? 285 : 220)
  if (localPath === 'mixedPressureMPa') return optionalParameterNumber(component, 'initialPressureMPa', steam ? 6.9 : 1)
  if (localPath === 'pressureNodeMPa') return optionalParameterNumber(component, 'initialPressureMPa', steam ? 6.9 : 1)
  if (localPath === 'unmetDemandKgPerS') return 0
  return undefined
}

const valveInitialValueFor = (
  component: Parameters<ComponentInitialValueDefinition['initialValueFor']>[0],
  localPath: string,
) => {
  const controller = valvePositionController(component)
  if (localPath === 'controllerAutomatic' && controller?.operator) return controller.operator.initialAutomatic
  if (localPath === 'controllerSetpoint' && controller?.operator) return controller.setpoint
  const initialPosition = libraryParameterNumber(component, 'initialPositionFraction')
  const failedPosition = optionalParameterNumber(component, 'failPositionFraction', initialPosition)
  if (localPath === 'positionFraction') return initialPosition
  if (localPath === 'motorPowerAvailable') return true
  if (localPath === 'positionFailureActive') return false
  if (localPath === 'isolationSignal') return false
  if (localPath === 'failedPositionFraction') return failedPosition
  if (localPath === 'demandPositionFraction') return initialPosition
  if (localPath === 'effectivePositionFraction') return initialPosition
  if (localPath === 'availablePressureDropMPa') return 0
  if (localPath === 'capacityLimitedFlowKgPerS') return 0
  if (localPath === 'reverseFlowKgPerS') return 0
  if (localPath === 'leakageFlowKgPerS') return 0
  if (localPath === 'autoOpenActive') return false
  if (localPath === 'inletFlowKgPerS') return 0
  if (localPath === 'outletFlowKgPerS') return 0
  if (localPath === 'flowBalanceResidualKgPerS') return 0
  return undefined
}
