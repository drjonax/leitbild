// Per-step truth log of a case run (NUM; interface by SE at plan-RC-03, body in code-case-rc03): extrema, the last
// instant outside a band (settling), limit-crossing counts and outside-envelope flags, taken from every step as
// *How every case runs* allows. Keys are computed from truth, never from indications or alarm states.
import type { VariableId } from '../measurement/measurement.ts'
import type { ProcessValues } from '../network/subsystem.ts'

export interface SampledVariable {
  readonly variableId: VariableId
  /** Settling band: |value − centre| ≤ halfWidth. */
  readonly band?: { readonly centre: number; readonly halfWidth: number } | undefined
  /** Limits whose crossings are counted (a crossing is an entry past the limit). */
  readonly limits?: ReadonlyArray<{ readonly id: string; readonly direction: 'high' | 'low'; readonly value: number }> | undefined
  /** Envelope (RC-02): flagged when any sample lies outside [low, high]. */
  readonly envelope?: { readonly low: number; readonly high: number } | undefined
}

export interface VariableSummary {
  readonly variableId: VariableId
  readonly max: number
  readonly maxAt_s: number
  readonly min: number
  readonly minAt_s: number
  /** Undefined when every sample lay inside the band, or no band was given. */
  readonly lastOutsideBand_s?: number | undefined
  readonly crossings: Readonly<Record<string, number>>
  readonly outsideEnvelope: boolean
}

export interface CaseSampler {
  readonly sample: (t_s: number, truth: ProcessValues) => void
  readonly summary: () => ReadonlyArray<VariableSummary>
}

// spec: model/reference-cases.md#how-every-case-runs
export const createCaseSampler = (variables: ReadonlyArray<SampledVariable>): CaseSampler => {
  throw new Error('unsupported: createCaseSampler is built in code-case-rc03')
}
