// The Run clock and the kernel clock. Kernel time is seconds since the Run's start; the Run clock is ISO simulation
// time. Both name one simulation clock per Run (io-pack-contract, Time); this module only converts between them.
import type { IsoTimestamp, SimulationClockState } from '../../../core/model/index.ts'
import { nowIso } from '../../../core/model/index.ts'
import { createSimulationClock, type SimulationClockReader } from '../../../core/model/time.ts'

/** Milliseconds per second: ISO timestamps and wall timers against kernel seconds. */
export const MS_PER_S = 1000 // xbuild:literal ms per s, unit conversion

export interface RunTimeMapping {
  /** Kernel seconds at a Run-clock instant. */
  readonly toKernel: (at: string) => number
  /** The Run-clock instant of a kernel time, at the ISO timestamp's millisecond resolution. */
  readonly toRun: (time_s: number) => IsoTimestamp
}

/** One clock per Run: kernel time zero is the Scenario's start. */
// spec: interfaces/io-pack-contract.md#time-both
export const runTimeMapping = (startsAt: string): RunTimeMapping => {
  const origin = Date.parse(startsAt)
  if (Number.isNaN(origin)) throw new Error(`petroleum: the Scenario start ${startsAt} is not a timestamp`)
  return {
    toKernel: at => {
      const ms = Date.parse(at)
      if (Number.isNaN(ms)) throw new Error(`petroleum: ${at} is not a Run-clock timestamp`)
      return (ms - origin) / MS_PER_S
    },
    toRun: time_s => new Date(origin + Math.round(time_s * MS_PER_S)).toISOString() as IsoTimestamp,
  }
}

/** The owning Run's clock, or a local one for a standalone host, started at the kernel's own time. */
// spec: interfaces/io-pack-contract.md#time-both
export const runClockFor = (runClock: SimulationClockReader | undefined, kernelAt: IsoTimestamp): {
  readonly reader: SimulationClockReader
  readonly setLocal: (next: SimulationClockState) => void
} => {
  if (runClock !== undefined) return { reader: runClock, setLocal: () => {} }
  const local = createSimulationClock({ currentTime: kernelAt, updatedAt: nowIso(), paused: false })
  return { reader: local, setLocal: next => local.set(next) }
}
