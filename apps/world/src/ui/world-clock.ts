import type { IsoTimestamp, SimulationClockState } from '../core/model/index.ts'
import { browserSampleTimers, type SampleGrid, type SampleTimers } from './sample-grid.ts'
import { simulationTimeAt } from './simulation-clock.ts'
import type { RunExecutionState } from './types.ts'

/**
 * The clock an execution read gives the view. At maximum pace the Run clock
 * moves in exact slices that publish no clock event each, so the view holds
 * each read's time, paused, until the next read; when a maximum-pace execution
 * stops, the Run publishes the clock it stopped at. At realtime pace the Run's
 * clock events alone carry the view's clock.
 */
export const executionClockReading = (
  execution: Pick<RunExecutionState, 'pace' | 'currentSimulationTime' | 'updatedAt'>,
): SimulationClockState | undefined =>
  execution.pace === 'maximum'
    ? { currentTime: execution.currentSimulationTime as IsoTimestamp, paused: true, updatedAt: execution.updatedAt as IsoTimestamp }
    : undefined

/** An execution read as it was asked for: which Run clock the view held, and the read's place among the reads. */
export interface ClockReadTicket {
  readonly generation: number
  readonly serial: number
}

/**
 * The order of the view's clock readings, kept by the Run's own sequence of
 * clocks rather than by wall time. A clock the Run publishes (a joined
 * snapshot, a ready message, a clock event, a perspective) always applies,
 * rewinds such as a reset or a restore included, and supersedes every
 * execution read still in flight. An execution read's clock applies only when
 * no published clock arrived after it was asked for and no later read applied
 * first. So a late poll answer can never roll back a newer clock, such as the
 * one a maximum-pace execution publishes where it stops.
 */
export interface WorldClockOrder {
  /** A clock the Run published; returns it to apply. */
  readonly published: (clock: SimulationClockState | undefined) => SimulationClockState | undefined
  /** An execution read is about to be asked for. */
  readonly readAsked: () => ClockReadTicket
  /** Whether that read's clock still applies; once it does, no earlier-asked read applies any more. */
  readonly readApplies: (ticket: ClockReadTicket) => boolean
}

export const createWorldClockOrder = (): WorldClockOrder => {
  let generation = 0
  let asked = 0
  let applied = 0
  return {
    published: clock => {
      generation += 1
      return clock
    },
    readAsked: () => {
      asked += 1
      return { generation, serial: asked }
    },
    readApplies: ticket => {
      if (ticket.generation !== generation || ticket.serial <= applied) return false
      applied = ticket.serial
      return true
    },
  }
}

/**
 * The World view's clock: the Run's simulated time of day, which is the
 * scenario's start time plus the Run time. It reads the one Run clock the view
 * already holds; between clock updates it advances with wall time while the
 * Run plays and stands still while it is paused. Like every simulation clock
 * surface, the Host's Run controls included, it shows labelled UTC.
 */
export interface WorldClockView {
  /** e.g. "14:32:05 UTC" */
  readonly time: string
  /** The Run is paused, not merely stepping at maximum pace. */
  readonly paused: boolean
  /** The simulated date and time, e.g. "2026-09-03 14:32:05 UTC", for a tooltip. */
  readonly dateTime: string
}

export interface WorldClockInput {
  readonly clock: SimulationClockState | undefined
  /**
   * The Run's last execution read, if any. While it plays at maximum pace the
   * view holds a paused clock reading that steps with each read; that Run is
   * not paused.
   */
  readonly execution: Pick<RunExecutionState, 'playback' | 'pace'> | null
}

export const worldClockView = (input: WorldClockInput, wallTimeMs: number): WorldClockView | null => {
  const at = simulationTimeAt(input.clock, wallTimeMs)
  if (input.clock === undefined || at === undefined) return null
  const time = `${at.slice(11, 19)} UTC`
  return {
    time,
    paused: input.clock.paused && !(input.execution?.playback === 'playing' && input.execution.pace === 'maximum'),
    dateTime: `${at.slice(0, 10)} ${time}`,
  }
}

/** The status line reads the wall clock on a grid of this period, laid from when it mounted. */
export const WORLD_CLOCK_SAMPLE_MS = 250

/**
 * The wall time the World clock is shown at. It is the latest sample of the
 * status line's grid at which its screen was in sight, or the mount instant
 * before the first: out of sight the reading stands, and back in sight it
 * moves on at the next sample. A sample at the instant the screen goes out of
 * sight or back is taken before that change.
 */
export interface WorldClockSampler {
  readonly readingAt: (nowMs: number) => number
  readonly setPaused: (paused: boolean, nowMs: number) => void
  /**
   * The first sample after `nowMs` at which the shown time changes: the next
   * second of a playing Run's clock. Undefined while it cannot change by
   * itself: no clock, a paused clock (a paused Run, or a Run stepping at
   * maximum pace, whose reading moves with each execution read), or a screen
   * out of sight.
   */
  readonly nextChangeAfter: (clock: SimulationClockState | undefined, nowMs: number) => number | undefined
}

export const createWorldClockSampler = (grid: SampleGrid): WorldClockSampler => {
  let held = grid.originMs
  let inSight = true
  let since = held
  const readingAt = (nowMs: number): number => {
    if (!inSight) return held
    const sample = grid.latestAt(nowMs)
    return sample > since ? sample : held
  }
  return {
    readingAt,
    setPaused: (paused, nowMs) => {
      if (paused === !inSight) return
      held = readingAt(nowMs)
      inSight = !paused
      since = nowMs
    },
    nextChangeAfter: (clock, nowMs) => {
      if (!inSight || clock === undefined || clock.paused) return undefined
      const current = Date.parse(clock.currentTime)
      const updated = Date.parse(clock.updatedAt)
      if (!Number.isFinite(current) || !Number.isFinite(updated)) throw new Error('The Run clock reading has no valid time')
      const shownMs = current + Math.max(0, readingAt(nowMs) - updated)
      const nextSecondMs = (Math.floor(shownMs / 1000) + 1) * 1000
      return Math.max(grid.nextAfter(nowMs), grid.firstFrom(updated + nextSecondMs - current))
    },
  }
}

/**
 * Wakes the status line once, at the sample at which the time it shows next
 * changes. Returns the cancel, or undefined while the time cannot change by
 * itself; the line asks again after each wake and each change of its clock or
 * of its screen's sight.
 */
export const wakeWorldClockAtChange = (
  sampler: WorldClockSampler,
  clock: SimulationClockState | undefined,
  paused: boolean,
  wake: () => void,
  timers: SampleTimers = browserSampleTimers,
): (() => void) | undefined => {
  const now = timers.now()
  sampler.setPaused(paused, now)
  const at = sampler.nextChangeAfter(clock, now)
  return at === undefined ? undefined : timers.after(at - now, wake)
}
