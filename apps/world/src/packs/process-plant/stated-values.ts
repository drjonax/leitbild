import { processPlantPwrReferenceModelRef } from './plant-definitions.ts'
import type { PlantGraphSpec } from './graph/index.ts'
import type { ProcessPlantProtectionConfig } from './runtime/ic/control-protection-model.ts'
import { referenceSetpoints, statedIdMatches, statedKeyMatches, type StatedAddress, type StatedValue, type StatedValues } from './specs/reference-setpoints.ts'

/**
 * Stated values (component library programme, step 8): the numbers of a model that are stated once, with a class and
 * evidence, and the order requirements between them. One mechanism for every model: a model states its values in the
 * file this table names for its ref; the reference PWR states its trip, relief and actuation setpoints
 * (specs/reference-setpoints.ts). A model the table does not name states none.
 */
const statedByModel: Readonly<Record<string, { readonly stated: StatedValues; readonly file: string }>> = {
  [processPlantPwrReferenceModelRef]: { stated: referenceSetpoints, file: 'specs/reference-setpoints.ts' },
}

/** The values a model states and the file, under the Pack, that states them; none for a model that states none. */
export const statedValuesFor = (modelRef: string): { readonly stated: StatedValues; readonly file: string } | undefined => statedByModel[modelRef]

interface PlantNumbers {
  readonly sourceGraph: PlantGraphSpec
  readonly automation: ProcessPlantProtectionConfig
}

/** Each leaf under a dotted key, `*` standing for any one step, with the key it stands at; a wildcard key names only the numbers it reaches. */
const leaves = (value: unknown, key: string): ReadonlyArray<{ readonly key: string; readonly value: unknown }> => {
  let found: Array<{ key: string; value: unknown }> = [{ key: '', value }]
  for (const step of key.split('.')) {
    found = found.flatMap(({ key: at, value: inner }) => {
      if (inner === null || typeof inner !== 'object') return []
      const steps = step === '*' ? Object.keys(inner) : step in inner ? [step] : []
      return steps.map(name => ({ key: at === '' ? name : `${at}.${name}`, value: (inner as Record<string, unknown>)[name] }))
    })
  }
  return found.filter(leaf => !key.includes('*') || typeof leaf.value === 'number')
}

/**
 * Each value in force at an address of a compiled Plant, with the id and key it stands at. A component address reads
 * the graph's components; any other owner names a section of the Plant's automation (rules, safetyFunctions, ...).
 */
export interface ValueInForce { readonly owner: string; readonly id: string; readonly key: string; readonly value: unknown }
export const valuesAt = (plant: PlantNumbers, address: StatedAddress): ReadonlyArray<ValueInForce> => {
  if (address.owner === 'component') {
    return plant.sourceGraph.components.filter(component => statedIdMatches(address.id, String(component.id)))
      .flatMap(component => leaves(component.parameters, address.key).map(leaf => ({ owner: address.owner, id: String(component.id), ...leaf })))
  }
  const section = (plant.automation as unknown as Record<string, unknown>)[address.owner]
  if (!Array.isArray(section)) return []
  return (section as ReadonlyArray<{ readonly id?: unknown }>).filter(entry => typeof entry.id === 'string' && statedIdMatches(address.id, entry.id))
    .flatMap(entry => leaves(entry, address.key).map(leaf => ({ owner: address.owner, id: entry.id as string, ...leaf })))
}

/** The stated value at an owner, id and key of a Plant's read record, if one is stated there. */
export const statedValueAt = (stated: StatedValues | undefined, owner: string, id: string, key: string): { readonly name: string; readonly entry: StatedValue } | undefined => {
  for (const [name, entry] of Object.entries(stated?.values ?? {})) {
    if (entry.at.some(address => address.owner === owner && statedKeyMatches(address.key, key) && statedIdMatches(address.id, id))) return { name, entry }
  }
  return undefined
}

/**
 * Whether an order requirement holds in a Plant: "met" where every value in force at the lower entry stands below every
 * value at the higher; "too close to call" where none stands above but one is equal, so which acts first cannot be
 * told; "not met" where one stands above; "cannot say" where either entry has no value in force in this Plant (its
 * automation lacks the rule) or one that is not a number.
 */
export type OrderVerdict = 'met' | 'too close to call' | 'not met' | 'cannot say'
export interface OrderFinding {
  readonly below: string
  readonly above: string
  readonly verdict: OrderVerdict
  /** The values that decide it: the highest in force at the lower entry and the lowest at the higher, with their ids. */
  readonly why: string
  /** The values in force it rests on: those two; for "cannot say", every value in force it found. Their weakest class is
   *  the verdict's (a met verdict names the weakest class it rests on). */
  readonly rests: ReadonlyArray<ValueInForce>
}

/**
 * Each order requirement a model states, between neighbours of an ordered list, as a verdict on the values in force,
 * whatever set them (the graph, an operating point, an override). A finding never refuses the Plant: it compiles and
 * runs, and the read record says which order is not met.
 */
export const statedOrderFindings = (plant: PlantNumbers, stated: StatedValues | undefined): ReadonlyArray<OrderFinding> => {
  if (stated === undefined) return []
  const inForce = (name: string) => {
    const entry = stated.values[name]
    if (entry === undefined) throw new Error(`stated order names ${name}, which is not stated`)
    return entry.at.flatMap(address => valuesAt(plant, address))
  }
  return stated.ordered.flatMap(list => list.slice(1).map((above, index): OrderFinding => {
    const below = list[index]!, low = inForce(below), high = inForce(above)
    const numbers = [...low, ...high].every(found => typeof found.value === 'number' && Number.isFinite(found.value))
    if (low.length === 0 || high.length === 0 || !numbers) {
      const missing = low.length === 0 ? below : high.length === 0 ? above : undefined
      return { below, above, verdict: 'cannot say', why: missing === undefined ? 'a value in force is not a number' : `${missing} has no value in force in this Plant`, rests: [...low, ...high] }
    }
    const top = (low as ReadonlyArray<ValueInForce & { value: number }>).reduce((a, b) => b.value > a.value ? b : a)
    const bottom = (high as ReadonlyArray<ValueInForce & { value: number }>).reduce((a, b) => b.value < a.value ? b : a)
    const verdict: OrderVerdict = top.value < bottom.value ? 'met' : top.value === bottom.value ? 'too close to call' : 'not met'
    return { below, above, verdict, why: `${below} ${top.value} at ${top.id}, ${above} ${bottom.value} at ${bottom.id}`, rests: [top, bottom] }
  }))
}
