// A platform's final elements and safety arming at F2 (PRC/FA, valves lane, xbuild 2026-12-12-s2; interfaces §11–§14).
// The on/off elements a platform models (Silvia: 20XV5001/5002/5003; Carl-Gustaf: each producer's master and wing)
// and Silvia's heater, as the safety node's `FinalElementPort`: a demand arrives at its release scan and moves the
// element by its fail action (on-off-valve.ts) or trips the heater (latched). The process reads an element at the last
// scan instant, held to the next (outputs held, OE E-3): closed means travel 0 there, so the link carries nothing from
// that scan on, and every stroke is a whole number of scans (the guard at construction). A demanded tag the platform
// does not model is the node's to record as logic-only (the Silvia S1 PSD elements at F0, the HIPPS valves). Arming
// binds the transmitters of the platform's armed nodes by their C&E rows' trip keys (injection.ts) where the variable
// is one the platform's truth reads, and wraps its measurement with the injected failures.
import { onOffClosed, onOffCommand, onOffRecord, onOffValveOf, onOffXgl, assertWholeStroke, type OnOffState, type OnOffValve, type OnOffValveRecord } from '../equipment/on-off-valve.ts'
import type { HeaterTrip } from '../equipment/heater.ts'
import { ceRowsOf } from '../logic/ce.ts'
import type { FinalElementRecord, PlatformTemplate } from '../logic/levels.ts'
import { createPlatformSafety, type FinalElementPort, type PlatformSafety, type SafetyArming } from '../logic/safety-node.ts'
import { tripBindingOf, withFailures } from '../measurement/injection.ts'
import { createMeasurement, type Measurement, type TagBinding } from '../measurement/measurement.ts'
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
  readonly keep: () => () => void
}

/** `tag` or a per-well pattern `…-P{nn}…` (op01-cg-wells#producerTagRule) naming `instance`. */
const names = (tag: string, instance: string): boolean => {
  const [head, tail] = tag.split('{nn}')
  return tail === undefined ? tag === instance : instance.startsWith(head!) && instance.endsWith(tail) && /^\d{2}$/.test(instance.slice(head!.length, instance.length - tail.length))
}

/** The on/off elements `valveTags` (and the heater `heaterTag`, Silvia), all open and running at t = 0. */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const createPlatformElements = (valveTags: ReadonlyArray<string>, heaterTag: string | undefined, scanPeriod_s: number): PlatformElements => {
  const valves = new Map<string, OnOffValve>(valveTags.map(tag => [tag, onOffValveOf(tag)]))
  for (const v of valves.values()) assertWholeStroke(v, scanPeriod_s)
  let states = new Map<string, OnOffState>(valveTags.map(tag => [tag, { travelAtCommand: 1, command: 'open', at_s: 0 }]))
  let trip: HeaterTrip = { heaterTag: heaterTag ?? 'none' }, now = 0, shut = new Set<string>()
  const matching = (tag: string) => [...valves.keys()].filter(t => names(tag, t))
  const valveOf = (tag: string) => valves.get(tag) ?? unsupported('a later case', `${tag} is not an on/off element of this platform`)
  const port: FinalElementPort = {
    models: tag => tag === heaterTag || matching(tag).length > 0,
    demand: (tag, action, at_s) => {
      if (tag === heaterTag && action === 'trip') { if (trip.trippedAt_s === undefined) trip = { heaterTag: tag, trippedAt_s: at_s }; return }
      const tags = matching(tag)
      if (action !== 'close' || tags.length === 0) unsupported('a later case', `a ${action} demand on ${tag}`)
      for (const t of tags) if (states.get(t)!.command !== 'closed') states.set(t, onOffCommand(valveOf(t), states.get(t)!, 'de-energise', at_s))
    },
    status: terminal => {
      const tag = terminal.endsWith('.BCL') ? terminal.slice(0, -'.BCL'.length) : unsupported('a later case', `the terminal ${terminal}`)
      return onOffXgl(valveOf(tag), states.get(tag)!, now)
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
    keep: () => { const saved = { states: new Map(states), trip, now, shut: new Set(shut) }; return () => { ({ trip, now } = saved); states = new Map(saved.states); shut = new Set(saved.shut) } },
  }
}

/** A trip key tripBindingOf reads: a vessel trip level or a pressure stack's trip pressure. Other keys (the heater
 * element TSHH, a derived status) are not transmitters this platform samples: the node binds them as it rules. */
const tripKey = /#(?:level|interfaceLevel)Trip(?:Low|High)_m$|#pressureStacks(?:S2)?\[volumeId=[^\]]+\]\.trip(?:High|Low)Pressure_Pa$/
const prefix: Readonly<Record<PlatformTemplate, string>> = { silvia: 'OP01.S.', 'carl-gustaf': 'OP01.CG.' }

/** The armed safety of a platform: its loop tags and its nodes' transmitters bound on one measurement (sampled with
 * `truth` at each scan), the failures on its tags applied, and its nodes compiled (safety-node.ts). `reads(v)`: the
 * volume of a variable id the platform's truth reads (its own F2 volumes, a connection's first cell). */
// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
export const armPlatform = (template: PlatformTemplate, arming: SafetyArming, elements: PlatformElements, loops: ReadonlyArray<TagBinding>, reads: (volumeId: string) => boolean, scanPeriod_s: number): { readonly measurement: Measurement; readonly safety: PlatformSafety } => {
  const rows = arming.nodes.filter(n => n.startsWith(prefix[template])).flatMap(n => ceRowsOf(n))
  const trips = rows.filter(r => r.initiatorType === 'transmitter-trip' && r.limit !== undefined && tripKey.test(r.limit)).map(r => tripBindingOf(r.initiatorTag, r.limit!))
  const bound = trips.filter(b => reads(b.variableId.slice(b.variableId.indexOf('.') + 1)))
  const measurement = withFailures(createMeasurement([...loops, ...bound]), arming.failures.filter(f => f.tag.startsWith(prefix[template])))
  return { measurement, safety: createPlatformSafety(template, arming, elements.port, measurement, scanPeriod_s) }
}
