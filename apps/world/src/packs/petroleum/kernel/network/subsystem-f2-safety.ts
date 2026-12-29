// A platform's final elements and safety arming at F2 (PRC/FA, valves lane, xbuild 2026-12-12-s2; interfaces §11–§14).
// The on/off elements a platform models (Silvia: every shutdown, blowdown and isolation valve the pages give a stroke;
// Carl-Gustaf: 13XV0010 and each producer's
// master and wing, instance tags) and Silvia's heater, as the safety node's `FinalElementPort`: a demand arrives at its release scan, at
// the instant the platform is scanning (`at`), and moves the element by its fail action (on-off-valve.ts) or trips the
// heater (latched); the first demand per tag is kept (SP-05). The process reads an element at the last scan instant,
// held to the next (outputs held, OE E-3): closed means travel 0 there, so the link carries nothing from that scan on,
// and every stroke is a whole number of scans (the guard at construction). `{nn}` is the node's to expand (one
// expansion, SV-04): a pattern, or a tag the platform does not model, is not modelled here and the node refuses it
// unless logic-only (SP-01). Arming: the node's share of the arming is `armingOn`'s alone (SV-01), the transmitters
// bound are `tripBindingsOf` under the part's fidelity (SV-02), on one measurement its loops read too (SV-07).
import type { ValveFault } from './subsystem.ts'
import { onOffCoefficient, onOffCommand, onOffMoving, onOffRecord, onOffStopsShort, onOffTravel, onOffValveOf, onOffXgh, onOffXgl, assertWholeStroke, type FailAction, type OnOffCommand, type OnOffState, type OnOffValve, type OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { HeaterTrip } from '../equipment/heater.ts'
import type { PartFidelity } from '../logic/ce.ts'
import { supervise, supervisedOrder, supervisionAtRest, supervisionReset, type ValveConflict, type ValveSupervision } from '../logic/valve-conflict.ts'
import type { FinalElementRecord, PlatformTemplate } from '../logic/levels.ts'
import { armingOn, createPlatformSafety, tripBindingsOf, type FinalElementPort, type PlatformSafety, type SafetyArming } from '../logic/safety-node.ts'
import { withFailures, type ArmableMeasurement } from '../measurement/injection.ts'
import { createMeasurement, type Measurement, type TagBinding } from '../measurement/measurement.ts'
import { unsupported } from '../unsupported.ts'

/** A platform's modelled final elements, read by its process at the last scan instant. */
export interface PlatformElements {
  readonly port: FinalElementPort
  /** Travel 0 at the last scan instant (held to the next); before any demand a blowdown valve is shut, every other open. */
  readonly closed: (tag: string) => boolean
  /** Travel, and C f(h) in the element's link, at the last scan instant. */
  readonly travel: (tag: string) => number
  readonly coefficient_m2: (tag: string) => number
  /** On its way to where its last order ends; a stuck valve isn't. */
  readonly moving: (tag: string) => boolean
  /** What its two limit switches say; undefined where its row has none (the downhole valves). */
  readonly feedback: (tag: string) => 'open' | 'closed' | 'between' | undefined
  readonly fault: (tag: string) => ValveFault | undefined
  /** The valves' travels for the parts of the process (`joinParts`' `signal`): `travel.<tag>`, held from scan to scan. */
  readonly signal: { readonly has: (tag: string) => boolean; readonly read: (tag: string) => number }
  readonly heaterTrip: () => HeaterTrip
  /** A valve's one fault, or none (`undefined`): stuck, sent to its fail end, or not passing `travel_fraction` while it
   * follows its orders. The last order stands and is followed when the fault goes. */
  readonly fail: (tag: string, fault: ValveFault | undefined, at_s: number, travel_fraction?: number) => void
  readonly failAction: (tag: string) => FailAction | undefined
  /** Open, and one that stands shut in normal running (blowdown, drain): the model has no flow through it. */
  readonly openWithoutFlow: (tag: string) => boolean
  /** The last order to the valve, whatever a fault makes of it. */
  readonly ordered: (tag: string) => OnOffCommand
  /** The valves' conflicts that stand, not yet reset; found once a scan, after its orders (`supervise`). */
  readonly conflicts: (tag: string) => ReadonlyArray<ValveConflict>
  readonly supervise: () => void
  readonly resetConflicts: (tag: string) => void
  readonly isHeater: (tag: string) => boolean
  /** The operator's start or stop of the heater; a trip that stands is the caller's to check. */
  readonly runHeater: (running: boolean, at_s: number) => void
  /** The scan instant the platform is scanning (before its safety nodes release their demands at it). */
  readonly at: (t_s: number) => void
  readonly now: () => number
  readonly valves: () => ReadonlyArray<OnOffValveRecord>
  /** Puts the elements back (step rejection, a read); the node latches and held samples are not in it, so a preserve
   * must not span a scan (SV-10). */
  readonly keep: () => () => void
  /** Saved states (testing only): the travels, the heater and the instant, across a scan. */
  readonly saveState: () => SavedElements
  readonly loadState: (saved: SavedElements) => void
}
export interface SavedElements { readonly states: Map<string, OnOffState>; readonly trip: HeaterTrip; readonly now: number; readonly faulted?: Map<string, 'open' | 'closed'> | undefined; readonly faults?: Map<string, ValveFault> | undefined; readonly supervised?: Map<string, ValveSupervision> | undefined }

/** The on/off elements `valveTags` (and the heater `heaterTag`, Silvia), as in normal running at t = 0: blowdown valves shut, the others open, the heater on. The port answers
 * and takes demands only at the instant the platform is at (`now`); any other instant refuses (SV-03). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createPlatformElements = (valveTags: ReadonlyArray<string>, heaterTag: string | undefined, scanPeriod_s: number): PlatformElements => {
  const valves = new Map<string, OnOffValve>(valveTags.map(tag => [tag, onOffValveOf(tag)]))
  for (const v of valves.values()) assertWholeStroke(v, scanPeriod_s)
  let states = new Map<string, OnOffState>([...valves.values()].map(v => [v.tag, v.normallyShut ? { travelAtCommand: 0, command: 'closed', at_s: 0 } : { travelAtCommand: 1, command: 'open', at_s: 0 }]))
  let trip: HeaterTrip = { heaterTag: heaterTag ?? 'none' }, now = 0
  let faulted = new Map<string, 'open' | 'closed'>() // the standing order of each valve that doesn't follow its orders
  let faults = new Map<string, ValveFault>()
  let supervised = new Map<string, ValveSupervision>([...valves.values()].filter(v => v.limitSwitchOpenTravel_fraction !== undefined && v.limitSwitchClosedTravel_fraction !== undefined).map(v => [v.tag, supervisionAtRest(v.normallyShut ? 'closed' : 'open')]))
  const order = (tag: string, to: 'open' | 'closed', at_s: number) => { const valve = valveOf(tag); states.set(tag, onOffCommand(valve, states.get(tag)!, (valve.failAction === 'fail-open') === (to === 'open') ? 'de-energise' : 'energise', at_s)) }
  const valveOf = (tag: string) => valves.get(tag) ?? unsupported('a later case', `${tag} is not an on/off element of this platform`)
  const travel = (tag: string) => onOffTravel(valveOf(tag), states.get(tag)!, now)
  const atNow = (what: string, t_s: number) => { if (t_s !== now) unsupported('code-logic', `${what} at ${t_s} s while the platform scans at ${now} s`) }
  const port: FinalElementPort = {
    models: tag => tag === heaterTag || valves.has(tag),
    demand: (tag, action, at_s) => {
      atNow(`a ${action} demand on ${tag}`, at_s)
      if (tag === heaterTag) {
        if (action !== 'trip') unsupported('code-logic', `a ${action} demand on the heater ${tag}`)
        if (trip.trippedAt_s === undefined) trip = { heaterTag: tag, trippedAt_s: at_s }
        return
      }
      if (action === 'trip') unsupported('code-logic', `a ${action} demand on the on/off valve ${tag}`)
      const to = action === 'close' ? 'closed' : 'open', watched = supervised.get(tag)
      if (watched !== undefined) supervised.set(tag, supervisedOrder(watched, to, at_s))
      if (faulted.has(tag)) faulted.set(tag, to)
      else if (states.get(valveOf(tag).tag)!.command !== to) order(tag, to, at_s)
    },
    status: (terminal, t_s) => {
      atNow(`the status ${terminal}`, t_s)
      const made = terminal.endsWith('.BCL') ? onOffXgl : terminal.endsWith('.BCH') ? onOffXgh : unsupported('a later case', `the terminal ${terminal}`)
      const tag = terminal.slice(0, -'.BCL'.length)
      return made(valveOf(tag), states.get(tag)!, t_s)
    },
    records: (): ReadonlyArray<FinalElementRecord> => [
      ...[...valves.values()].map(v => { const r = onOffRecord(v, states.get(v.tag)!); return { tag: v.tag, action: r.commanded_s === undefined || r.command === 'held' ? 'none' as const : r.command === 'closed' ? 'close' as const : 'open' as const, element: 'on-off' as const, commanded_s: r.commanded_s, closed_s: r.closed_s, xgl_s: r.xgl_s, ...(r.command === 'open' && r.commanded_s !== undefined ? { opened_s: r.opened_s } : {}) } }),
      ...(heaterTag === undefined ? [] : [{ tag: heaterTag, action: trip.trippedAt_s === undefined ? 'none' as const : 'trip' as const, element: 'heater' as const, commanded_s: trip.trippedAt_s }]),
    ],
  }
  const feedback = (tag: string) => (valveOf(tag).limitSwitchClosedTravel_fraction === undefined ? undefined : port.status(`${tag}.BCL`, now) ? 'closed' as const : port.status(`${tag}.BCH`, now) ? 'open' as const : 'between' as const)
  return {
    port,
    closed: tag => travel(tag) === 0,
    travel,
    coefficient_m2: tag => onOffCoefficient(valveOf(tag), travel(tag)),
    moving: tag => onOffMoving(valveOf(tag), states.get(tag)!, now),
    feedback,
    fault: tag => faults.get(tag),
    signal: { has: tag => tag.startsWith('travel.') && valves.has(tag.slice('travel.'.length)), read: tag => travel(tag.slice('travel.'.length)) },
    heaterTrip: () => (heaterTag === undefined ? unsupported('a later case', 'a heater on this platform') : trip),
    fail: (tag, fault, at_s, travel_fraction) => {
      atNow(`a fault on ${tag}`, at_s)
      const standing = faulted.get(tag) ?? (states.get(valveOf(tag).tag)!.command as 'open' | 'closed')
      if (faulted.has(tag) || faults.has(tag)) { const { within_fraction: _, ...free } = states.get(tag)!; states.set(tag, { ...free, travelAtCommand: travel(tag), at_s }); faults.delete(tag); faulted.delete(tag); order(tag, standing, at_s) }
      if (fault === undefined) return
      faults.set(tag, fault)
      if (fault === 'stops-short') { states.set(tag, onOffStopsShort(valveOf(tag), states.get(tag)!, travel_fraction ?? unsupported('code-logic', `the travel ${tag} stops at`), at_s)); return }
      faulted.set(tag, standing)
      states.set(tag, fault === 'stuck' ? { travelAtCommand: travel(tag), command: 'held', at_s } : onOffCommand(valveOf(tag), states.get(tag)!, 'de-energise', at_s))
    },
    failAction: tag => valves.get(tag)?.failAction,
    openWithoutFlow: tag => valveOf(tag).normallyShut === true && travel(tag) > 0,
    ordered: tag => faulted.get(tag) ?? states.get(tag)!.command,
    conflicts: tag => supervised.get(tag)?.raised ?? [],
    supervise: () => { for (const [tag, s] of supervised) supervised.set(tag, supervise(s, valves.get(tag)!, feedback(tag), now)) },
    resetConflicts: tag => { const s = supervised.get(tag); if (s !== undefined) supervised.set(tag, supervisionReset(s)) },
    isHeater: tag => tag === heaterTag,
    runHeater: (running, at_s) => { atNow('a command to the heater', at_s); trip = running ? { heaterTag: trip.heaterTag } : trip.trippedAt_s === undefined ? { ...trip, trippedAt_s: at_s } : trip },
    at: t_s => { now = t_s },
    now: () => now,
    valves: () => [...valves.values()].map(v => onOffRecord(v, states.get(v.tag)!)),
    saveState: () => ({ states, trip, now, faulted: new Map(faulted), faults: new Map(faults), supervised: new Map(supervised) }),
    // An element the saved state doesn't name keeps its own (a state saved before it was modelled).
    loadState: s => { ({ trip, now } = s); states = new Map([...states, ...s.states]); faulted = new Map(s.faulted ?? []); faults = new Map(s.faults ?? [])
      // A state saved before the conflicts were watched: each valve as at rest at its last order.
      supervised = new Map([...supervised.keys()].map(tag => [tag, s.supervised?.get(tag) ?? supervisionAtRest(faulted.get(tag) ?? (states.get(tag)!.command as 'open' | 'closed'), now)]))
    },
    keep: () => { const saved = { states: new Map(states), trip, now }; return () => { ({ trip, now } = saved); states = new Map(saved.states) } },
  }
}

/** The armed safety of a platform at the elements' instant (t = 0⁺, §13): one measurement, `withFailures` over its loop
 * bindings and the armed nodes' `tripBindingsOf` under `fidelity`, which the part's loops read from here on as well as
 * its nodes (sampled with the live composed truth at each scan); `createPlatformSafety` takes the platform's share of
 * the whole `arming` (`armingOn`) and arms that measurement's failures once. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const armPlatform = (template: PlatformTemplate, arming: SafetyArming, elements: PlatformElements, loops: ReadonlyArray<TagBinding>, fidelity: PartFidelity, scanPeriod_s: number, remote?: ((lbTag: string) => boolean) | undefined, faults: (measurement: Measurement) => Measurement = m => m): { readonly measurement: ArmableMeasurement; readonly safety: PlatformSafety } => {
  const measurement = withFailures(faults(createMeasurement([...loops, ...tripBindingsOf(armingOn(template, arming).nodes, fidelity)])))
  return { measurement, safety: createPlatformSafety(template, arming, { elements: elements.port, measurement, fieldScanPeriod_s: scanPeriod_s, armed_s: elements.now(), fidelity, remote }) }
}
