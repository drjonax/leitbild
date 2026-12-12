// The slug catcher 20VA005 (PRC, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2): a horizontal three-phase
// vessel with 2:1 heads and no weir, an F2 `vessel` inventory (N, U). Levels from the liquid volumes by the vessel
// geometry of its page (V(h) = A_seg(h) L + pi h^2 (3R - h)/6); level is never a state. E-6 and E-7 (at zero gas
// space) as at F1. Geometry from `op01-s-hub-inlet`; vessel.ts gains the no-weir path in the same case.
import { unsupported } from '../unsupported.ts'

export interface SlugCatcherGeometry {
  readonly vesselTag: string
  readonly internalDiameter_m: number
  readonly tangentLength_m: number
  readonly headType: '2:1-semi-elliptical'
}

/** Total liquid level and interface level from the bottom, m. */
export interface SlugCatcherLevels { readonly level_m: number; readonly interfaceLevel_m: number }

// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const slugCatcherGeometry = (volumeId: string): SlugCatcherGeometry =>
  unsupported('case-RC-47 (slug-catcher)', `slugCatcherGeometry(${volumeId})`)

/** Levels from the oil and aqueous volumes, m3; E-6 / E-7 as validity events. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const slugCatcherLevels = (geometry: SlugCatcherGeometry, liquids: { readonly oil_m3: number; readonly aqueous_m3: number }): SlugCatcherLevels =>
  unsupported('case-RC-47 (slug-catcher)', `slugCatcherLevels(${geometry.vesselTag}, ${liquids.oil_m3}, ${liquids.aqueous_m3})`)
