// RC-01 hot reference, measured headless on the pack kernel (NUM). At F0 (decision D-01) the kernel carries component
// molar flows, mol/s; the mass keys compare their mass view (mass.ts) with op01-hot-reference#streams at the feed's
// point. Every key that needs enthalpy or a solved pressure or temperature is absent, with its reason.
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01RcReferenceOutputs } from '../../blocks/op01-rc-reference-outputs.ts'
import { one } from '../../blocks/reader.ts'
import type { NetworkFlows } from '../network/train/solve.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { absentValue } from '../unsupported.ts'
import type { CaseKeyElement, CaseKeyResult } from './keys.ts'
import { massFlows, type MassFlows } from './mass.ts'

/** The run's boundary stream (the fed port's stream) as a closure-set member. */
export const boundaryStream = '(boundary stream)'

/** A system of op01-hot-reference#systemClosure: its in- and out-streams by op01-hot-reference#streams id. */
export interface ClosureSystem {
  readonly system: string
  readonly in: ReadonlyArray<string>
  readonly out: ReadonlyArray<string>
}

/** The in/out sets as the page lists them (separator gases, free waters, coalescer oil and water, returned scrubber
 * liquids, export gas, 23VG001's drain), named by their hot-reference stream ids. */
// spec: model/hot-reference.md#closure-per-system
export const rc01ClosureSystems: ReadonlyArray<ClosureSystem> = [
  { system: 'separation', in: [boundaryStream, '23VG002-liquid', '23VG003-liquid', '27VG001-liquid'], out: ['20VA001-gas', '20VA002-gas', '20VA003-gas', '20VA001-water', '20VA002-water', '20VA004-oil', '20VA004-water'] },
  { system: 'gas-compression', in: ['20VA001-gas', '20VA002-gas', '20VA003-gas'], out: ['gas-export', '23VG001-liquid', '23VG002-liquid', '23VG003-liquid', '27VG001-liquid'] },
  { system: 's1-train', in: [boundaryStream], out: ['gas-export', '20VA001-water', '20VA002-water', '20VA004-water', '20VA004-oil', '23VG001-liquid'] },
]

/** Where the kernel carries a reference stream it has no outlet of that id for: an outlet stream, an outlet past
 * its recycle taps (`forward`: the outlet less every imposed recycle drawn from it), or a boundary. */
export type Source = { readonly stream: string } | { readonly forward: string } | { readonly boundary: string }

/** Reference streams carried under other ids. At F0 headers, machines and the booster pump pass moles through
 * unchanged (topology.ts); a recycle is drawn at the machine's discharge, so a machine (or pump) carries its scrubber's
 * gas (or the LP liquid), forward + recycle, a header the forward gases entering it, the export gas the boundary. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01CarriedAs: Readonly<Record<string, ReadonlyArray<Source>>> = {
  '20PA001A-suction': [{ stream: '20VA003-liquid' }],
  '20PA001A-discharge': [{ stream: '20VA003-liquid' }],
  'stage-1-to-stage-2': [{ forward: '23VG001-gas' }],
  'stage-2-to-stage-3': [{ forward: '23VG002-gas' }, { stream: '20VA002-gas' }],
  'stage-3-to-export': [{ forward: '23VG003-gas' }, { stream: '20VA001-gas' }],
  '23KA001-discharge': [{ stream: '23VG001-gas' }],
  '23KA002-discharge': [{ stream: '23VG002-gas' }],
  '23KA003-discharge': [{ stream: '23VG003-gas' }],
  '27KA001-discharge': [{ stream: '27VG001-gas' }],
  'gas-export': [{ boundary: 'export-discharge' }],
}

export interface ReferenceStream { readonly streamId: string; readonly massFlow_kg_per_s: number }

/** What the mass keys compare: the kernel's mass view against the reference streams at one point. */
export interface CaseMassView {
  readonly mass: MassFlows
  readonly entryStreamId: string
  readonly fieldLifePoint: string
  readonly reference: ReadonlyArray<ReferenceStream>
  readonly systems: ReadonlyArray<ClosureSystem>
  readonly carriedAs: Readonly<Record<string, ReadonlyArray<Source>>>
  /** The edges the kernel imposed at this point (`NetworkFlows.imposed`): their streams are inputs, drawn from `drawnFrom`. */
  readonly imposed: ReadonlyArray<{ readonly streamId: string; readonly drawnFrom: string }>
}

/** The kernel's mass flow of a reference stream, kg/s. A stream the kernel does not carry is a wiring error: it throws. */
const kernelMass = (view: CaseMassView, id: string): number => {
  if (id === boundaryStream || id === view.entryStreamId) return view.mass.entry
  let total = 0
  for (const source of view.carriedAs[id] ?? [{ stream: id }]) {
    const name = 'stream' in source ? source.stream : 'forward' in source ? source.forward : source.boundary
    const mass = 'boundary' in source ? view.mass.boundaries.get(name) : view.mass.streams.get(name)
    if (mass === undefined) throw new Error(`wiring: the kernel does not carry ${id} (${name})`)
    total += mass
    if ('forward' in source) for (const recycle of view.imposed) if (recycle.drawnFrom === name) total -= kernelMass(view, recycle.streamId)
  }
  return total
}

const measured = (key: string, elements: ReadonlyArray<CaseKeyElement>): CaseKeyResult =>
  ({ key, status: 'measured', value: Math.max(...elements.map(e => e.error)), elements })

/** Per system |mass in − mass out| / mass in on the kernel's mass view; the value is the largest. */
// spec: model/hot-reference.md#closure-per-system
export const massClosureKey = (key: string, view: CaseMassView): CaseKeyResult => {
  const sum = (ids: ReadonlyArray<string>) => ids.reduce((total, id) => total + kernelMass(view, id), 0)
  return measured(key, view.systems.map(system => {
    const inflow = sum(system.in)
    return { element: system.system, fieldLifePoint: view.fieldLifePoint, error: Math.abs(inflow - sum(system.out)) / inflow }
  }))
}

type RateItem = { readonly element: string; readonly fieldLifePoint?: string; readonly denominator_kg_per_s?: number }
/** The denominators the page states where a stream's own rate is not it (CR-34): `<case>.references[mass rate].items[]`. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const statedDenominators = (key: string, point: string): ReadonlyMap<string, number> => {
  const references = op01RcReferenceOutputs.get(key.slice(0, 'rcNN'.length) as 'rc01').references as unknown as ReadonlyArray<{ readonly measuredKey: string; readonly items: ReadonlyArray<RateItem> }>
  const group = one(references, r => r.measuredKey === `op01-s1-gates#${key}`, `op01-rc-reference-outputs mass rates of ${key}`)
  return new Map(group.items.flatMap(i => (i.fieldLifePoint === point && i.denominator_kg_per_s !== undefined ? [[i.element, i.denominator_kg_per_s] as const] : [])))
}

/** Per reference stream |ṁ − ṁ_ref| over ṁ_ref, or over the denominator the page states for the item. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const massRateKey = (key: string, view: CaseMassView, stated = statedDenominators(key, view.fieldLifePoint)): CaseKeyResult => {
  return measured(key, view.reference.map(stream => {
    const denominator = stated.get(stream.streamId) ?? stream.massFlow_kg_per_s
    if (!(denominator > 0)) return absentValue(`op01-rc-reference-outputs#${key} item ${stream.streamId}`, 'denominator_kg_per_s', view.fieldLifePoint)
    const imposed = view.imposed.some(recycle => recycle.streamId === stream.streamId) ? { imposed: true } : {}
    return { element: stream.streamId, fieldLifePoint: view.fieldLifePoint, error: Math.abs(kernelMass(view, stream.streamId) - stream.massFlow_kg_per_s) / denominator, ...imposed }
  }))
}
export interface Feed { readonly streamId: string; readonly fieldLifePoint: string }

/** The view of RC-01 and RC-02 at the feed's point: RC-01's closure systems and carried-as map, which must be the
 * systems of op01-hot-reference#systemClosure there (the recycles stay inside their systems), and the edges the kernel
 * reports it imposed. */
// spec: model/hot-reference.md#closure-per-system
export const caseMassView = (flows: Pick<NetworkFlows, 'streams' | 'boundaries' | 'entry' | 'imposed'>, feed: Feed): CaseMassView => {
  const atPoint = <T extends { fieldLifePoint: string }>(items: ReadonlyArray<T>) => items.filter(item => item.fieldLifePoint === feed.fieldLifePoint)
  const published = atPoint(op01HotReference.get('systemClosure')).map(item => item.system).sort()
  const ours = rc01ClosureSystems.map(system => system.system).sort()
  if (published.join() !== ours.join()) throw new Error(`unsupported: op01-hot-reference#systemClosure at ${feed.fieldLifePoint} has systems ${published.join(', ')}; the case closes ${ours.join(', ')}`)
  const imposed = flows.imposed.map(({ streamId, drawnFrom }) => ({ streamId, drawnFrom }))
  return { mass: massFlows(flows, molarMassesAtPin()), entryStreamId: feed.streamId, fieldLifePoint: feed.fieldLifePoint, reference: atPoint(op01HotReference.get('streams')), systems: rc01ClosureSystems, carriedAs: rc01CarriedAs, imposed }
}

export const energyBalanceAbsent = 'F0 has no energy balance: it holds temperatures at the hot reference of the feed\'s field-life point; the energy balance comes with F1 (plan-RC-03)'
export const temperatureHeld = 'F0 holds temperatures at the hot reference of the feed\'s field-life point; measuring them would measure the input; solved temperatures come with F1 (plan-RC-03)'
export const pressureHeld = 'F0 holds pressures at their loop set points (W-07); measuring them would measure the input; a solved pressure needs F1 and the property table'

/** The five RC-01 keys of op01-s1-gates at F0, in the case receipt's form. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Keys = (view: CaseMassView): ReadonlyArray<CaseKeyResult> => [
  massClosureKey('rc01MassClosureError_fraction', view),
  { key: 'rc01EnergyClosureError_fraction', status: 'absent', reason: energyBalanceAbsent },
  massRateKey('rc01MassRateError_fraction', view),
  { key: 'rc01PressureError_Pa', status: 'absent', reason: pressureHeld },
  { key: 'rc01TemperatureError_K', status: 'absent', reason: temperatureHeld },
]

/** Per system the kernel's mass in and out, kg/s; the zero-reference-flow streams. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Diagnostics = (view: CaseMassView) => {
  const sum = (ids: ReadonlyArray<string>) => ids.reduce((total, id) => total + kernelMass(view, id), 0)
  return {
    entryMass_kg_per_s: view.mass.entry,
    systems: view.systems.map(system => ({ system: system.system, in_kg_per_s: sum(system.in), out_kg_per_s: sum(system.out) })),
    zeroReferenceFlow: view.reference.filter(stream => stream.massFlow_kg_per_s === 0).map(stream => stream.streamId),
  }
}
