// RC-02 field-life points, measured headless on the pack kernel (NUM): RC-01's mass keys at early, plateau and late,
// one F0 run per point, each viewed by caseMassView. At early and late the recycle edges are imposed at their hot-reference
// totals (owner Q7), so their elements are marked imposed and the gate runner reports the key. Energy-free keys only, as RC-01.
// The envelope count (unit 3b) is measured on the F1 kernel, one run per point: the HP levels from the run's truth, the
// booster flow from the network where no imposed edge draws on it, both sampled at every scan (SE-33); every other
// variable is held, so imposed (Q7(a)).
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { op01SCoalescerStabilisation } from '../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { op01SLpSeparator } from '../../blocks/op01-s-lp-separator.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { op01SScrubbersCoolers } from '../../blocks/op01-s-scrubbers-coolers.ts'
import { op01SSeparation } from '../../blocks/op01-s-separation.ts'
import { one } from '../../blocks/reader.ts'
import type { VariableId } from '../measurement/measurement.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'
import type { CaseKeyElement, CaseKeyResult } from './keys.ts'
import { massClosureKey, massRateKey, pressureHeld, temperatureHeld, type CaseMassView } from './rc01.ts'
import type { SampledVariable, VariableSummary } from './sampler.ts'

/** The case's points: those of op01-hot-reference#systemClosure, in block order. */
// spec: model/reference-cases.md#rc-02-field-life-points
export const rc02Points = (): ReadonlyArray<string> => [...new Set(op01HotReference.get('systemClosure').map(item => item.fieldLifePoint))]

/** A per-point key over every point: all elements, each with its point; the value is the largest error. */
const overPoints = (key: string, views: ReadonlyArray<CaseMassView>, perPoint: typeof massClosureKey): CaseKeyResult => {
  const elements = views.flatMap(view => {
    const result = perPoint(key, view)
    if (result.status !== 'measured') throw new Error(`${key} at ${view.fieldLifePoint}: ${result.reason}`)
    return result.elements
  })
  return { key, status: 'measured', value: Math.max(...elements.map(element => element.error)), elements }
}

/** The five RC-02 keys of op01-s1-gates at F0: the mass keys over the three points, the rest absent with the reason. */
// spec: model/reference-cases.md#rc-02-field-life-points
export const rc02Keys = (views: ReadonlyArray<CaseMassView>): ReadonlyArray<CaseKeyResult> => {
  const points = views.map(view => view.fieldLifePoint)
  if (points.join() !== rc02Points().join()) throw new Error(`unsupported: RC-02 runs at ${rc02Points().join(', ')}; the views are at ${points.join(', ')}`)
  return [
    overPoints('rc02MassClosureError_fraction', views, massClosureKey),
    overPoints('rc02MassRateError_fraction', views, massRateKey),
    { key: 'rc02PressureError_Pa', status: 'absent', reason: pressureHeld },
    { key: 'rc02TemperatureError_K', status: 'absent', reason: temperatureHeld },
    { key: 'rc02EnvelopeError_count', status: 'absent', reason: 'F0 holds every envelope variable at its set point and has no holdup for levels; measured on the F1 kernel in unit case-RC-02-envelope-F1 (owner Q7)' },
  ]
}

const blocks: Readonly<Record<string, { readonly get: (key: never) => unknown }>> = Object.fromEntries([op01SHpSeparator, op01SMpSeparator, op01SLpSeparator, op01SCoalescerStabilisation, op01SScrubbersCoolers, op01DesignBasis, op01HotReference].map(b => [b.meta.fence, b]))
/** A block reference `<fence>#<key>` or `<fence>#<array>[<field>=<value>].<key>` (the hot reference's at `point`). */
const resolve = (reference: string, point: string): number => {
  const [, fence = '', key = '', field, match, leaf] = /^([\w-]+)#(\w+)(?:\[(\w+)=([^\]]+)\]\.(\w+))?$/.exec(reference) ?? []
  const block = blocks[fence]
  if (block === undefined) throw new Error(`unsupported: ${reference} names no block the envelope reads`)
  const value = field === undefined ? block.get(key as never)
    : one(block.get(key as never) as ReadonlyArray<Readonly<Record<string, unknown>>>, e => String(e[field]) === match && (fence !== op01HotReference.meta.fence || e.fieldLifePoint === point), `${reference} at ${point}`)[leaf!]
  if (typeof value !== 'number') throw new Error(`unsupported: ${reference} is absent or not a number at ${point}`)
  return value
}
type EnvelopeVariable = { readonly tag: string; readonly hotReference: string; readonly alarmIds: ReadonlyArray<string>; readonly limits: ReadonlyArray<string> }
const envelopeVariables = (): ReadonlyArray<EnvelopeVariable> => one((op01RcReferenceOutputs.get('rc02') as { readonly references: ReadonlyArray<{ readonly measuredKey: string; readonly items: ReadonlyArray<{ readonly variables?: ReadonlyArray<EnvelopeVariable> }> }> }).references,
  group => group.measuredKey === 'op01-s1-gates#rc02EnvelopeError_count', 'op01-rc-reference-outputs#rc02 envelope').items.flatMap(item => item.variables ?? [])
/** [low, high] of a variable from its alarms' conditions (…H high, …L low); a missing side is unbounded. */
const envelopeOf = (variable: EnvelopeVariable, point: string) => variable.limits.reduce((env, limit, k) => {
  const condition = String(one(op01Alarms.get('alarms') as ReadonlyArray<{ readonly alarmId: string; readonly condition?: string }>, a => a.alarmId === variable.alarmIds[k], `alarm ${variable.alarmIds[k]}`).condition)
  if (!/[HL]$/.test(condition)) throw new Error(`unsupported: ${variable.alarmIds[k]} condition ${condition} is neither high nor low`)
  return condition.endsWith('H') ? { ...env, high: resolve(limit, point) } : { ...env, low: resolve(limit, point) }
}, { low: -Infinity, high: Infinity })
const levelOf = (volumeId: string, v: EnvelopeVariable): VariableId | undefined => {
  const [, tag, key] = /^op01-hot-reference#equipment\[tag=([^\]]+)\]\.(liquidLevel|interfaceLevel|oilBayLevel)_m$/.exec(v.hotReference) ?? []
  return tag === volumeId ? `${key === 'liquidLevel' ? 'level' : key as 'interfaceLevel'}.${volumeId}` : undefined
}

/** A booster pump's flow where it is measured at `point` (its recycle valve shut): the liquid outlet of the stage whose
 * oil goes to the coalescer (the pumps sit on that line), scaled from mol/s to the hot reference's volume flow; else
 * undefined (imposed with the recycle, Q7). */
const boosterOf = (v: EnvelopeVariable, point: string): { readonly streamId: string; readonly scale_per_mol_per_s: number } | undefined => {
  const pump = /^op01-hot-reference#equipment\[tag=([^\]]+)\]\.volumeFlow_m3_per_s$/.exec(v.hotReference)?.[1]
  const recycle = pump === undefined ? undefined : one(op01SCoalescerStabilisation.get('boosterPumps') as ReadonlyArray<{ readonly tag: string; readonly recycleValveTag: string }>, p => p.tag === pump, `booster pump ${pump}`).recycleValveTag
  if (recycle === undefined || resolve(`op01-hot-reference#equipment[tag=${recycle}].valveOpening_fraction`, point) > 0) return undefined
  const lp = one(op01SSeparation.get('stages'), s => s.oilTo === op01SCoalescerStabilisation.get('coalescerTag'), 'the stage feeding the coalescer').vesselTag
  const hot = one(op01HotReference.get('streams'), s => s.tag === lp && s.fieldLifePoint === point && s.gasMassFlow_kg_per_s === 0, `the liquid outlet of ${lp} at ${point}`)
  return { streamId: hot.streamId, scale_per_mol_per_s: resolve(v.hotReference, point) / molarFlowOf(hot.massFlow_kg_per_s, hot.moleFraction_mol_per_mol, molarMassesAtPin()) }
}

/** What the envelope samples at `point`: the levels of `volumeId` (the F1 inventory) and the measured booster flows,
 * each with its envelope at the point. */
// spec: model/reference-cases.md#how-every-case-runs
export const rc02EnvelopeSampled = (volumeId: string, point: string): ReadonlyArray<SampledVariable> =>
  envelopeVariables().flatMap((v): SampledVariable[] => {
    const variableId = levelOf(volumeId, v)
    const booster = variableId === undefined ? boosterOf(v, point) : undefined
    return variableId !== undefined ? [{ variableId, envelope: envelopeOf(v, point) }] : booster !== undefined ? [{ ...booster, envelope: envelopeOf(v, point) }] : []
  })

/** One F1 run of a point: its truth summaries, or the refusal or validity event that stopped it. */
export type EnvelopeRun = { readonly fieldLifePoint: string; readonly volumeId: string; readonly summaries: ReadonlyArray<VariableSummary> }
export type EnvelopeOutcome = EnvelopeRun | { readonly fieldLifePoint: string; readonly refused: string }

/** One point's envelope elements: per variable 1 outside its envelope (limits inclusive) at any scan, else 0. Measured:
 * the inventory's levels and the booster flow (the hot reference's volume flow scaled by the network's molar flow on the
 * outlet that feeds the coalescer) where its recycle valve is shut at the point; with the recycle open it is imposed with
 * it (Q7), as every other element, held at its hot-reference value (Q7(a)). Also the receipt's per-point diagnostics. */
// spec: model/reference-cases.md#rc-02-reference-outputs
export const rc02EnvelopeElements = (run: EnvelopeRun): ReadonlyArray<CaseKeyElement> => envelopeVariables().map(v => {
  const point = run.fieldLifePoint
  const at = (error: number, imposed?: true): CaseKeyElement => ({ element: v.tag, fieldLifePoint: point, error, ...(imposed ? { imposed } : {}) })
  const outside = (value: number) => { const env = envelopeOf(v, point); return value < env.low || value > env.high ? 1 : 0 }
  const level = levelOf(run.volumeId, v)
  const booster = level === undefined ? boosterOf(v, point) : undefined
  const summary = level !== undefined ? one(run.summaries, s => 'variableId' in s && s.variableId === level, `summary of ${level}`)
    : booster !== undefined ? one(run.summaries, s => 'streamId' in s && s.streamId === booster.streamId, `summary of ${booster.streamId}`) : undefined
  return summary !== undefined ? at(summary.outsideEnvelope ? 1 : 0) : at(outside(resolve(v.hotReference, point)), true)
})

/** rc02EnvelopeError_count over the points (the count of elements outside); a point refused or halted leaves the key
 * absent with its reason, never a partial count. */
// spec: model/reference-cases.md#rc-02-reference-outputs
export const rc02EnvelopeKey = (outcomes: ReadonlyArray<EnvelopeOutcome>): CaseKeyResult => {
  const key = 'rc02EnvelopeError_count'
  if (outcomes.map(run => run.fieldLifePoint).join() !== rc02Points().join()) throw new Error(`unsupported: the envelope runs at ${rc02Points().join(', ')}`)
  const refused = outcomes.flatMap(run => ('refused' in run ? [`${run.fieldLifePoint}: ${run.refused}`] : []))
  if (refused.length > 0) return { key, status: 'absent', reason: `the F1 run is refused at ${refused.join('; ')}` }
  const elements = outcomes.flatMap(run => rc02EnvelopeElements(run as EnvelopeRun))
  return { key, status: 'measured', value: elements.reduce((sum, e) => sum + e.error, 0), elements }
}
