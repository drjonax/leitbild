// The freezing rule (NUM, W-15; D-25): no freezing model is built in S1, so a state the rule catches raises the typed
// validity event `freezing-rule-not-built` and the step stops. Change request CR-19 puts the rule's values in a block.
import type { StateKSet } from './k-table.ts'
import type { PhaseSplit } from './node-split.ts'
import { ValidityEvent } from './validity.ts'

const freezingTemperature_K = 273.15 // xbuild:literal owner answer Q-R3-3 (xwrite 2026-12-10-s1-proptable), W-15, until CR-19 makes them keys
const freezingThreshold_mol_per_mol = 0.005 // xbuild:literal owner answer Q-R3-3 (xwrite 2026-12-10-s1-proptable), W-15, until CR-19 makes them keys

/** Below 273.15 K a state raises when its own split's aqueous β (aqueous moles over all moles, ions included) is at
 * least 0.005, or when its water mole fraction over all components, ions included, is at least 0.005 in a cell with a
 * `belowFreezingAqueous` corner. */
// spec: model/phase-properties.md#phase-properties-at-runtime
export const assertFreezingRule = (feed: Float64Array, kset: StateKSet, split: PhaseSplit): void => {
  if (!(kset.temperature_K < freezingTemperature_K)) return
  const total = feed.reduce((sum, value) => sum + value, 0)
  if (!(total > 0)) return
  const where = `cell [${kset.cell.join(', ')}, ${kset.familyId}] at ${kset.temperature_K} K`
  const aqueous = split.phases.indexOf('aqueous')
  const beta = aqueous < 0 ? 0 : split.amounts[aqueous]! / total
  if (beta >= freezingThreshold_mol_per_mol) throw new ValidityEvent('freezing-rule-not-built', `freezing rule not built (W-15): aqueous β ${beta} in ${where}`)
  if (!kset.belowFreezingAqueousCorner) return
  if (kset.water === undefined) throw new Error(`unsupported: the component set has no water to test the freezing rule in ${where}`)
  const water = feed[kset.water]! / total
  if (water >= freezingThreshold_mol_per_mol) throw new ValidityEvent('freezing-rule-not-built', `freezing rule not built (W-15): water mole fraction ${water} in ${where}, a cell with a belowFreezingAqueous corner`)
}
