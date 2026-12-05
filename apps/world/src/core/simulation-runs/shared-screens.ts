import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTERNAL_RUN_ID_PATTERN, SHARED_SCREENS_SENTENCES } from '../external-screens.ts'
import type { SimulationRunId } from '../model/index.ts'

// The reserved Workspace's limits (packages/contracts RESERVED_WORKSPACE).
// Other sites show its `run-ext-…` Runs on their screens; anyone may open
// such a screen, so the Runs it holds are bounded here: how many are loaded
// at once, how many one address may start in an hour, and how long one is
// kept unwatched (or less, when a new one needs its storage). Runs there play in real time only.

export interface SharedScreensPolicy {
  /** The most external Runs loaded at once; at the limit, unwatched ones are closed first, least recently watched first. */
  readonly maxLoadedRuns: number
  /** The most Runs one client address may create or recreate in `creationWindowMs`. */
  readonly maxCreationsPerAddress: number
  readonly creationWindowMs: number
  /** An external Run whose snapshot is older than this is deleted by the sweep. A new Run that does not fit the
   *  storage budget deletes unwatched ones before then, least recently written first (registry `withRoomFor`). */
  readonly unwatchedLifetimeMs: number
  /** How long a loaded external Run plays with none of its screens in sight before its clock holds (registry `watching`). */
  readonly unwatchedHoldDelayMs: number
  /** How often the sweep runs. */
  readonly sweepEveryMs: number
}

/** A positive whole number from the environment, else the fallback (unset, empty or anything else). */
export const positiveIntegerFrom = (value: string | undefined, fallback: number): number => {
  const parsed = value === undefined || value.trim() === '' ? Number.NaN : Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

// Demonstrations on other sites (Synergon) open, reopen and restart screens from one address many times an hour, and
// several browsers watch their own Runs at once, so both limits are generous. Each can be set on the server without a
// release (world.env): LEITBILD_SHARED_SCREENS_MAX_LOADED_RUNS and LEITBILD_SHARED_SCREENS_CREATIONS_PER_HOUR.
// Loaded Runs share the World service's memory (MemoryMax, 2 GB) with every Workspace: measured on production
// 2026-12-01, the service took 127 MB idle, 656 MB with one demo Run and 781 MB with two (about 125 MB a further Run).
// Raise the first only after reading the service's memory with that many Runs playing.
export const SHARED_SCREENS: SharedScreensPolicy = Object.freeze({
  maxLoadedRuns: positiveIntegerFrom(process.env.LEITBILD_SHARED_SCREENS_MAX_LOADED_RUNS, 10),
  maxCreationsPerAddress: positiveIntegerFrom(process.env.LEITBILD_SHARED_SCREENS_CREATIONS_PER_HOUR, 300),
  creationWindowMs: 60 * 60_000,
  // A playing Run's history grows by about 0.1-0.2 GB an hour; a Workspace holds 2 GB (LEITBILD_WORKSPACE_MAX_BYTES).
  unwatchedLifetimeMs: 6 * 60 * 60_000,
  // Each playing demo Run's step holds World's one thread 72-127 ms a second, so a Run nobody looks at holds its clock.
  // The few seconds let a reloading screen or a page that briefly rests keep the Run playing without a hold between.
  unwatchedHoldDelayMs: 5_000,
  sweepEveryMs: 15 * 60_000,
})

export const isExternalRunId = (id: string): boolean => EXTERNAL_RUN_ID_PATTERN.test(id)

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })

/** Every loaded external Run is watched: the sentence a screen shows instead. */
export const sharedScreensFull = () => refusal('shared_screens_full', SHARED_SCREENS_SENTENCES.full)
export const sharedScreensRateLimited = () => refusal('shared_screens_rate_limited', SHARED_SCREENS_SENTENCES.rateLimited)
export const sharedScreensRealtimeOnly = () => refusal('shared_screens_refused', SHARED_SCREENS_SENTENCES.realtimeOnly)

/** The HTTP status of a refusal above, or null for any other error. */
export const sharedScreensStatus = (error: unknown): number | null => {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'shared_screens_full' ? 503 : code === 'shared_screens_rate_limited' ? 429 : code === 'shared_screens_refused' ? 403 : null
}

export interface LoadedExternalRun {
  readonly id: SimulationRunId
  readonly leases: number
  /** A tick of the last realtime lease taken or given back; 0 for a Run never watched. */
  readonly lastWatched: number
}

/** The loaded Runs that may be closed to make room: unleased ones only, least recently watched first. */
export const evictionOrder = (runs: ReadonlyArray<LoadedExternalRun>): ReadonlyArray<SimulationRunId> =>
  runs.filter(run => run.leases === 0).sort((left, right) => left.lastWatched - right.lastWatched || left.id.localeCompare(right.id)).map(run => run.id)

/** At most `limit` takes per key in any `windowMs`; a refused take is not counted. */
export const createSlidingLimiter = (config: { readonly limit: number; readonly windowMs: number; readonly now?: () => number }) => {
  const now = config.now ?? Date.now
  const takes = new Map<string, number[]>()
  return {
    take: (key: string): boolean => {
      const at = now()
      const recent = (takes.get(key) ?? []).filter(time => at - time < config.windowMs)
      if (recent.length >= config.limit) { takes.set(key, recent); return false }
      recent.push(at)
      takes.set(key, recent)
      // Keys with no recent take are forgotten, so the map stays as small as the hour's callers.
      for (const [other, times] of takes) if (times.every(time => at - time >= config.windowMs)) takes.delete(other)
      return true
    },
  }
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
