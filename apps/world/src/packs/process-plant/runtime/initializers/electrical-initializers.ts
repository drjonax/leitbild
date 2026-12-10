import type { ComponentInitialValueDefinition } from './model.ts'
import { optionalParameterBoolean, parameterNumber, libraryParameterNumber } from '../component-helpers.ts'

export const electricalInitialValueDefinitions: ReadonlyArray<ComponentInitialValueDefinition> = [
  {
    componentKind: 'electricalGridSource',
    initialValueFor: (component, localPath) => {
      const available = optionalParameterBoolean(component, 'initialAvailable', true)
      const voltageFraction = libraryParameterNumber(component, 'initialVoltageFraction')
      if (localPath === 'available') return available
      if (localPath === 'frequencyHz') return libraryParameterNumber(component, 'initialFrequencyHz')
      if (localPath === 'energized') return available
      if (localPath === 'availablePowerMw') return available ? parameterNumber(component, 'nominalPowerMw') : 0
      // The boundary's voltage, whether or not the source is available; the Plant's side has it only while it is.
      if (localPath === 'voltageFraction') return voltageFraction
      if (localPath === 'supplyVoltageFraction') return available ? voltageFraction : 0
      return undefined
    },
  },
  {
    componentKind: 'electricalBus',
    initialValueFor: (component, localPath) => {
      if (localPath === 'energized') return optionalParameterBoolean(component, 'initialEnergized', false)
      if (localPath === 'availablePowerMw') return optionalParameterBoolean(component, 'initialEnergized', false) ? parameterNumber(component, 'nominalPowerMw') : 0
      if (localPath === 'voltageFraction') return optionalParameterBoolean(component, 'initialEnergized', false) ? 1 : 0
      if (localPath === 'voltageKv') return optionalParameterBoolean(component, 'initialEnergized', false) ? parameterNumber(component, 'nominalVoltageKv') : 0
      if (localPath === 'servedLoadMw') return 0
      if (localPath === 'marginMw') return optionalParameterBoolean(component, 'initialEnergized', false) ? parameterNumber(component, 'nominalPowerMw') : 0
      if (localPath === 'degraded') return false
      return undefined
    },
  },
  {
    componentKind: 'electricalBreaker',
    initialValueFor: (component, localPath) => {
      if (localPath === 'closed') return optionalParameterBoolean(component, 'initialClosed', true)
      if (localPath === 'tripped') return optionalParameterBoolean(component, 'initialTripped', false)
      if (localPath === 'closedState') return optionalParameterBoolean(component, 'initialClosed', true) && !optionalParameterBoolean(component, 'initialTripped', false)
      if (localPath === 'energized') return false
      if (localPath === 'availablePowerMw') return 0
      if (localPath === 'voltageFraction') return 0
      return undefined
    },
  },
  {
    componentKind: 'electricalTransformer',
    initialValueFor: (component, localPath) => {
      if (localPath === 'energized') return false
      if (localPath === 'availablePowerMw') return 0
      if (localPath === 'voltageFraction') return 0
      if (localPath === 'loadMw') return 0
      return undefined
    },
  },
  {
    componentKind: 'dieselGenerator',
    initialValueFor: (component, localPath) => {
      const running = optionalParameterBoolean(component, 'initialRunning', false)
      if (localPath === 'startCommand') return running
      if (localPath === 'available') return optionalParameterBoolean(component, 'initialAvailable', true)
      if (localPath === 'running') return running
      if (localPath === 'startElapsedS') return running ? libraryParameterNumber(component, 'startDelayS') : 0
      if (localPath === 'energized') return running
      if (localPath === 'availablePowerMw') return running ? parameterNumber(component, 'nominalPowerMw') : 0
      if (localPath === 'voltageFraction') return running ? 1 : 0
      if (localPath === 'terminalVoltageKv') return running ? parameterNumber(component, 'nominalVoltageKv') : 0
      if (localPath === 'frequencyHz') return running ? parameterNumber(component, 'nominalFrequencyHz') : 0
      if (localPath === 'outputKw') return 0
      if (localPath === 'frequencyDeviationPercent') return 0
      if (localPath === 'voltageDeviationPercent') return 0
      return undefined
    },
  },
  {
    // A sequencer starts idle on a bus not lost.
    componentKind: 'loadSequencer',
    initialValueFor: (_component, localPath) => {
      if (localPath === 'step') return 0
      if (localPath === 'armed') return false
      if (localPath === 'elapsedS') return 0
      return undefined
    },
  },
  {
    componentKind: 'battery',
    initialValueFor: (component, localPath) => {
      const charge = libraryParameterNumber(component, 'initialStateOfChargeFraction')
      if (localPath === 'stateOfChargeFraction') return charge
      if (localPath === 'batteryConnected' || localPath === 'batteryConnectionClosed') return true
      if (localPath === 'chargerEnabled') return (component.parameters as Record<string, unknown>).charger !== undefined
      if (localPath === 'storedEnergyMj') return charge * parameterNumber(component, 'nominalPowerMw') * parameterNumber(component, 'dischargeTimeS')
      if (localPath === 'chargerAvailable') return false
      if (['chargerInputMw', 'chargerOutputMw', 'chargePowerMw', 'dischargePowerMw', 'conversionLossMw', 'loadDemandMw', 'unservedLoadMw'].includes(localPath)) return 0
      if (localPath === 'energized') return charge > 0
      if (localPath === 'availablePowerMw') return charge > 0 ? parameterNumber(component, 'nominalPowerMw') : 0
      if (localPath === 'voltageFraction') return charge > 0 ? 1 : 0
      if (localPath === 'voltageVdc') return charge > 0 ? libraryParameterNumber(component, 'nominalVoltageVdc') : 0
      return undefined
    },
  },
  {
    componentKind: 'inverter',
    initialValueFor: (_component, localPath) => {
      if (localPath === 'energized') return false
      if (localPath === 'availablePowerMw') return 0
      if (localPath === 'voltageFraction') return 0
      return undefined
    },
  },
  {
    componentKind: 'electricalLoad',
    initialValueFor: (component, localPath) => {
      if (localPath === 'connected') return optionalParameterBoolean(component, 'initialConnected', true)
      if (localPath === 'demandMw') return optionalParameterBoolean(component, 'initialConnected', true) ? parameterNumber(component, 'nominalLoadMw') : 0
      if (localPath === 'servedMw') return 0
      if (localPath === 'servedFraction') return 0
      if (localPath === 'energized') return false
      return undefined
    },
  },
]
