// RC-01 hot reference, measured headless on the pack kernel (NUM). At F0 (decision D-01) the kernel carries component
// molar flows, mol/s, from the boundary stream's mass flow through the molar masses; the mass keys are measured by
// unit case-RC-01. Every key that needs enthalpy or a solved pressure or temperature is absent, with its reason
// (owner decisions 4 and 5).
import type { StreamElement } from '../network/inputs.ts'
import type { NetworkFlows } from '../network/solve.ts'
import type { CaseKeyResult } from './keys.ts'

export interface Rc01Diagnostics {
  /** |in − out| / in over the S1 train in mol/s: a diagnostic, not rc01MassClosureError_fraction. */
  readonly molarClosure_fraction: number
  /** Total molar flow entering at the boundary stream, mol/s. */
  readonly entryMolarFlow_mol_per_s: number
  /** Streams at zero reference flow that the kernel also carries at zero. */
  readonly zeroFlowStreams: ReadonlyArray<string>
  /** Reference streams the kernel does not carry as an outlet (the entry, pass-through and header streams). */
  readonly notCarried: ReadonlyArray<string>
  /** Streams at zero reference flow that the kernel carries at a non-zero flow. */
  readonly carriedAtZeroReference: ReadonlyArray<string>
}

const sum = (values: Float64Array) => values.reduce((total, value) => total + value, 0)

// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Diagnostics = (flows: NetworkFlows, reference: ReadonlyArray<StreamElement>): Rc01Diagnostics => {
  const entry = sum(flows.entry)
  const out = [...flows.boundaries.values()].reduce((total, value) => total + sum(value), 0)
  const zero: string[] = []
  const notCarried: string[] = []
  const carriedAtZero: string[] = []
  for (const element of reference) {
    const flow = flows.streams.get(element.streamId)
    if (flow === undefined) { notCarried.push(element.streamId); continue }
    const total = sum(flow)
    if (element.massFlow_kg_per_s === 0) { (total === 0 ? zero : carriedAtZero).push(element.streamId); continue }
    if (!(total > 0)) throw new Error(`validity: ${element.streamId} carries flow in the hot reference but none in the kernel`)
  }
  return { molarClosure_fraction: Math.abs(entry - out) / entry, entryMolarFlow_mol_per_s: entry, zeroFlowStreams: zero, notCarried, carriedAtZeroReference: carriedAtZero }
}

/** The five RC-01 keys of op01-s1-gates at F0, in the case receipt's form. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Keys = (): ReadonlyArray<CaseKeyResult> => [
  { key: 'rc01MassClosureError_fraction', status: 'absent', reason: 'not measured yet: per-system mass closure is built in unit case-RC-01' },
  { key: 'rc01EnergyClosureError_fraction', status: 'absent', reason: 'no phase enthalpy: the property table is absent (owner decision 4, W-06)' },
  { key: 'rc01MassRateError_fraction', status: 'absent', reason: 'not measured yet: stream mass rates are built in unit case-RC-01' },
  { key: 'rc01PressureError_Pa', status: 'absent', reason: 'at F0 pressures are held at their loop set points (W-07), not solved; a deviation would measure the input' },
  { key: 'rc01TemperatureError_K', status: 'absent', reason: 'at F0 temperatures are held; no energy balance without enthalpy (W-06)' },
]
