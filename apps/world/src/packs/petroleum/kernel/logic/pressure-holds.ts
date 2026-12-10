// F0 pressure holds (IC): a separator's pressure is held at its pressure loop's set point. The loop is joined to its
// volume by its setPointRef, op01-design-basis#pressureStacks[volumeId=<id>].operatingPressure_Pa (wiki issue W-07).
// Logic owns the loop's set point; the volume's pressure is the network's (SE-03), which holds it at the set point.

export interface PressureLoop {
  readonly loopTag: string
  readonly unit: string
  readonly setPointRef?: string | undefined
  readonly setPointRangeLow_si?: number | undefined
  readonly setPointRangeHigh_si?: number | undefined
  readonly modes: ReadonlyArray<string>
}

/** A pressure loop's logic state: its set point in the loop's unit, and the range a write must lie in. */
export interface LoopState {
  readonly loopTag: string
  readonly volumeId: string
  readonly unit: string
  readonly rangeLow: number
  readonly rangeHigh: number
  setPoint: number
}

const stackRef = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.operatingPressure_Pa$/

/** "Stage pressures … at their stacks, the set points of their pressure loops" (the hot reference's rule). */
// spec: model/hot-reference.md#how-the-balance-is-built
export const pressureHolds = (loops: ReadonlyArray<PressureLoop>, startSetPoint: (loopTag: string) => number): ReadonlyArray<LoopState> =>
  loops.flatMap(loop => {
    const volumeId = loop.unit === 'Pa' ? stackRef.exec(loop.setPointRef ?? '')?.[1] : undefined
    if (volumeId === undefined) return []
    if (loop.setPointRangeLow_si === undefined || loop.setPointRangeHigh_si === undefined) throw new Error(`unsupported: ${loop.loopTag} has no set-point range`)
    return [{ loopTag: loop.loopTag, volumeId, unit: loop.unit, rangeLow: loop.setPointRangeLow_si, rangeHigh: loop.setPointRangeHigh_si, setPoint: startSetPoint(loop.loopTag) }]
  })
