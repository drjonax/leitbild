import type { CompiledComponent, VariablePath } from '../graph/index.ts'
import type { CompiledProcessPlant } from '../plant-compiler.ts'
import { componentVariablePath } from './behavior-contract.ts'
import { boundedApproach, firstOrderLag } from './physics.ts'
import { kindDefault } from './kind-defaults.ts'

/** What the parameter helpers read: a component's id, kind and parameters; a compiled component, or one as authored,
 *  before compilation (the operating point sizes authored components). */
export type ParameterHolder = Pick<CompiledComponent, 'id' | 'kind' | 'parameters'>

export type ComponentNumericReadContext = {
  readonly has: (path: VariablePath) => boolean
  readonly readNumber: (path: VariablePath) => number
}

export const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

export const approach = (current: number, target: number, maxDelta: number): number =>
  boundedApproach({ current, target, maxDelta })

export const relaxToward = (current: number, target: number, dtSeconds: number, timeConstantSeconds: number): number =>
  firstOrderLag({ current, target, dtSeconds, timeConstantSeconds })

/**
 * The read record's instrument (process-plant/read-record.ts): told of every code default the helpers below
 * return, with the component and the key. It is set only by a dry run that describes a Plant, never in a Run; with it
 * unset the helpers do exactly what they did before.
 */
let codeDefaultObserver: ((component: ParameterHolder, key: string, value: unknown) => void) | null = null
export const observeCodeDefaults = (observer: typeof codeDefaultObserver): void => { codeDefaultObserver = observer }

export const parameterNumber = (component: ParameterHolder, key: string): number => {
  const parameters = component.parameters
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`component ${component.id} parameters are not an object`)
  const value = (parameters as Record<string, unknown>)[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`component ${component.id} missing numeric parameter ${key}`)
  return value
}

export const optionalParameterNumber = (component: ParameterHolder, key: string, defaultValue: number): number => {
  const parameters = component.parameters
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`component ${component.id} parameters are not an object`)
  const value = (parameters as Record<string, unknown>)[key]
  if (value === undefined) { codeDefaultObserver?.(component, key, defaultValue); return defaultValue }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`component ${component.id} parameter ${key} must be numeric`)
  return value
}

/**
 * A numeric parameter whose default is its kind's library default (component library programme, step 8): where the
 * component does not state the key, the value stated for its kind in library/<kind>/defaults.toml, with its class and
 * evidence there. No default is written in solver code; a kind the library gives no default for the key is refused.
 */
export const libraryParameterNumber = (component: ParameterHolder, key: string): number => {
  const parameters = component.parameters
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`component ${component.id} parameters are not an object`)
  const value = (parameters as Record<string, unknown>)[key]
  if (value === undefined) { const fallback = kindDefault(String(component.kind), key).value; codeDefaultObserver?.(component, key, fallback); return fallback }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`component ${component.id} parameter ${key} must be numeric`)
  return value
}

export const optionalParameterBoolean = (component: ParameterHolder, key: string, defaultValue: boolean): boolean => {
  const parameters = component.parameters
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`component ${component.id} parameters are not an object`)
  const value = (parameters as Record<string, unknown>)[key]
  if (value === undefined) { codeDefaultObserver?.(component, key, defaultValue); return defaultValue }
  if (typeof value !== 'boolean') throw new Error(`component ${component.id} parameter ${key} must be boolean`)
  return value
}

export const optionalParameterString = <T extends string>(component: ParameterHolder, key: string, defaultValue: T, allowedValues: ReadonlySet<T>): T => {
  const parameters = component.parameters
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw new Error(`component ${component.id} parameters are not an object`)
  const value = (parameters as Record<string, unknown>)[key]
  if (value === undefined) { codeDefaultObserver?.(component, key, defaultValue); return defaultValue }
  if (typeof value !== 'string' || !allowedValues.has(value as T)) throw new Error(`component ${component.id} parameter ${key} must be one of ${Array.from(allowedValues).join(', ')}`)
  return value as T
}

export const hasComponentVariable = (component: CompiledComponent, localPath: string): boolean =>
  component.variables.some(variable => variable.path === componentVariablePath(component, localPath))

export const averageFor = (
  components: ReadonlyArray<CompiledComponent>,
  valueFor: (component: CompiledComponent) => number | null,
): number | null => {
  let total = 0
  let count = 0
  for (const component of components) {
    const value = valueFor(component)
    if (value === null) continue
    total += value
    count += 1
  }
  return count === 0 ? null : total / count
}

export const sumComponentValueByKind = (
  system: CompiledProcessPlant,
  kind: string,
  localPath: string,
  context: ComponentNumericReadContext,
): number => {
  let total = 0
  for (const component of system.graph.components) {
    if (String(component.kind) !== kind) continue
    const path = componentVariablePath(component, localPath)
    if (!context.has(path)) continue
    total += context.readNumber(path)
  }
  return total
}
