// RC-01 hot reference, measured headless on the pack kernel (NUM). At F0 (decision D-01) the kernel carries component
// molar flows, mol/s; the mass keys compare their mass view (mass.ts) with op01-hot-reference#streams at the feed's
// point. Every key that needs enthalpy or a solved pressure or temperature is absent, with its reason.
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import type { NetworkFlows } from '../network/solve.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import type { CaseKeyElement, CaseKeyResult } from './keys.ts'
import { massFlows, type MassFlows } from './mass.ts'

/** The run's boundary stream (the fed port's stream) as a closure-set member. */
export const boundaryStream = '(boundary stream)'

/** A system of op01-hot-reference#systemClosure: its in- and out-streams by op01-hot-reference#streams id.
 * `holdsStreams` is false for the whole train, which never gives a zero-flow stream its denominator. */
export interface ClosureSystem {
  readonly system: string
  readonly holdsStreams: boolean
  readonly in: ReadonlyArray<string>
  readonly out: ReadonlyArray<string>
}

/** The in/out sets as the page lists them (separator gases, free waters, coalescer oil and water, returned scrubber
 * liquids, export gas, 23VG001's drain), named by their hot-reference stream ids. */
// spec: model/hot-reference.md#closure-per-system
export const rc01ClosureSystems: ReadonlyArray<ClosureSystem> = [
  { system: 'separation', holdsStreams: true, in: [boundaryStream, '23VG002-liquid', '23VG003-liquid', '27VG001-liquid'], out: ['20VA001-gas', '20VA002-gas', '20VA003-gas', '20VA001-water', '20VA002-water', '20VA004-oil', '20VA004-water'] },
  { system: 'gas-compression', holdsStreams: true, in: ['20VA001-gas', '20VA002-gas', '20VA003-gas'], out: ['gas-export', '23VG001-liquid', '23VG002-liquid', '23VG003-liquid', '27VG001-liquid'] },
  { system: 's1-train', holdsStreams: false, in: [boundaryStream], out: ['gas-export', '20VA001-water', '20VA002-water', '20VA004-water', '20VA004-oil', '23VG001-liquid'] },
]

/** Where the kernel carries a reference stream it has no outlet of that id for: an outlet stream or a boundary. */
export type Source = { readonly stream: string } | { readonly boundary: string }

/** Reference streams carried under other ids. At F0 headers, machines and the booster pump pass moles through
 * unchanged (topology.ts) and every recycle valve is shut (assertRecyclesShut), so a machine discharge is its
 * scrubber's gas, a header the sum of the gases entering it, and the export gas the export-discharge boundary. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01CarriedAs: Readonly<Record<string, ReadonlyArray<Source>>> = {
  '20PA001A-suction': [{ stream: '20VA003-liquid' }],
  '20PA001A-discharge': [{ stream: '20VA003-liquid' }],
  'stage-1-to-stage-2': [{ stream: '23VG001-gas' }],
  'stage-2-to-stage-3': [{ stream: '23VG002-gas' }, { stream: '20VA002-gas' }],
  'stage-3-to-export': [{ stream: '23VG003-gas' }, { stream: '20VA001-gas' }],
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
}

/** The kernel's mass flow of a reference stream, kg/s; undefined when the kernel does not carry it. */
const kernelMass = (view: CaseMassView, id: string): number | undefined => {
  if (id === boundaryStream || id === view.entryStreamId) return view.mass.entry
  let total = 0
  for (const source of view.carriedAs[id] ?? [{ stream: id }]) {
    const mass = 'stream' in source ? view.mass.streams.get(source.stream) : view.mass.boundaries.get(source.boundary)
    if (mass === undefined) return undefined
    total += mass
  }
  return total
}

const referenceMass = (view: CaseMassView, id: string): number => {
  const streamId = id === boundaryStream ? view.entryStreamId : id
  const found = view.reference.filter(stream => stream.streamId === streamId)
  if (found.length !== 1) throw new Error(`unsupported: ${found.length} op01-hot-reference#streams elements ${streamId} at ${view.fieldLifePoint}`)
  return found[0]!.massFlow_kg_per_s
}

const notCarried = (view: CaseMassView, ids: ReadonlyArray<string>): string[] => [...new Set(ids.filter(id => kernelMass(view, id) === undefined))]

const measured = (key: string, elements: ReadonlyArray<CaseKeyElement>): CaseKeyResult =>
  ({ key, status: 'measured', value: Math.max(...elements.map(e => e.error)), elements })

/** Per system |mass in − mass out| / mass in on the kernel's mass view; the value is the largest. */
// spec: model/hot-reference.md#closure-per-system
export const massClosureKey = (key: string, view: CaseMassView): CaseKeyResult => {
  const missing = notCarried(view, view.systems.flatMap(system => [...system.in, ...system.out]))
  if (missing.length > 0) return { key, status: 'absent', reason: `the kernel does not carry closure streams ${missing.join(', ')}` }
  const sum = (ids: ReadonlyArray<string>) => ids.reduce((total, id) => total + kernelMass(view, id)!, 0)
  return measured(key, view.systems.map(system => {
    const inflow = sum(system.in)
    return { element: system.system, fieldLifePoint: view.fieldLifePoint, error: Math.abs(inflow - sum(system.out)) / inflow }
  }))
}

/** A zero-reference stream's denominator: the reference mass in of the one stream-holding system it leaves. */
const zeroFlowDenominator = (view: CaseMassView, id: string): number => {
  const holders = view.systems.filter(system => system.holdsStreams && system.out.includes(id))
  if (holders.length !== 1) throw new Error(`unsupported: zero-flow stream ${id} leaves ${holders.length} stream-holding closure systems`)
  return holders[0]!.in.reduce((total, member) => total + referenceMass(view, member), 0)
}

/** Per reference stream |ṁ − ṁ_ref| / ṁ_ref, over the holding system's mass in at zero reference flow. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const massRateKey = (key: string, view: CaseMassView): CaseKeyResult => {
  const missing = notCarried(view, view.reference.map(stream => stream.streamId))
  if (missing.length > 0) return { key, status: 'absent', reason: `the kernel does not carry reference streams ${missing.join(', ')}` }
  return measured(key, view.reference.map(stream => {
    const denominator = stream.massFlow_kg_per_s === 0 ? zeroFlowDenominator(view, stream.streamId) : stream.massFlow_kg_per_s
    return { element: stream.streamId, fieldLifePoint: view.fieldLifePoint, error: Math.abs(kernelMass(view, stream.streamId)! - stream.massFlow_kg_per_s) / denominator }
  }))
}
export interface Feed { readonly streamId: string; readonly fieldLifePoint: string }

/** RC-01's view at the feed's point; the closure systems must be those of op01-hot-reference#systemClosure there. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01MassView = (flows: Pick<NetworkFlows, 'streams' | 'boundaries' | 'entry'>, feed: Feed): CaseMassView => {
  const atPoint = <T extends { fieldLifePoint: string }>(items: ReadonlyArray<T>) => items.filter(item => item.fieldLifePoint === feed.fieldLifePoint)
  const published = atPoint(op01HotReference.get('systemClosure')).map(item => item.system).sort()
  const ours = rc01ClosureSystems.map(system => system.system).sort()
  if (published.join() !== ours.join()) throw new Error(`unsupported: op01-hot-reference#systemClosure at ${feed.fieldLifePoint} has systems ${published.join(', ')}; RC-01 closes ${ours.join(', ')}`)
  return { mass: massFlows(flows, molarMassesAtPin()), entryStreamId: feed.streamId, fieldLifePoint: feed.fieldLifePoint, reference: atPoint(op01HotReference.get('streams')), systems: rc01ClosureSystems, carriedAs: rc01CarriedAs }
}

const propertyTableAbsent = 'property table absent (op01-property-method#propertyTableReceipt)'

/** The five RC-01 keys of op01-s1-gates at F0, in the case receipt's form. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Keys = (view: CaseMassView): ReadonlyArray<CaseKeyResult> => [
  massClosureKey('rc01MassClosureError_fraction', view),
  { key: 'rc01EnergyClosureError_fraction', status: 'absent', reason: propertyTableAbsent },
  massRateKey('rc01MassRateError_fraction', view),
  { key: 'rc01PressureError_Pa', status: 'absent', reason: 'F0 holds pressures at their loop set points (W-07); measuring them would measure the input; a solved pressure needs F1 and the property table' },
  { key: 'rc01TemperatureError_K', status: 'absent', reason: propertyTableAbsent },
]

/** Per system the kernel's mass in and out, kg/s; the reference streams read through carriedAs; zero-flow streams. */
// spec: model/reference-cases.md#rc-01-hot-reference
export const rc01Diagnostics = (view: CaseMassView) => {
  const sum = (ids: ReadonlyArray<string>) => ids.reduce((total, id) => total + (kernelMass(view, id) ?? Number.NaN), 0)
  return {
    entryMass_kg_per_s: view.mass.entry,
    systems: view.systems.map(system => ({ system: system.system, in_kg_per_s: sum(system.in), out_kg_per_s: sum(system.out) })),
    carriedAs: view.reference.filter(stream => stream.streamId in view.carriedAs).map(stream => stream.streamId),
    zeroReferenceFlow: view.reference.filter(stream => stream.massFlow_kg_per_s === 0).map(stream => stream.streamId),
  }
}
