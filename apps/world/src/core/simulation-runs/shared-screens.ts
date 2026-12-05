import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTERNAL_RUN_ID_PATTERN, SHARED_SCREENS_SENTENCES } from '../external-screens.ts'

// The reserved Workspace's policy (packages/contracts RESERVED_WORKSPACE). Other sites show its `run-ext-…` Runs on
// their screens. Every screen gets its Run: there is no cap on how many are loaded or how many one address starts.
// What is bounded here is time and disk: how long a Run plays with none of its screens in sight, and how long one is
// kept unwatched (or less, when a new one needs its storage). Runs there play in real time only.

export interface SharedScreensPolicy {
  /** An external Run whose snapshot is older than this is deleted by the sweep. A new Run that does not fit the
   *  storage budget deletes unwatched ones before then, least recently written first (registry `withRoomFor`). */
  readonly unwatchedLifetimeMs: number
  /** How long a loaded external Run plays with none of its screens in sight before its clock holds (registry `watching`). */
  readonly unwatchedHoldDelayMs: number
  /** How often the sweep runs. */
  readonly sweepEveryMs: number
}

// Loaded Runs share the World service's memory (MemoryMax, 2 GB) with every Workspace: measured on production
// 2026-12-01, the service took 127 MB idle, 656 MB with one demo Run and 781 MB with two (about 125 MB a further Run).
export const SHARED_SCREENS: SharedScreensPolicy = Object.freeze({
  // A playing Run's history grows by about 0.1-0.2 GB an hour; a Workspace holds 2 GB (LEITBILD_WORKSPACE_MAX_BYTES).
  unwatchedLifetimeMs: 6 * 60 * 60_000,
  // Each playing demo Run's step holds World's one thread 72-127 ms a second, so a Run nobody looks at holds its clock.
  // The few seconds let a reloading screen or a page that briefly rests keep the Run playing without a hold between.
  unwatchedHoldDelayMs: 5_000,
  sweepEveryMs: 15 * 60_000,
})

export const isExternalRunId = (id: string): boolean => EXTERNAL_RUN_ID_PATTERN.test(id)

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })

/** Background execution or maximum pace asked of a shared-screens Run: the sentence a screen shows instead. */
export const sharedScreensRealtimeOnly = () => refusal('shared_screens_refused', SHARED_SCREENS_SENTENCES.realtimeOnly)
/** A screen asked for a Run under a name that already holds a Run of another Scenario: that Run is never replaced. */
export const sharedScreensOtherScenario = () => refusal('shared_screens_other_scenario', SHARED_SCREENS_SENTENCES.otherScenario)

/** The HTTP status of a refusal above, or null for any other error. */
export const sharedScreensStatus = (error: unknown): number | null => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'shared_screens_refused' ? 403 : code === 'shared_screens_other_scenario' ? 409 : null
}

/**
 * When a stored external Run was last written: its snapshot (flushed while it
 * plays), else its manifest, else its directory.
 */
export const lastWrittenMs = async (runDirectory: string): Promise<number> => {
  for (const path of [join(runDirectory, 'snapshot.json'), join(runDirectory, 'manifest.json'), runDirectory]) {
    try { return (await stat(path)).mtimeMs } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return 0
}
