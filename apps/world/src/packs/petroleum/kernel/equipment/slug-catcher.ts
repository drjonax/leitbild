// The slug catcher 20VA005 (PRC, case-RC-47; interface by SE, xbuild 2026-12-12-s2): a horizontal three-phase vessel
// with 2:1 heads and no weir, an F2 `vessel` inventory (N, U). Levels from the liquid volumes by OE-05 on the whole
// shell with both heads (V(h) = A_seg L + π h² (3R − h)/6); level is never a state. The aqueous layer lies under the
// condensate in the shell (no boot). An absent layer has zero volume and its level at the bottom (E-14); E-7 at zero gas space
// (`gas-space-lost`) as at F1.
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { compartmentLevel, type ShellGeometry } from './vessel.ts'

export interface SlugCatcherGeometry extends ShellGeometry { readonly headType: '2:1-semi-elliptical' }

/** Total liquid level and interface level from the bottom, m. */
export interface SlugCatcherLevels { readonly level_m: number; readonly interfaceLevel_m: number }

/** The slug catcher of `volumeId` from `op01-s-hub-inlet` (the volume its `pressureVolumeId` names). */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
export const slugCatcherGeometry = (volumeId: string): SlugCatcherGeometry => {
  const b = op01SHubInlet
  if (b.get('pressureVolumeId') !== volumeId) throw new Error(`unsupported: no slug catcher block for ${volumeId} (op01-s-hub-inlet names ${b.get('pressureVolumeId')})`)
  if (b.get('orientation') !== 'horizontal' || b.get('phases') !== 'three-phase' || b.get('headType') !== '2:1-semi-elliptical') throw new Error(`unsupported: ${volumeId} is not a horizontal three-phase vessel with 2:1 heads`)
  return { vesselTag: b.get('vesselTag'), internalDiameter_m: b.get('internalDiameter_m'), tangentLength_m: b.get('tangentLength_m'), headType: '2:1-semi-elliptical' }
}

/** Levels from the oil and aqueous volumes, m3; E-6 / E-7 as validity events. */
// spec: connections/hub-inlet-and-slug-catcher.md#equations-and-validity
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const slugCatcherLevels = (geometry: SlugCatcherGeometry, liquids: { readonly oil_m3: number; readonly aqueous_m3: number }): SlugCatcherLevels => ({
  interfaceLevel_m: compartmentLevel(geometry, 'shell', liquids.aqueous_m3),
  level_m: compartmentLevel(geometry, 'shell', liquids.aqueous_m3 + liquids.oil_m3),
})
