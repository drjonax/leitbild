import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTERNAL_RUN_ID_PATTERN } from '../external-screens.ts'
import type { SimulationRunId } from '../model/index.ts'

// The reserved Workspace's limits (packages/contracts RESERVED_WORKSPACE).
// Other sites show its `run-ext-…` Runs on their screens; anyone may open
// such a screen, so the Runs it holds are bounded here: how many are loaded
// at once, how many one address may start in an hour, and how long one is
// kept unwatched. Runs there play in real time only.

export interface SharedScreensPolicy {
  /** The most external Runs loaded at once; at the limit, unwatched ones are closed first, least recently watched first. */
  readonly maxLoadedRuns: number
  /** The most Runs one client address may create or recreate in `creationWindowMs`. */
  readonly maxCreationsPerAddress: number
  readonly creationWindowMs: number
  /** An external Run whose snapshot is older than this is deleted by the sweep. */
  readonly unwatchedLifetimeMs: number
  /** How often the sweep runs. */
  readonly sweepEveryMs: number
}

export const SHARED_SCREENS: SharedScreensPolicy = Object.freeze({
  maxLoadedRuns: 6,
  maxCreationsPerAddress: 30,
  creationWindowMs: 60 * 60_000,
  unwatchedLifetimeMs: 24 * 60 * 60_000,
  sweepEveryMs: 60 * 60_000,
})

export const isExternalRunId = (id: string): boolean => EXTERNAL_RUN_ID_PATTERN.test(id)

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })

/** Every loaded external Run is watched: the sentence a screen shows instead. */
export const sharedScreensFull = () => refusal('shared_screens_full', 'All shared screens are in use. Try again in a minute.')
export const sharedScreensRateLimited = () => refusal('shared_screens_rate_limited', 'Too many new shared screens from this address. Try again later.')
export const sharedScreensRealtimeOnly = () => refusal('shared_screens_refused', 'Shared screens play in real time only: background execution and maximum pace are not available in this Workspace.')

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
