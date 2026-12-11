// Truth log of a case run (NUM; interface by SE at plan-RC-03, body in code-case-rc03): extrema, the last instant
// outside a band (settling), limit-crossing counts and outside-envelope flags, taken at every scan instant, which equals
// every step at substeps 1 (*How every case runs*; PRC-28). A variable is a read-port variable or a stream's total molar
// flow times a scale (SE-33). Keys are computed from truth, never from indications or alarm states.
import type { VariableId } from '../measurement/measurement.ts'
import type { Field } from '../network/field.ts'
import type { AdvanceReport } from '../network/integrator.ts'
import type { ProcessValues } from '../network/subsystem.ts'
import type { NetworkFlows } from '../network/train/solve.ts'

/** What a sample is judged against. */
interface Judged {
  /** Settling band: |value − centre| ≤ halfWidth. */
  readonly band?: { readonly centre: number; readonly halfWidth: number } | undefined
  /** Limits whose crossings are counted (a crossing is an entry past the limit). */
  readonly limits?: ReadonlyArray<{ readonly id: string; readonly direction: 'high' | 'low'; readonly value: number }> | undefined
  /** Envelope (RC-02): flagged when any sample lies outside [low, high]. */
  readonly envelope?: { readonly low: number; readonly high: number } | undefined
}
/** A read-port variable, or a stream of the network's flows: its total molar flow, mol/s, times `scale_per_mol_per_s`. */
export type SampledVariable = Judged & ({ readonly variableId: VariableId } | { readonly streamId: string; readonly scale_per_mol_per_s: number })

/** Names its variable as sampled: `variableId`, or `streamId` for a stream. */
export type VariableSummary = ({ readonly variableId: VariableId } | { readonly streamId: string }) & {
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
  /** `flows`: the network's flows at `t_s`; required when a stream is sampled. */
  readonly sample: (t_s: number, truth: ProcessValues, flows?: Pick<NetworkFlows, 'streams'>) => void
  /** Whether a stream is sampled, so the caller passes flows. */
  readonly needsFlows: boolean
  readonly summary: () => ReadonlyArray<VariableSummary>
}

/** A crossing is an entry strictly past a limit (a value on its limit is inside, as the envelope's inclusive limits). */
const past = (limit: { readonly direction: 'high' | 'low'; readonly value: number }, value: number) => (limit.direction === 'high' ? value > limit.value : value < limit.value)

// spec: model/reference-cases.md#how-every-case-runs
export const createCaseSampler = (variables: ReadonlyArray<SampledVariable>): CaseSampler => {
  const logs = variables.map(variable => ({ variable, max: -Infinity, maxAt_s: Number.NaN, min: Infinity, minAt_s: Number.NaN, lastOutsideBand_s: undefined as number | undefined,
    beyond: new Map((variable.limits ?? []).map(limit => [limit.id, false])), crossings: Object.fromEntries((variable.limits ?? []).map(limit => [limit.id, 0])) as Record<string, number>, outsideEnvelope: false }))
  const nameOf = (variable: SampledVariable) => ('variableId' in variable ? variable.variableId : `stream ${variable.streamId}`)
  const valueOf = (variable: SampledVariable, truth: ProcessValues, flows: Pick<NetworkFlows, 'streams'> | undefined): number => {
    if ('variableId' in variable) return truth.read(variable.variableId)
    const n = flows?.streams.get(variable.streamId)
    if (n === undefined) throw new Error(`unsupported: no flow of ${variable.streamId} to sample`)
    return n.reduce((sum, v) => sum + v, 0) * variable.scale_per_mol_per_s
  }
  return {
    needsFlows: variables.some(variable => 'streamId' in variable),
    sample: (t_s, truth, flows) => {
      for (const log of logs) {
        const value = valueOf(log.variable, truth, flows)
        if (!Number.isFinite(value)) throw new Error(`unsupported: ${nameOf(log.variable)} is ${value} at ${t_s} s`)
        if (value > log.max) Object.assign(log, { max: value, maxAt_s: t_s })
        if (value < log.min) Object.assign(log, { min: value, minAt_s: t_s })
        const { band, envelope } = log.variable
        if (band !== undefined && Math.abs(value - band.centre) > band.halfWidth) log.lastOutsideBand_s = t_s
        for (const limit of log.variable.limits ?? []) {
          const now = past(limit, value)
          if (now && !log.beyond.get(limit.id)) log.crossings[limit.id]! += 1
          log.beyond.set(limit.id, now)
        }
        if (envelope !== undefined && (value < envelope.low || value > envelope.high)) log.outsideEnvelope = true
      }
    },
    summary: () => logs.map(({ variable, max, maxAt_s, min, minAt_s, lastOutsideBand_s, crossings, outsideEnvelope }) => {
      if (!(max >= min)) throw new Error(`unsupported: ${nameOf(variable)} was never sampled`)
      return { ...('variableId' in variable ? { variableId: variable.variableId } : { streamId: variable.streamId }), max, maxAt_s, min, minAt_s, lastOutsideBand_s, crossings: { ...crossings }, outsideEnvelope }
    }),
  }
}

/** Advances `field` one control-node scan at a time to `end_s`, sampling the platform's truth (and, where a stream is
 * sampled, its flows) at the start and at every scan instant, which equals every step at substeps 1 (PRC-28). Returns
 * the summed advance report. */
// spec: model/reference-cases.md#how-every-case-runs
export const advanceSampled = (field: Field, plantId: string, sampler: CaseSampler, end_s: number): AdvanceReport => {
  const values = field.get(plantId).values
  const sample = () => sampler.sample(field.time_s(), values, sampler.needsFlows ? field.truth(plantId).flows : undefined)
  sample()
  const total = { steps: 0, restarts: 0, scans: 0 }
  for (let k = Math.round(field.time_s() / field.scanPeriod_s) + 1; k * field.scanPeriod_s <= end_s + field.scanPeriod_s / 2; k++) {
    const report = field.advance(k * field.scanPeriod_s)
    total.steps += report.steps
    total.restarts += report.restarts
    total.scans += report.scans
    sample()
  }
  return total
}
