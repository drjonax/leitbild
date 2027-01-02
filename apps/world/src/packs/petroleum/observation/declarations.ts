// Petroleum observation declarations: every platform declares the values its kernel holds (pressures; at F1 also the
// entry vessel's levels), its loop set points and its alarms, all from the kernel's state, each in its own quantity and
// unit (HF-14). An alarm's limit is a threshold on the value whose variable it watches.
import { createHash } from 'node:crypto'
import type { Priority } from '../../../core/model/index.ts'
import { defineObservationCapability, observationShapes, type ObservationDeclaration } from '../../../core/observation/capabilities.ts'
import type { Observable, Quantity } from '../../../core/observation/model.ts'
import { rejectCapabilityTarget } from '../../../simulation/capability-rejection.ts'
import { quantityOf } from '../kernel/network/variables.ts'
import { petroleumObservationIds } from '../runtime/ids.ts'
import type { PlatformState } from '../runtime/queries.ts'

/** A platform's state by object id, or undefined where the Run holds no such platform. */
export type PlatformStates = (objectId: string) => PlatformState | undefined

// Observable refs name their items by the owning blocks' ids (variable id, loopTag, alarmId), keyed by platform.
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const valueRef = (objectId: string, variableId: string): string => `${objectId}#value.${variableId}`
/** The skeleton's ref of a held pressure, kept as an alias of `valueRef(objectId, 'pressure.<volumeId>')` on read. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const pressureRef = (objectId: string, volumeId: string): string => `${objectId}#pressure.${volumeId}`
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const setPointRef = (objectId: string, loopTag: string): string => `${objectId}#set-point.${loopTag}`
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const alarmRef = (objectId: string, alarmId: string): string => `${objectId}#alarm.${alarmId}`

/** A kernel quantity in World's observation vocabulary: World's `level` is a fraction (% or 1), so a level in metres is a
 * `length`. The unit is the kernel's (`quantityOf`), unchanged; World has none for K, rad/s and m3/s, so those are refused. */
const worldQuantities: Readonly<Partial<Record<ReturnType<typeof quantityOf>['quantity'], Quantity>>> = { pressure: 'pressure', level: 'length', travel: 'fraction', status: 'state', mass: 'mass', flow: 'flow' }
const observedQuantity = (quantity: ReturnType<typeof quantityOf>['quantity']): Quantity => {
  const found = worldQuantities[quantity]
  if (found === undefined) throw new Error(`unsupported: World's observations have no unit for the kernel's ${quantity}`)
  return found
}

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

/** The alarms watching `variableId` as its thresholds, nearest the normal band first; an alarm whose unit is not the
 * value's is refused. */
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const valueThresholds = (state: PlatformState, variableId: string, unit: string): Observable['thresholds'] =>
  state.alarms
    .filter(alarm => alarm.variableId === variableId)
    .map(alarm => (alarm.unit === unit ? alarm : rejectCapabilityTarget(`alarm ${alarm.alarmId} on ${variableId} is in ${alarm.unit}, the value in ${unit}`)))
    .sort((left, right) => left.direction === 'high' ? left.limit - right.limit : right.limit - left.limit)
    .map((alarm, index) => ({
      id: alarm.alarmId, direction: alarm.direction, value: alarm.limit, order: index + 1, effect: 'alarm', priority: alarmDisplayPriority(alarm.priority),
    }))

/** A platform's observables: held values and alarm states as model truth, set points as commands; the revision
 * changes exactly when the declared observables do. */
// spec: interfaces/io-pack-contract.md#conventions-of-every-crossing
export const declarePlatform = (state: PlatformState): ObservationDeclaration => {
  const { objectId } = state
  const observables: Observable[] = [
    ...state.values.map((entry): Observable => ({
      ref: valueRef(objectId, entry.variableId), label: `${entry.volumeId} ${entry.variableId.slice(0, entry.variableId.indexOf('.'))}`, quantity: observedQuantity(entry.quantity), unit: entry.unit, valueType: 'number', basis: 'model',
      thresholds: valueThresholds(state, entry.variableId, entry.unit), series: null, element: entry.volumeId,
    })),
    ...state.loops.map((loop): Observable => ({
      ref: setPointRef(objectId, loop.loopTag), label: `${loop.loopTag} set point`, quantity: observedQuantity(quantityOf(loop.variableId).quantity), unit: loop.unit, valueType: 'number', basis: 'command',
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
    id: petroleumObservationIds.declarations, title: 'Declare petroleum observations', description: 'World-internal: the held values (pressures, F1 levels), loop set points and alarms a platform declares.',
  }),
  answer: (rawInput: unknown, states: PlatformStates) => {
    const input = observationShapes.declarations.input.parse(rawInput)
    return { declarations: input.objectIds.map(objectId => {
      const declaration = declarePlatform(platformStateOf(states, objectId))
      return input.known?.[objectId] === declaration.revision ? { objectId, revision: declaration.revision, unchanged: true as const } : declaration
    }) }
  },
}
