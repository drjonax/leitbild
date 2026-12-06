// A Run page's alarm sound from its alerts (features/displays/alerts/audible.ts): the page passes the alert rows of
// the Packs that annunciate audibly each time its objects change; this keeps when it first read each occurrence,
// reads the annunciated sample (which alarms are expected after a first-out) while its word on anything that may
// sound is still open, looks again when an alarm's wait for that word runs out, and passes what is due to the page's
// sound (alarm-sound.ts).

import { ANNUNCIATION_WAIT_MS, audible, mayBeAudible, occurrenceKey, returnedOccurrences, ringingBack, type AnnunciatedFact } from '../../features/displays/alerts/audible.ts'
import type { AlertRow } from '../../features/displays/alerts/rows.ts'
import { decodeSample, type WireSample } from '../../features/displays/compose/wire.ts'
import type { AlarmSound } from './alarm-sound.ts'

export interface RunAlarmSoundPorts {
  readonly sound: AlarmSound
  /** Reads the annunciated sample every period while `wanted` holds, and passes each answer to `apply`. */
  readonly poll: (config: { readonly wanted: () => boolean; readonly apply: (facts: ReadonlyMap<string, AnnunciatedFact>) => void }) => { readonly stop: () => void }
  readonly now: () => number
  readonly later: (callback: () => void, ms: number) => () => void
}

export interface RunAlarmSound {
  readonly update: (rows: ReadonlyArray<AlertRow>) => void
  readonly rest: (resting: boolean) => void
  readonly stop: () => void
}

export const createRunAlarmSound = (ports: RunAlarmSoundPorts): RunAlarmSound => {
  let rows: ReadonlyArray<AlertRow> = []
  let annunciated: ReadonlyMap<string, AnnunciatedFact> = new Map()
  const firstSeen = new Map<string, number>()
  // The returned occurrences read last time; the first read only learns them, so a page opened on a Run rings back
  // for nothing that returned before it.
  let returned: ReadonlySet<string> | null = null
  let resting = false
  let stopped = false
  let cancelLook: (() => void) | null = null

  const evaluate = (): void => {
    if (stopped) return
    const now = ports.now()
    const live = new Set(rows.map(occurrenceKey))
    for (const key of live) if (!firstSeen.has(key)) firstSeen.set(key, now)
    for (const key of [...firstSeen.keys()]) if (!live.has(key)) firstSeen.delete(key)
    const due = audible({ rows, annunciated, firstSeenMs: firstSeen, nowMs: now })
    const ringBack = returned !== null && ringingBack(rows, returned, annunciated).length > 0
    returned = returnedOccurrences(rows)
    ports.sound.update({ tone: resting ? null : due.tone, ringBack: !resting && ringBack })
    cancelLook?.()
    cancelLook = null
    if (due.waiting.length > 0) {
      const earliest = Math.min(...due.waiting.map(key => firstSeen.get(key)!))
      cancelLook = ports.later(evaluate, Math.max(0, earliest + ANNUNCIATION_WAIT_MS - now))
    }
  }

  const poll = ports.poll({
    wanted: () => !stopped && !resting && mayBeAudible(rows, annunciated),
    apply: facts => { annunciated = facts; evaluate() },
  })

  return {
    update: next => { rows = next; evaluate() },
    rest: next => { resting = next; ports.sound.rest(next); evaluate() },
    stop: () => {
      if (stopped) return
      stopped = true
      cancelLook?.()
      poll.stop()
      ports.sound.stop()
    },
  }
}

/** The annunciated sample's word on each alert row (wire.ts), by row key: the occurrence it read and whether it is expected now. */
export const annunciatedFacts = (wire: WireSample): ReadonlyMap<string, AnnunciatedFact> =>
  new Map(decodeSample(wire).alerts.map(row => [row.key, { raisedAt: row.alert.raisedAt, expected: row.expected !== undefined }]))

/** The display state the annunciated sample is read with: every alert of the Run the page may see, as the dashboard's run frame reads them. */
export const annunciatedSampleState = (at: string): string =>
  JSON.stringify({ title: 'Alarm sound', at: { at, clock: 'wall' }, views: [{ kind: 'alerts', objectIds: 'run', rows: 1 }] })
