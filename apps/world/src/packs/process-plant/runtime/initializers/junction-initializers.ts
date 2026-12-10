import { optionalParameterNumber, libraryParameterNumber } from '../component-helpers.ts'
import type { ComponentInitialValueDefinition } from './model.ts'
import { valvePositionController } from '../../graph/valve-controller.ts'

export const junctionInitialValueDefinitions: ReadonlyArray<ComponentInitialValueDefinition> = [
  {
    componentKind: 'processHeader',
    initialValueFor: (component, localPath) => headerInitialValueFor(component, localPath),
  },
  {
    componentKind: 'steamHeader',
    initialValueFor: (component, localPath) => headerInitialValueFor(component, localPath),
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
) => {
  if (localPath === 'inventoryKg') {
    const density = libraryParameterNumber(component, 'nominalDensityKgPerM3')
    return libraryParameterNumber(component, 'headerVolumeM3') * density
  }
  if (localPath === 'inletFlowKgPerS') return 0
  if (localPath === 'outletFlowKgPerS') return 0
  if (localPath === 'flowBalanceResidualKgPerS') return 0
  if (localPath === 'mixedTemperatureC') return libraryParameterNumber(component, 'initialTemperatureC')
  if (localPath === 'mixedPressureMPa') return libraryParameterNumber(component, 'initialPressureMPa')
  if (localPath === 'pressureNodeMPa') return libraryParameterNumber(component, 'initialPressureMPa')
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
