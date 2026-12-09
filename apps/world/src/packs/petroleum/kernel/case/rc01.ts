// RC-01 hot reference, measured headless on the pack kernel (NUM). At L0 (decision D-01) the kernel carries
// component moles per mole of entry, so only what that basis supports is measured; every gate key that needs
// mass, enthalpy, or a solved pressure or temperature is absent, with its reason (owner decisions 4 and 5).
import type { StreamElement } from '../network/inputs.ts'
import type { NetworkFlows } from '../network/solve.ts'

export type KeyResult =
  | { readonly key: string; readonly status: 'measured'; readonly value: number; readonly tolerance: 'absent' }
  | { readonly key: string; readonly status: 'absent'; readonly reason: string }

export interface Rc01Diagnostics {
  /** |in − out| / in over the S1 train in mol/mol_in: a diagnostic, not rc01MassClosureError_fraction. */
  readonly molarClosure_fraction: number
  /** Largest |x − x_ref| of a stream's mole fractions against op01-hot-reference#streams. */
  readonly compositionDeviation_mol_per_mol: number
  readonly compositionDeviationStream: string
  /** Streams at zero reference flow that the kernel also carries at zero. */
  readonly zeroFlowStreams: ReadonlyArray<string>
}

const sum = (values: Float64Array) => values.reduce((total, value) => total + value, 0)

// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Diagnostics = (flows: NetworkFlows, reference: ReadonlyArray<StreamElement>): Rc01Diagnostics => {
  const entry = sum(flows.entry)
  const out = [...flows.boundaries.values()].reduce((total, value) => total + sum(value), 0)
  let deviation = 0
  let worst = ''
  const zero: string[] = []
  for (const element of reference) {
    const flow = flows.streams.get(element.streamId)
    if (flow === undefined) continue
    const total = sum(flow)
    if (element.massFlow_kg_per_s === 0) { if (total === 0) zero.push(element.streamId); continue }
    if (!(total > 0)) throw new Error(`validity: ${element.streamId} carries flow in the hot reference but none in the kernel`)
    flow.forEach((value, i) => {
      const d = Math.abs(value / total - element.moleFraction_mol_per_mol[i]!)
      if (d > deviation) { deviation = d; worst = element.streamId }
    })
  }
  return { molarClosure_fraction: Math.abs(entry - out) / entry, compositionDeviation_mol_per_mol: deviation, compositionDeviationStream: worst, zeroFlowStreams: zero }
}

/** The five RC-01 keys of op01-s1-gates at L0. None has a tolerance at the pin, so none passes. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Keys = (): ReadonlyArray<KeyResult> => [
  { key: 'rc01MassClosureError_fraction', status: 'absent', reason: 'mass needs the defined components\' molar masses, which no block holds (W-02, owner Q1)' },
  { key: 'rc01EnergyClosureError_fraction', status: 'absent', reason: 'no phase enthalpy: the property table is absent (owner decision 4, W-06)' },
  { key: 'rc01MassRateError_fraction', status: 'absent', reason: 'stream mass rates need molar masses (W-02) and the boundary molar flow' },
  { key: 'rc01PressureError_Pa', status: 'absent', reason: 'at L0 pressures are held at their loop set points (W-07), not solved; a deviation would measure the input' },
  { key: 'rc01TemperatureError_K', status: 'absent', reason: 'at L0 temperatures are held; no energy balance without enthalpy (W-06)' },
]
