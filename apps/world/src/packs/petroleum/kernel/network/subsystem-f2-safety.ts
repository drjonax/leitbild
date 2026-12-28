// A platform's final elements and safety arming at F2 (PRC/FA, valves lane, xbuild 2026-12-12-s2; interfaces §11–§14).
// The on/off elements a platform models (Silvia: 20XV5001/5002/5003; Carl-Gustaf: each producer's master and wing,
// instance tags) and Silvia's heater, as the safety node's `FinalElementPort`: a demand arrives at its release scan, at
// the instant the platform is scanning (`at`), and moves the element by its fail action (on-off-valve.ts) or trips the
// heater (latched); the first demand per tag is kept (SP-05). The process reads an element at the last scan instant,
// held to the next (outputs held, OE E-3): closed means travel 0 there, so the link carries nothing from that scan on,
// and every stroke is a whole number of scans (the guard at construction). `{nn}` is the node's to expand (one
// expansion, SV-04): a pattern, or a tag the platform does not model, is not modelled here and the node refuses it
// unless logic-only (SP-01). Arming: the node's share of the arming is `armingOn`'s alone (SV-01), the transmitters
// bound are `tripBindingsOf` under the part's fidelity (SV-02), on one measurement its loops read too (SV-07).
import { onOffClosed, onOffCommand, onOffRecord, onOffValveOf, onOffXgl, assertWholeStroke, type OnOffState, type OnOffValve, type OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { HeaterTrip } from '../equipment/heater.ts'
import type { PartFidelity } from '../logic/ce.ts'
import type { FinalElementRecord, PlatformTemplate } from '../logic/levels.ts'
import { armingOn, createPlatformSafety, tripBindingsOf, type FinalElementPort, type PlatformSafety, type SafetyArming } from '../logic/safety-node.ts'
import { withFailures, type ArmableMeasurement } from '../measurement/injection.ts'
import { createMeasurement, type TagBinding } from '../measurement/measurement.ts'
import { unsupported } from '../unsupported.ts'

/** A platform's modelled final elements, read by its process at the last scan instant. */
export interface PlatformElements {
  readonly port: FinalElementPort
  /** Travel 0 at the last scan instant (held to the next); every element is open before any demand. */
  readonly closed: (tag: string) => boolean
  readonly heaterTrip: () => HeaterTrip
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
export interface SavedElements { readonly states: Map<string, OnOffState>; readonly trip: HeaterTrip; readonly now: number; readonly shut: Set<string> }

/** The on/off elements `valveTags` (and the heater `heaterTag`, Silvia), all open and running at t = 0. The port answers
 * and takes demands only at the instant the platform is at (`now`); any other instant refuses (SV-03). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createPlatformElements = (valveTags: ReadonlyArray<string>, heaterTag: string | undefined, scanPeriod_s: number): PlatformElements => {
  const valves = new Map<string, OnOffValve>(valveTags.map(tag => [tag, onOffValveOf(tag)]))
  for (const v of valves.values()) assertWholeStroke(v, scanPeriod_s)
  let states = new Map<string, OnOffState>(valveTags.map(tag => [tag, { travelAtCommand: 1, command: 'open', at_s: 0 }]))
  let trip: HeaterTrip = { heaterTag: heaterTag ?? 'none' }, now = 0, shut = new Set<string>()
  const valveOf = (tag: string) => valves.get(tag) ?? unsupported('a later case', `${tag} is not an on/off element of this platform`)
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
      if (action !== 'close') unsupported('code-logic', `a ${action} demand on the on/off valve ${tag}`)
      if (states.get(tag)?.command !== 'closed') states.set(tag, onOffCommand(valveOf(tag), states.get(tag)!, 'de-energise', at_s))
    },
    status: (terminal, t_s) => {
      atNow(`the status ${terminal}`, t_s)
      const tag = terminal.endsWith('.BCL') ? terminal.slice(0, -'.BCL'.length) : unsupported('a later case', `the terminal ${terminal}`)
      return onOffXgl(valveOf(tag), states.get(tag)!, t_s)
    },
    records: (): ReadonlyArray<FinalElementRecord> => [
      ...[...valves.values()].map(v => { const r = onOffRecord(v, states.get(v.tag)!); return { tag: v.tag, action: r.command === 'closed' ? 'close' as const : 'none' as const, element: 'on-off' as const, commanded_s: r.commanded_s, closed_s: r.closed_s, xgl_s: r.xgl_s } }),
      ...(heaterTag === undefined ? [] : [{ tag: heaterTag, action: trip.trippedAt_s === undefined ? 'none' as const : 'trip' as const, element: 'heater' as const, commanded_s: trip.trippedAt_s }]),
    ],
  }
  return {
    port,
    closed: tag => shut.has(tag),
    heaterTrip: () => (heaterTag === undefined ? unsupported('a later case', 'a heater on this platform') : trip),
    at: t_s => { now = t_s; shut = new Set([...valves.values()].filter(v => onOffClosed(v, states.get(v.tag)!, t_s)).map(v => v.tag)) },
    now: () => now,
    valves: () => [...valves.values()].map(v => onOffRecord(v, states.get(v.tag)!)),
    saveState: () => ({ states, trip, now, shut }),
    loadState: s => { ({ states, trip, now, shut } = s) },
    keep: () => { const saved = { states: new Map(states), trip, now, shut: new Set(shut) }; return () => { ({ trip, now } = saved); states = new Map(saved.states); shut = new Set(saved.shut) } },
  }
}

/** The armed safety of a platform at the elements' instant (t = 0⁺, §13): one measurement, `withFailures` over its loop
 * bindings and the armed nodes' `tripBindingsOf` under `fidelity`, which the part's loops read from here on as well as
 * its nodes (sampled with the live composed truth at each scan); `createPlatformSafety` takes the platform's share of
 * the whole `arming` (`armingOn`) and arms that measurement's failures once. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const armPlatform = (template: PlatformTemplate, arming: SafetyArming, elements: PlatformElements, loops: ReadonlyArray<TagBinding>, fidelity: PartFidelity, scanPeriod_s: number): { readonly measurement: ArmableMeasurement; readonly safety: PlatformSafety } => {
  const measurement = withFailures(createMeasurement([...loops, ...tripBindingsOf(armingOn(template, arming).nodes, fidelity)]))
  return { measurement, safety: createPlatformSafety(template, arming, { elements: elements.port, measurement, fieldScanPeriod_s: scanPeriod_s, armed_s: elements.now(), fidelity }) }
}
