// RC-03 HP separator inlet surge (NUM). Case inputs from blocks/rc03-case-inputs.ts (D-28). Surge: V̇ =
// slugVolumeNormalToAlarmHigh_m3 / duration over [t₀, t₀ + duration), split oil and aqueous by the hot reference's
// inlet mass ratio at the boundary record's phase compositions and densities. Keys per element against
// op01-rc-reference-outputs#rc03; the weir-section level is checked against its limits only. 20LIC1001's peak is
// expected red (W-18 / CR-35); nothing is loosened.
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { one } from '../../blocks/reader.ts'
import { rc03CaseInputs } from '../../blocks/rc03-case-inputs.ts'
import { bindingOf, type VariableId } from '../measurement/measurement.ts'
import type { KernelEvent } from '../network/integrator-f1.ts'
import type { BoundarySource } from '../network/subsystem-f1.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { boundaryLiquidPhases } from '../properties/phase-volume.ts'
import { boundaryRecord, familyOfVolume, type PropertyTable } from '../properties/table-reader.ts'
import type { CaseKeyElement, CaseKeyResult } from './keys.ts'
import type { SampledVariable, VariableSummary } from './sampler.ts'

export interface Rc03CaseInputs {
  readonly surgeStart_s: number
  readonly simulationTime_s: number
  readonly designSurgeDuration_s: number
  readonly settlingBand_m: number
}

/** The generated case inputs; each read by key (an absent key raises, never defaulted). */
// spec: model/reference-cases.md#rc-03-hp-separator-inlet-surge
export const rc03CaseInputsAtPin = (): Rc03CaseInputs => {
  const value = (key: keyof Rc03CaseInputs): number => {
    const entry = (rc03CaseInputs as Readonly<Record<string, { readonly value: unknown } | undefined>>)[key]
    if (typeof entry?.value !== 'number') throw new Error(`unsupported: blocks/rc03-case-inputs.ts has no ${key} (W-16, D-28)`)
    return entry.value
  }
  return { surgeStart_s: value('surgeStart_s'), simulationTime_s: value('simulationTime_s'), designSurgeDuration_s: value('designSurgeDuration_s'), settlingBand_m: value('settlingBand_m') }
}

/** The surge's component flows (added to the fed rate; mol/s, op01-fluid-basis#components order) and its two steps. */
// spec: model/reference-cases.md#rc-03-hp-separator-inlet-surge
export const rc03Surge = (inputs: Rc03CaseInputs, table: PropertyTable, feed: { readonly streamId: string; readonly fieldLifePoint: string }): { readonly source: BoundarySource; readonly steps: ReadonlyArray<Extract<KernelEvent, { kind: 'boundary-step' }>> } => {
  const { streamId, fieldLifePoint } = feed
  const phases = boundaryLiquidPhases(table, boundaryRecord(table, streamId, fieldLifePoint))
  const stream = one(op01HotReference.get('streams'), s => s.streamId === streamId && s.fieldLifePoint === fieldLifePoint, `op01-hot-reference#streams[streamId=${streamId},fieldLifePoint=${fieldLifePoint}]`)
  const components: ReadonlyArray<string> = op01FluidBasis.get('components')
  const family = familyOfVolume(table, `boundary:${streamId}`).components
  const M = molarMassesAtPin()
  const at = family.map(name => components.indexOf(name))
  if (at.some(i => i < 0)) throw new Error(`unsupported: boundary family components ${family.join(', ')} not all in op01-fluid-basis#components`)
  const share = { oil: stream.oilMassFlow_kg_per_s / phases.oil.density_kg_per_m3, aqueous: stream.aqueousMassFlow_kg_per_s / phases.aqueous.density_kg_per_m3 }
  const rate_m3_per_s = op01SHpSeparator.get('slugVolumeNormalToAlarmHigh_m3') / inputs.designSurgeDuration_s
  const surge = new Float64Array(components.length)
  for (const phase of ['oil', 'aqueous'] as const) {
    const { moleFraction_mol_per_mol: x, density_kg_per_m3: rho } = phases[phase]
    const molarMass = x.reduce((s, xi, k) => s + xi * M[at[k]!]!, 0) / x.reduce((s, xi) => s + xi, 0)
    const moles = rate_m3_per_s * share[phase] / (share.oil + share.aqueous) * rho / molarMass
    x.forEach((xi, k) => { surge[at[k]!]! += moles * xi })
  }
  const [start, stop] = [inputs.surgeStart_s, inputs.surgeStart_s + inputs.designSurgeDuration_s]
  const none = new Float64Array(components.length)
  return { source: t_s => (t_s >= start && t_s < stop ? surge : none), steps: [{ kind: 'boundary-step', streamId, t_s: start }, { kind: 'boundary-step', streamId, t_s: stop }] }
}

type Gated = { readonly items: ReadonlyArray<Readonly<Record<string, unknown>> & { readonly element: string }> }
const gated = (key: string): Gated => one((op01RcReferenceOutputs.get('rc03') as { readonly references: ReadonlyArray<Gated & { readonly measuredKey: string; readonly role: string }> }).references,
  group => group.role === 'gated' && group.measuredKey === `op01-s1-gates#${key}`, `op01-rc-reference-outputs#rc03 gated ${key}`)
const hpValue = (key: string): number => {
  const value: unknown = op01SHpSeparator.get(key as never)
  if (typeof value !== 'number') throw new Error(`unsupported: op01-s-hp-separator#${key} is not a number`)
  return value
}
/** The CA loops on the HP vessel: loop tag, the variable its set point key names, the set point. */
const hpLoops = () => (op01LoopsSeparation.get('loops') as unknown as ReadonlyArray<Readonly<Record<string, string>>>)
  .filter(loop => loop.template === 'CA' && loop.setPointRef?.startsWith(`${op01SHpSeparator.meta.fence}#`))
  .map(loop => ({ loopTag: loop.loopTag!, variableId: bindingOf(loop.controlledVariableTag!, loop.setPointRef!).variableId, setPoint: hpValue(loop.setPointRef!.split('#')[1]!) }))
/** The six limit ids of the gated count item (`<vessel>.<kind>Alarm<High|Low>_m`). */
const limitIds = (): ReadonlyArray<string> => gated('rc03AlarmLimitExcursionError_count').items.flatMap(item => item.detail as ReadonlyArray<string>)

/** What the sampler logs for RC-03: each level of the count item's limits, with the loops' set-point bands. */
// spec: model/reference-cases.md#how-every-case-runs
export const rc03Sampled = (inputs: Rc03CaseInputs, volumeId: string): ReadonlyArray<SampledVariable & { readonly variableId: VariableId }> => {
  const limits = limitIds().map(id => {
    const [, key = ''] = id.split('.')
    const [, kind = '', side] = /^(\w+?)Alarm(High|Low)_m$/.exec(key) ?? []
    if (side === undefined) throw new Error(`unsupported: RC-03 limit ${id} is not an alarm level`)
    return { id, variableId: `${kind}.${volumeId}` as VariableId, direction: side === 'High' ? 'high' as const : 'low' as const, value: hpValue(key) }
  })
  const loops = hpLoops()
  return [...new Set(limits.map(limit => limit.variableId))].map(variableId => {
    const loop = loops.find(item => item.variableId === variableId)
    return { variableId, limits: limits.filter(limit => limit.variableId === variableId), band: loop === undefined ? undefined : { centre: loop.setPoint, halfWidth: inputs.settlingBand_m } }
  })
}

/** rc03PeakLevelError_m, rc03SettlingTimeError_s (per loop element), rc03AlarmLimitExcursionError_count (truth crossings). */
// spec: model/reference-cases.md#rc-03-reference-outputs
export const rc03Keys = (summaries: ReadonlyArray<VariableSummary>): ReadonlyArray<CaseKeyResult> => {
  const loops = hpLoops()
  const of = (loopTag: string) => one(summaries, s => 'variableId' in s && s.variableId === one(loops, loop => loop.loopTag === loopTag, `HP loop ${loopTag}`).variableId, `summary of ${loopTag}`)
  const measured = (key: string, error: (item: Gated['items'][number]) => number): CaseKeyResult => {
    const elements: CaseKeyElement[] = gated(key).items.map(item => ({ element: item.element, error: error(item) }))
    return { key, status: 'measured', value: Math.max(...elements.map(e => e.error)), elements }
  }
  const need = (item: Gated['items'][number], key: string): number => {
    if (typeof item[key] !== 'number') throw new Error(`unsupported: op01-rc-reference-outputs#rc03 item ${item.element} has no ${key}`)
    return item[key]
  }
  const crossings = (id: string) => one(summaries, s => id in s.crossings, `summary with limit ${id}`).crossings[id]!
  return [
    measured('rc03PeakLevelError_m', item => Math.abs(of(item.element).max - need(item, 'reference_m'))),
    measured('rc03SettlingTimeError_s', item => Math.abs((of(item.element).lastOutsideBand_s ?? 0) - need(item, 'reference_s'))),
    measured('rc03AlarmLimitExcursionError_count', item => Math.abs((item.detail as ReadonlyArray<string>).reduce((n, id) => n + crossings(id), 0) - need(item, 'reference_count'))),
  ]
}
