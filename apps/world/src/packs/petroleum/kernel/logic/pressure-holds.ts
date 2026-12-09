// L0 pressure holds (IC): a separator's pressure is its pressure loop's set point. The loop is joined to its volume
// by its setPointRef, op01-design-basis#pressureStacks[volumeId=<id>].operatingPressure_Pa (wiki issue W-07).

export interface PressureLoop {
  readonly loopTag: string
  readonly unit: string
  readonly setPointRef?: string | undefined
  readonly setPointRangeLow_si?: number | undefined
  readonly setPointRangeHigh_si?: number | undefined
  readonly modes: ReadonlyArray<string>
}

export interface PressureHold {
  readonly loopTag: string
  readonly volumeId: string
  readonly rangeLow: number
  readonly rangeHigh: number
  setPoint_Pa: number
}

const stackRef = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.operatingPressure_Pa$/

/** "Stage pressures … at their stacks, the set points of their pressure loops" (the hot reference's rule). */
// spec: model/hot-reference.md#how-the-balance-is-built
export const pressureHolds = (loops: ReadonlyArray<PressureLoop>, startSetPoint: (loopTag: string) => number): ReadonlyArray<PressureHold> =>
  loops.flatMap(loop => {
    const volumeId = loop.unit === 'Pa' ? stackRef.exec(loop.setPointRef ?? '')?.[1] : undefined
    if (volumeId === undefined) return []
    if (loop.setPointRangeLow_si === undefined || loop.setPointRangeHigh_si === undefined) throw new Error(`unsupported: ${loop.loopTag} has no set-point range`)
    return [{ loopTag: loop.loopTag, volumeId, rangeLow: loop.setPointRangeLow_si, rangeHigh: loop.setPointRangeHigh_si, setPoint_Pa: startSetPoint(loop.loopTag) }]
  })
