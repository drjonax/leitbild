import { processPlantPwrReferenceModelRef } from './plant-definitions.ts'
import type { PlantGraphSpec } from './graph/index.ts'
import type { ProcessPlantProtectionConfig } from './runtime/ic/control-protection-model.ts'
import { referenceSetpoints, statedIdMatches, type StatedAddress, type StatedValue, type StatedValues } from './specs/reference-setpoints.ts'

/**
 * Stated values (component library programme, step 8): the numbers of a model that are stated once, with a class and
 * evidence, and the order requirements between them. One mechanism for every model; the reference PWR states its trip
 * and relief setpoints (specs/reference-setpoints.ts). A model that states none has none.
 */
export const statedValuesFor = (modelRef: string): StatedValues | undefined =>
  modelRef === processPlantPwrReferenceModelRef ? referenceSetpoints : undefined

/** The file that states a model's values, under the Pack. */
export const statedValuesFile = 'specs/reference-setpoints.ts'

interface PlantNumbers {
  readonly sourceGraph: PlantGraphSpec
  readonly automation: ProcessPlantProtectionConfig
}

const leaf = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((at, step) => at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[step] : undefined, value)

/** Each value in force at an address of a compiled Plant, with the id it stands at. */
export const valuesAt = (plant: PlantNumbers, address: StatedAddress): ReadonlyArray<{ readonly id: string; readonly value: unknown }> => {
  if (address.owner === 'component') {
    return plant.sourceGraph.components.filter(component => statedIdMatches(address.id, String(component.id)))
      .map(component => ({ id: String(component.id), value: leaf(component.parameters, address.key) }))
  }
  return (plant.automation.rules as ReadonlyArray<{ readonly id: string }>).filter(rule => statedIdMatches(address.id, rule.id))
    .map(rule => ({ id: rule.id, value: leaf(rule, address.key) }))
}

/** The stated value at an owner, id and key of a Plant's read record, if one is stated there. */
export const statedValueAt = (stated: StatedValues | undefined, owner: string, id: string, key: string): { readonly name: string; readonly entry: StatedValue } | undefined => {
  for (const [name, entry] of Object.entries(stated?.values ?? {})) {
    if (entry.at.some(address => address.owner === owner && address.key === key && statedIdMatches(address.id, id))) return { name, entry }
  }
  return undefined
}

/**
 * Refuses a Plant whose values in force break an order its model states: every value at one entry of an ordered list
 * must stand below every value at the next. Whatever set the values (the graph, an operating point, an override), the
 * order holds or the Plant is not compiled. An entry the Plant does not have (its automation has no such rule) is
 * left out of the comparison; a value there that is not a number is refused.
 */
export const assertStatedOrderHolds = (plant: PlantNumbers, stated: StatedValues | undefined): void => {
  if (stated === undefined) return
  for (const list of stated.ordered) {
    const found = list.map(name => {
      const entry = stated.values[name]
      if (entry === undefined) throw new Error(`stated order names ${name}, which is not stated`)
      const values = entry.at.flatMap(address => valuesAt(plant, address))
      for (const { id, value } of values) if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`stated value ${name} at ${id}: ${String(value)} is not a number`)
      return { name, values: values as ReadonlyArray<{ readonly id: string; readonly value: number }> }
    }).filter(entry => entry.values.length > 0)
    for (let index = 1; index < found.length; index++) {
      const below = found[index - 1]!, above = found[index]!
      const high = below.values.reduce((a, b) => b.value > a.value ? b : a), low = above.values.reduce((a, b) => b.value < a.value ? b : a)
      if (!(high.value < low.value)) {
        throw new Error(`process plant stated order broken: ${below.name} (${high.id}, ${high.value}) must stand below ${above.name} (${low.id}, ${low.value})`)
      }
    }
  }
}
