// The freezing rule (NUM, W-15; D-25, CR-33): ice is not modelled, so a state the rule catches raises the validity
// event `aqueous-freezing` and the step stops. The rule's values are op01-property-method keys (CR-33, repin-1).
import { op01PropertyMethod } from '../../blocks/op01-property-method.ts'
import type { StateKSet } from './k-table.ts'
import type { PhaseSplit } from './node-split.ts'
import { ValidityEvent } from './validity.ts'

type RuleKey = 'freezingTemperature_K' | 'freezingAqueousBeta_mol_per_mol' | 'freezingWaterContent_mol_per_mol' | 'presencePresentBeta_mol_per_mol' | 'presenceAbsentBeta_mol_per_mol'
const ruleKey = (key: RuleKey): number => {
  const value = op01PropertyMethod.require(key, 'model/phase-properties.md, Phase properties at runtime (items 4 and 6; CR-33)')
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`unsupported: op01-property-method#${key} is not a finite number`)
  return value
}

/** The rule's keys (CR-33), read from the block. `presentBeta` is the D-8 presence limit the tags use. */
export const freezingRule = {
  temperature_K: ruleKey('freezingTemperature_K'),
  aqueousBeta_mol_per_mol: ruleKey('freezingAqueousBeta_mol_per_mol'),
  waterContent_mol_per_mol: ruleKey('freezingWaterContent_mol_per_mol'),
  presentBeta_mol_per_mol: ruleKey('presencePresentBeta_mol_per_mol'),
  absentBeta_mol_per_mol: ruleKey('presenceAbsentBeta_mol_per_mol'),
} as const

/** D-8 (item 6, CR-33 keys): present at β ≥ `#presencePresentBeta_mol_per_mol`, absent at β ≤
 * `#presenceAbsentBeta_mol_per_mol`, at the boundary between. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const presenceOf = (beta: number): 'present' | 'boundary' | 'absent' =>
  beta >= freezingRule.presentBeta_mol_per_mol ? 'present' : beta <= freezingRule.absentBeta_mol_per_mol ? 'absent' : 'boundary'

/** A `belowFreezingAqueous` node: below `#freezingTemperature_K`, where the base's aqueous phase is present
 * (β ≥ `#presencePresentBeta_mol_per_mol`, D-8). For a table that carries the base β but not the tag (S2). */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const isBelowFreezingAqueousNode = (nodeTemperature_K: number, baseAqueousBeta: number | undefined): boolean =>
  nodeTemperature_K < freezingRule.temperature_K && baseAqueousBeta !== undefined && baseAqueousBeta >= freezingRule.presentBeta_mol_per_mol

let trialWarnings: ((message: string) => void) | undefined
/** TRIAL, off by default (tools/small-tests.ts `--warn-freezing`): the freezing rule warns and the run goes on, with liquid
 * water's properties below the freezing temperature; no argument takes it away. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const setTrialFreezingWarnings = (warn?: (message: string) => void): void => { trialWarnings = warn }

/** Below `#freezingTemperature_K` a state raises `aqueous-freezing` when its own split's aqueous β (aqueous moles over
 * all moles, ions included) is at least `#freezingAqueousBeta_mol_per_mol`, or when its water mole fraction over all
 * components, ions included, is at least `#freezingWaterContent_mol_per_mol` in a cell with a `belowFreezingAqueous`
 * corner. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const assertFreezingRule = (feed: Float64Array, kset: StateKSet, split: PhaseSplit): void => {
  if (!(kset.temperature_K < freezingRule.temperature_K)) return
  const total = feed.reduce((sum, value) => sum + value, 0)
  if (!(total > 0)) return
  const where = `cell [${kset.cell.join(', ')}, ${kset.familyId}] at ${kset.temperature_K} K, below op01-property-method#freezingTemperature_K ${freezingRule.temperature_K} K`
  const aqueous = split.phases.indexOf('aqueous')
  const beta = aqueous < 0 ? 0 : split.amounts[aqueous]! / total
  if (beta >= freezingRule.aqueousBeta_mol_per_mol) { const message = `aqueous β ${beta} ≥ op01-property-method#freezingAqueousBeta_mol_per_mol ${freezingRule.aqueousBeta_mol_per_mol} in ${where}`; if (trialWarnings === undefined) throw new ValidityEvent('aqueous-freezing', message); trialWarnings(message) }
  if (!kset.belowFreezingAqueousCorner) return
  if (kset.water === undefined) throw new Error(`unsupported: the component set has no water to test the freezing rule in ${where}`)
  const water = feed[kset.water]! / total
  if (water >= freezingRule.waterContent_mol_per_mol) { const message = `water mole fraction ${water} ≥ op01-property-method#freezingWaterContent_mol_per_mol ${freezingRule.waterContent_mol_per_mol} in ${where}, a cell with a belowFreezingAqueous corner`; if (trialWarnings === undefined) throw new ValidityEvent('aqueous-freezing', message); trialWarnings(message) }
}
