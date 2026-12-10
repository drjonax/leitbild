// RC-02 field-life points, measured headless on the pack kernel (NUM): RC-01's mass keys at early, plateau and late,
// one F0 run per point. At early and late the recycle streams are imposed at their hot-reference flows (owner Q7), so
// their elements are marked imposed and the gate runner reports the key. Energy-free keys only, as RC-01.
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import type { NetworkFlows } from '../network/solve.ts'
import type { CaseKeyResult } from './keys.ts'
import { caseMassView, massClosureKey, massRateKey, pressureHeld, propertyTableAbsent, rc01CarriedAs, rc01ClosureSystems, type CaseMassView, type Feed } from './rc01.ts'

/** The case's points: those of op01-hot-reference#systemClosure, in block order. */
// spec: model/reference-cases.md#rc-02-field-life-points
export const rc02Points = (): ReadonlyArray<string> => [...new Set(op01HotReference.get('systemClosure').map(item => item.fieldLifePoint))]

/** One point's view: RC-01's closure systems and carried-as map. The recycles stay inside their systems (the booster's
 * in separation, the machines' in gas compression), so every point closes the same three systems. */
// spec: model/hot-reference.md#closure-per-system
export const rc02MassView = (flows: Pick<NetworkFlows, 'streams' | 'boundaries' | 'entry'>, feed: Feed): CaseMassView =>
  caseMassView(flows, feed, rc01ClosureSystems, rc01CarriedAs)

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
    { key: 'rc02TemperatureError_K', status: 'absent', reason: propertyTableAbsent },
    { key: 'rc02EnvelopeError_count', status: 'absent', reason: 'F0 holds every envelope variable at its set point and has no holdup for levels; measured on the F1 kernel in unit case-RC-02-envelope-F1 (owner Q7)' },
  ]
}
