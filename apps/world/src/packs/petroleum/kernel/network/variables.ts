// The read port's variable ids as a crossing names them (HF-14): the quantity and SI unit of a truth variable, and its
// volume. This is the only place a unit is derived from a variable; alarms, loops, platform-state and observation read it.
import type { VariableId } from '../measurement/measurement.ts'
import type { VariableValue } from './subsystem.ts'

/** The quantity and SI unit of a truth variable. */
export interface VariableQuantity { readonly quantity: 'pressure' | 'level' | 'travel' | 'status' | 'mass' | 'temperature' | 'speed' | 'flow' | 'volume-flow'; readonly unit: 'Pa' | 'm' | '1' | 'kg' | 'K' | 'rad/s' | 'kg/s' | 'm3/s' }
const quantities: Readonly<Record<string, VariableQuantity>> = {
  pressure: { quantity: 'pressure', unit: 'Pa' }, level: { quantity: 'level', unit: 'm' }, interfaceLevel: { quantity: 'level', unit: 'm' }, oilBayLevel: { quantity: 'level', unit: 'm' },
  // A Silvia part's (silvia/part.ts): the mass of each phase in a volume, what it holds in heat, a pump's speed, a flow.
  gasMass: { quantity: 'mass', unit: 'kg' }, oilMass: { quantity: 'mass', unit: 'kg' }, waterMass: { quantity: 'mass', unit: 'kg' }, oilBayMass: { quantity: 'mass', unit: 'kg' },
  temperature: { quantity: 'temperature', unit: 'K' }, wallTemperature: { quantity: 'temperature', unit: 'K' }, speed: { quantity: 'speed', unit: 'rad/s' }, flow: { quantity: 'flow', unit: 'kg/s' }, volumeFlow: { quantity: 'volume-flow', unit: 'm3/s' },
  travel: { quantity: 'travel', unit: '1' }, // a valve's, fraction of full travel
  status: { quantity: 'status', unit: '1' }, // a template's status, 0 or 1 (a latched shutdown level)
}

/** `pressure.` → pressure in Pa; `level.`, `interfaceLevel.`, `oilBayLevel.` → level in m; `travel.` → fraction; `status.` → 0 or 1;
 * a Silvia part's masses → kg, temperatures → K, speed → rad/s, flows → kg/s or m3/s; any other id raises. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const quantityOf = (variableId: string): VariableQuantity => {
  const kind = variableId.slice(0, Math.max(variableId.indexOf('.'), 0))
  const found = Object.hasOwn(quantities, kind) ? quantities[kind] : undefined
  if (found === undefined) throw new Error(`unsupported: no quantity for the variable ${variableId}`)
  return found
}

/** The kernel volume a variable id names (`pressure.20VA001` → `20VA001`). */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const volumeOf = (variableId: VariableId): string => variableId.slice(variableId.indexOf('.') + 1)

/** A read-port variable with its unit. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const variableValue = (variableId: VariableId, value: number): VariableValue => ({ variableId, unit: quantityOf(variableId).unit, value })
