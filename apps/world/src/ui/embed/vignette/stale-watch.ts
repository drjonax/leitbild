// When a vignette's footer turns FROZEN because its samples stopped (W8.1).
// Staleness is judged on the wall clock (sampleStale), so it must show while no
// sample arrives. The vignette's wall time steps on a quarter-second grid from
// its mount, which freezes the display within 5.25 s of its last sample; it
// wakes only at the step where the current sample turns stale, not at every
// step, and not while the vignette is unseen.
import { STALE_AFTER_MS, type ScheduleTimer, type VignetteSnapshot } from './vignette-client.ts'

export const STALE_STEP_MS = 250

/**
 * The step of the vignette's wall time (quarter seconds from `origin`, its
 * mount) at which `snapshot` turns stale; null where time alone never makes it
 * stale (it is not live, it is stale already by a failed sample, or it has no
 * answered sample).
 */
export const staleAt = (snapshot: VignetteSnapshot, origin: number): number | null => {
  if (snapshot.phase !== 'live' || snapshot.sampleError !== null || snapshot.lastSampleWallMs === undefined) return null
  return origin + Math.max(1, Math.floor((snapshot.lastSampleWallMs + STALE_AFTER_MS - origin) / STALE_STEP_MS) + 1) * STALE_STEP_MS
}

export interface StaleWatch {
  /** The sample the vignette now shows. */
  readonly shows: (snapshot: VignetteSnapshot) => void
  /** Seen, its wall time is now; unseen, it wakes for nothing. */
  readonly setSeen: (seen: boolean) => void
  readonly stop: () => void
}

/** Keeps the vignette's wall time (`wall`) where its footer's staleness needs it, from its mount on. */
export const createStaleWatch = (config: {
  readonly now: () => number
  readonly schedule: ScheduleTimer
  readonly wall: (wallNowMs: number) => void
}): StaleWatch => {
  const origin = config.now()
  let seen = true
  let shown: VignetteSnapshot | null = null
  let cancel: (() => void) | null = null
  const arm = (): void => {
    cancel?.()
    cancel = null
    if (!seen || shown === null) return
    const at = staleAt(shown, origin)
    if (at === null) return
    const now = config.now()
    // Its step has passed while it was seen: the wall time stepped past it then.
    if (at <= now) { config.wall(now); return }
    // A timer may fire a little early, or the clock read a little low then: the wall time reaches the step regardless,
    // as nothing would wake the vignette again to catch it.
    cancel = config.schedule(() => { cancel = null; config.wall(Math.max(config.now(), at)) }, at - now)
  }
  return {
    shows: snapshot => { shown = snapshot; arm() },
    setSeen: next => {
      seen = next
      if (next) config.wall(config.now())
      arm()
    },
    stop: () => { cancel?.(); cancel = null },
  }
}
