// Petroleum observation declarations: every platform declares the pressures its kernel holds, its pressure-loop set
// points and its alarms, all from the kernel's state. An alarm's limit is the threshold on the pressure it watches.
import { createHash } from 'node:crypto'
import type { Priority } from '../../../core/model/index.ts'
import { defineObservationCapability, observationShapes, type ObservationDeclaration } from '../../../core/observation/capabilities.ts'
import type { Observable } from '../../../core/observation/model.ts'
import { rejectCapabilityTarget } from '../../../simulation/capability-rejection.ts'
import { petroleumObservationIds } from '../runtime/ids.ts'
import type { PlatformState } from '../runtime/queries.ts'

/** A platform's state by object id, or undefined where the Run holds no such platform. */
export type PlatformStates = (objectId: string) => PlatformState | undefined

// Observable refs name their items by the owning blocks' ids (volumeId, loopTag, alarmId), keyed by platform.
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const pressureRef = (objectId: string, volumeId: string): string => `${objectId}#pressure.${volumeId}`
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const setPointRef = (objectId: string, loopTag: string): string => `${objectId}#set-point.${loopTag}`
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const alarmRef = (objectId: string, alarmId: string): string => `${objectId}#alarm.${alarmId}`

/** OP-01's four priorities in process-plant's vocabulary (alarm philosophy, Priority), most urgent first, on World's
 * display ladder in the same order. The wiki states no mapping to World's levels; this one keeps the order. */
const displayPriority: Readonly<Record<string, Exclude<Priority, 'none'>>> = { urgent: 'alarm', high: 'warning', medium: 'caution', low: 'notice' }

/** The display priority an active alarm colours its values with; a priority outside the four is refused. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const alarmDisplayPriority = (priority: string): Exclude<Priority, 'none'> => {
  const mapped = displayPriority[priority]
  if (mapped === undefined) throw new Error(`unsupported: alarm priority ${priority} is not one of ${Object.keys(displayPriority).join(', ')}`)
  return mapped
}

/** The state of a platform by its plantId; a platform the Run lacks is refused as an unknown target. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const platformStateOf = (states: PlatformStates, objectId: string): PlatformState =>
  states(objectId) ?? rejectCapabilityTarget(`No platform ${objectId}; platform ids are this Run's objects of the petroleum category.`)

/** The alarms on a volume's pressure as its thresholds, nearest the normal band first. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const pressureThresholds = (state: PlatformState, volumeId: string): Observable['thresholds'] =>
  state.alarms
    .filter(alarm => alarm.volumeId === volumeId)
    .sort((left, right) => left.direction === 'high' ? left.limit_Pa - right.limit_Pa : right.limit_Pa - left.limit_Pa)
    .map((alarm, index) => ({
      id: alarm.alarmId, direction: alarm.direction, value: alarm.limit_Pa, order: index + 1, effect: 'alarm', priority: alarmDisplayPriority(alarm.priority),
    }))

/** A platform's observables: held pressures and alarm states as model truth, set points as commands; the revision
 * changes exactly when the declared observables do. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const declarePlatform = (state: PlatformState): ObservationDeclaration => {
  const { objectId } = state
  const observables: Observable[] = [
    ...Object.keys(state.pressures_Pa).map((volumeId): Observable => ({
      ref: pressureRef(objectId, volumeId), label: `${volumeId} pressure`, quantity: 'pressure', unit: 'Pa', valueType: 'number', basis: 'model',
      thresholds: pressureThresholds(state, volumeId), series: null, element: volumeId,
    })),
    ...state.loops.map((loop): Observable => ({
      ref: setPointRef(objectId, loop.loopTag), label: `${loop.loopTag} set point`, quantity: 'pressure', unit: loop.unit, valueType: 'number', basis: 'command',
      thresholds: [], series: null, tag: loop.loopTag, element: loop.volumeId,
    })),
    ...state.alarms.map((alarm): Observable => ({
      ref: alarmRef(objectId, alarm.alarmId), label: alarm.alarmId, quantity: 'state', unit: '', valueType: 'boolean', basis: 'model',
      thresholds: [], series: null, tag: alarm.tag, element: alarm.volumeId,
    })),
  ]
  return {
    objectId: objectId as ObservationDeclaration['objectId'],
    revision: createHash('sha256').update(JSON.stringify(observables)).digest('hex').slice(0, 32), // xbuild:literal revision id length: 128 bits of the sha-256, plumbing
    observables,
    elements: [],
  }
}

export const petroleumObservationDeclarations = {
  capability: defineObservationCapability('declarations', {
    id: petroleumObservationIds.declarations, title: 'Declare petroleum observations', description: 'World-internal: the held pressures, loop set points and alarms a platform declares.',
  }),
  answer: (rawInput: unknown, states: PlatformStates) => {
    const input = observationShapes.declarations.input.parse(rawInput)
    return { declarations: input.objectIds.map(objectId => {
      const declaration = declarePlatform(platformStateOf(states, objectId))
      return input.known?.[objectId] === declaration.revision ? { objectId, revision: declaration.revision, unchanged: true as const } : declaration
    }) }
  },
}
