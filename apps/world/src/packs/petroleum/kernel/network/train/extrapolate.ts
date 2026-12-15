// The F0 sweep's extension past its bound (NUM, fix-rc53-f0, numerics only). A substitution still contracting at the
// bound (a recycle that dwarfs its throughput: RC-53's floating MP hold, D2-66, leaves 23VG003 without the MP gas, and
// the LP/MP condensate loop through 20VA003 contracts at 0.984 per sweep) gets as many sweeps again, with Aitken
// extrapolation of the dominant mode where the rate is steady. Up to the bound the sweeps are unchanged, so a solve
// that settles within it is bit-identical.

/** The bound with its extension: the bound once more. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const extendedSweeps = (maxSweeps: number): number => 2 * maxSweeps // xbuild:literal numerical: the bound once more

/** Aitken on the dominant mode: where each sweep scales the change by `rate`, the iterate's remaining increments sum to
 * (x − before)·rate/(1 − rate). The step is shortened where it would take a component flow below 0 (a mole flow), to
 * the first component it would empty. Returns the factor taken. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const extrapolateDominantMode = (streams: Map<string, Float64Array>, before: ReadonlyMap<string, Float64Array>, rate: number): number => {
  let factor = rate / (1 - rate)
  for (const [id, flow] of streams) { const b = before.get(id)!; flow.forEach((x, i) => { const d = x - b[i]!; if (d < 0 && x + factor * d < 0) factor = x / -d }) }
  for (const [id, flow] of streams) { const b = before.get(id)!; streams.set(id, flow.map((x, i) => Math.max(0, x + factor * (x - b[i]!)))) }
  return factor
}

/** The extension's state over one solve. `start(sweeps)` keeps the iterate before each sweep from the bound's last
 * sweep on. `mayStall()`: past the bound the stall exit needs two plain sweeps since the last extrapolation (the first
 * after one measures the extrapolation's own error, not the floor). `after(rate)` extrapolates where the rate is
 * steady, |rate − previous| < (1 − rate)² (the bound under which the extrapolation's error is below one more sweep's
 * change), and returns whether it did (the caller then restarts its rate). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const sweepExtension = (maxSweeps: number, streams: Map<string, Float64Array>) => {
  let before: ReadonlyMap<string, Float64Array> | undefined, previousRate = Number.NaN, plain = 0
  return {
    bound: extendedSweeps(maxSweeps),
    start: (sweeps: number): void => { before = sweeps >= maxSweeps - 1 ? new Map([...streams].map(([id, flow]) => [id, Float64Array.from(flow)])) : undefined },
    mayStall: (): boolean => before === undefined || plain >= 2,
    after: (rate: number): boolean => {
      plain++
      const steady = Math.abs(rate - previousRate) < (1 - rate) ** 2
      previousRate = rate
      if (before === undefined || plain < 2 || !(rate < 1) || !steady) return false
      extrapolateDominantMode(streams, before, rate)
      previousRate = Number.NaN, plain = 0
      return true
    },
  }
}
