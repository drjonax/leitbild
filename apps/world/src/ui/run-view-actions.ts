import type { OperationalObject } from '../core/model/index.ts'
import type { MapFocusTarget } from './map-view.ts'

/** Fit only available point positions. Absent positions are not guessed from labels. */
export const fitObjectsTarget = (objects: ReadonlyArray<Pick<OperationalObject, 'spatial'>>): MapFocusTarget | null => {
  let count = 0, west = Infinity, east = -Infinity, south = Infinity, north = -Infinity
  for (const object of objects) {
    const point = object.spatial.position?.point.coordinates
    if (!point) continue
    count++
    west = Math.min(west, point[0]); east = Math.max(east, point[0])
    south = Math.min(south, point[1]); north = Math.max(north, point[1])
  }
  if (count === 0) return null
  if (count === 1) return { kind: 'point', center: [west, south] }
  return { kind: 'bounds', bounds: [[west, south], [east, north]] }
}

export type RunViewActionId = 'theme' | 'fit-selected'

export interface RunViewButton {
  readonly id: RunViewActionId
  /** Names what a press does: the button's accessible name and hover text. */
  readonly label: string
  /** The picture on the button. The theme switch shows the mode a press changes to. */
  readonly icon: 'sun' | 'moon' | 'focus'
  /** Why a press does nothing now; null when it acts. */
  readonly disabledReason: string | null
}

/**
 * The buttons of the map's view group, in row order. The theme switch is
 * always in reach and changes the whole page; Fit selection is present only
 * while an object with a map position is selected.
 */
export const runViewButtons = (input: { readonly theme: 'light' | 'dark'; readonly selectionOnMap: boolean }): ReadonlyArray<RunViewButton> => [
  input.theme === 'dark'
    ? { id: 'theme', label: 'Switch to light mode', icon: 'sun', disabledReason: null }
    : { id: 'theme', label: 'Switch to dark mode', icon: 'moon', disabledReason: null },
  ...(input.selectionOnMap ? [{ id: 'fit-selected' as const, label: 'Fit the selected object', icon: 'focus' as const, disabledReason: null }] : []),
]
