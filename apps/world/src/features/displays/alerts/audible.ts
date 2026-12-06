import type { Priority } from '../../../core/model/alerts.ts'
import { asksAttention, priorityRank, type AlertRow } from './rows.ts'

// What a Run's alarms sound now, as a main control room's annunciator sounds
// them (NUREG-0700 Rev. 4 §4.2.3, §4.2.6.3, §4.3; NUREG/CR-6684 §4.6.3;
// ISA-18.1 sequences A and R), pure over the alert rows, so every page of a
// browser that shows the Run reaches the same answer:
//
// - Only news sounds: an alert that came in and is not yet acknowledged, asks
//   attention (never a standing alarm or an advisory) and has a declared
//   priority of caution or worse. A notice, and an alert with no declared
//   priority, is silent (R1: nothing derives a priority from its severity).
// - One pattern at a time, the worst priority's, so tones never mask each
//   other (4.2.6.3-7); acknowledging the last sounding alert ends it.
// - An alarm its Pack declares expected after a first-out, inside its window,
//   is silent, as it is steady, never flashing, on every display: the sound
//   follows the flash. Past its window an alarm still standing is news again
//   and sounds. Whether a row is expected is the annunciated sample's word
//   (annunciated.ts); a row the sample has not answered for yet waits for it,
//   up to ANNUNCIATION_WAIT_MS, and then sounds, so a slow or failed read
//   never swallows an alarm.
// - An alarm returned to normal and not yet acknowledged rings back once,
//   with its own short tone (4.2.3-5, 4.2.6.3-4), never over a sounding
//   alarm, and not for an expected one.
//
// An emergency sounds the alarm pattern: the guidance keeps a distinct signal
// for evacuation, which nothing in a Run raises.

export type AlarmTone = 'caution' | 'warning' | 'alarm'

/** What the latest annunciated sample says of an alert row: the occurrence it read (`raisedAt`) and whether it is expected after a first-out now. */
export interface AnnunciatedFact {
  readonly raisedAt: string
  readonly expected: boolean
}

export interface AudibleInput {
  /** The alert rows of the Packs that annunciate audibly, as this page reads them now. */
  readonly rows: ReadonlyArray<AlertRow>
  /** By row key, from the latest annunciated sample; empty before the first. */
  readonly annunciated: ReadonlyMap<string, AnnunciatedFact>
  /** By occurrence (occurrenceKey), when this page first read it, in wall milliseconds. */
  readonly firstSeenMs: ReadonlyMap<string, number>
  readonly nowMs: number
}

export interface Audible {
  /** The pattern due now, null where nothing sounds. */
  readonly tone: AlarmTone | null
  /** How many alerts ask for a sound now. */
  readonly sounding: number
  /** The occurrences still waiting for the annunciated sample's word on them. */
  readonly waiting: ReadonlyArray<string>
}

/** How long an alarm waits for the annunciated sample to say whether it is expected before it sounds regardless. */
export const ANNUNCIATION_WAIT_MS = 2_500

const tones: Readonly<Partial<Record<Priority, AlarmTone>>> = { caution: 'caution', warning: 'warning', alarm: 'alarm', emergency: 'alarm' }

/** One occurrence of an alert: an alarm that clears and comes in again is a new occurrence (4.2.3-6). */
export const occurrenceKey = (row: AlertRow): string => `${row.key}@${row.alert.raisedAt}`

/** Whether the sample's word on a row is about this occurrence of it. */
const factOf = (row: AlertRow, annunciated: ReadonlyMap<string, AnnunciatedFact>): AnnunciatedFact | undefined => {
  const fact = annunciated.get(row.key)
  return fact !== undefined && fact.raisedAt === row.alert.raisedAt ? fact : undefined
}

/** A row that may sound: news of a declared priority of caution or worse, whatever its state. */
const audibleRow = (row: AlertRow): boolean => asksAttention(row) && row.priority !== null && tones[row.priority] !== undefined

export const audible = (input: AudibleInput): Audible => {
  let worst: AlertRow | null = null
  let sounding = 0
  const waiting: string[] = []
  for (const row of input.rows) {
    if (row.state !== 'active-unack' || !audibleRow(row)) continue
    const fact = factOf(row, input.annunciated)
    if (fact?.expected === true) continue
    if (fact === undefined) {
      const seen = input.firstSeenMs.get(occurrenceKey(row)) ?? input.nowMs
      if (input.nowMs - seen < ANNUNCIATION_WAIT_MS) { waiting.push(occurrenceKey(row)); continue }
    }
    sounding += 1
    if (worst === null || priorityRank(row.priority) > priorityRank(worst.priority)) worst = row
  }
  return { tone: worst === null ? null : tones[worst.priority!]!, sounding, waiting }
}

/**
 * The occurrences that returned to normal unacknowledged since `before` (the returned occurrences read last time)
 * and ring back: news of a declared priority, not one the sample calls expected, nor one it has not answered for.
 */
export const ringingBack = (rows: ReadonlyArray<AlertRow>, before: ReadonlySet<string>, annunciated: ReadonlyMap<string, AnnunciatedFact>): ReadonlyArray<string> =>
  rows.flatMap(row => row.state === 'returned-unack' && audibleRow(row) && !before.has(occurrenceKey(row)) && factOf(row, annunciated)?.expected === false ? [occurrenceKey(row)] : [])

/** Every returned, unacknowledged occurrence among the rows: the `before` of the next read. */
export const returnedOccurrences = (rows: ReadonlyArray<AlertRow>): ReadonlySet<string> =>
  new Set(rows.flatMap(row => row.state === 'returned-unack' ? [occurrenceKey(row)] : []))

/**
 * Whether the annunciated sample could still change what a row sounds: a row that could ask for a sound or a ring-back
 * whose occurrence it has not answered for, or calls expected (its window runs out). What makes a page read it: its
 * word that an occurrence is news stands while the occurrence does.
 */
export const mayBeAudible = (rows: ReadonlyArray<AlertRow>, annunciated: ReadonlyMap<string, AnnunciatedFact>): boolean =>
  rows.some(row => row.state !== 'active-ack' && audibleRow(row) && factOf(row, annunciated)?.expected !== false)
