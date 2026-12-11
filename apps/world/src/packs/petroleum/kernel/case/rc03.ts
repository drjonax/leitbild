// RC-03 HP separator inlet surge (NUM; interface by SE at plan-RC-03, body in code-case-rc03). Case inputs from
// blocks/rc03-case-inputs.ts (D-28). Surge: V̇ = slugVolumeNormalToAlarmHigh_m3 / duration from t₀, split oil and
// aqueous by the hot reference's wells-inlet mass ratio at the boundary record's phase compositions and densities.
// Keys per element against op01-rc-reference-outputs; the weir-section level is checked against its limits only.
// 20LIC1001's peak is expected red (W-18 / CR-21); nothing is loosened.
import type { CaseKeyResult } from './keys.ts'
import type { SampledVariable, VariableSummary } from './sampler.ts'
import type { KernelEvent } from '../network/integrator-f1.ts'
import type { BoundarySource } from '../network/subsystem-f1.ts'
import type { PropertyTable } from '../properties/table-reader.ts'

export interface Rc03CaseInputs {
  readonly surgeStart_s: number
  readonly simulationTime_s: number
  readonly designSurgeDuration_s: number
  readonly settlingBand_m: number
}

/** The generated case inputs; each read by key (an absent key raises, never defaulted). */
// spec: model/reference-cases.md#rc-03-hp-separator-inlet-surge
export const rc03CaseInputsAtPin = (): Rc03CaseInputs => {
  throw new Error('unsupported: rc03CaseInputsAtPin is built in code-case-rc03')
}

/** The surge on top of `base` at the feed's point, and its two boundary steps (on the scan grid). */
// spec: model/reference-cases.md#rc-03-hp-separator-inlet-surge
export const rc03Surge = (inputs: Rc03CaseInputs, table: PropertyTable, feed: { readonly streamId: string; readonly fieldLifePoint: string }, base: BoundarySource): { readonly source: BoundarySource; readonly steps: ReadonlyArray<Extract<KernelEvent, { kind: 'boundary-step' }>> } => {
  throw new Error('unsupported: rc03Surge is built in code-case-rc03')
}

/** What the sampler logs for RC-03: 20VA001 level, interface and oil-bay level with bands and alarm limits. */
// spec: model/reference-cases.md#how-every-case-runs
export const rc03Sampled = (inputs: Rc03CaseInputs, volumeId: string): ReadonlyArray<SampledVariable> => {
  throw new Error('unsupported: rc03Sampled is built in code-case-rc03')
}

/** rc03PeakLevelError_m, rc03SettlingTimeError_s, rc03AlarmLimitExcursionError_count, per element. */
// spec: model/reference-cases.md#reference-outputs-2
export const rc03Keys = (summaries: ReadonlyArray<VariableSummary>, inputs: Rc03CaseInputs): ReadonlyArray<CaseKeyResult> => {
  throw new Error('unsupported: rc03Keys is built in code-case-rc03')
}
