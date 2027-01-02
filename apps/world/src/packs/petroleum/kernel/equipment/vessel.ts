// A horizontal separator's levels from its phase volumes (PRC; interface by SE at plan-RC-03, body in code-vessel-hp).
// OE-05 per compartment with the half-head rule (or the whole shell with both heads, no weir: the slug catcher), OE-07
// weir and oil-bay partition, OE-06 boot (20VA002 at F2: the interface lies in the boot). Geometry from the vessel's
// block (op01-s-hp-separator, op01-s-mp-separator); another head type is refused. Level is never a state.
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { goesOn, warnOrStop } from '../properties/validity.ts'

/** The two compartments of a weir vessel: the separation section (upstream of the weir) and the oil bay. */
export type Compartment = 'separation' | 'oilBay' | 'shell'

/** What OE-05 and OE-07 read of a vessel block. `headType` is `2:1-semi-elliptical` at F1-RC03; others are refused. */
export interface ShellGeometry {
  readonly vesselTag: string
  readonly internalDiameter_m: number
  readonly tangentLength_m: number
  readonly headType: string
}

export interface VesselGeometry extends ShellGeometry {
  /** OE-06 water boot under the separation section, where the block's `bootPresent` is true. */
  readonly boot?: { readonly internalDiameter_m: number; readonly height_m: number } | undefined
  readonly weirHeight_m: number
  readonly weirDistanceFromInletTangent_m: number
  readonly weirDischargeCoefficient_fraction: number
}

/** Liquid volumes of a weir vessel, m3: oil and aqueous in the separation section, oil in the bay. */
export interface VesselLiquids {
  readonly separationOil_m3: number
  readonly separationAqueous_m3: number
  readonly oilBay_m3: number
}

/** Levels from the vessel bottom, m: total liquid h_L and interface h_I in the separation section, oil-bay h_B. */
export interface VesselLevels {
  readonly level_m: number
  readonly interfaceLevel_m: number
  readonly oilBayLevel_m: number
}

const builtHead = '2:1-semi-elliptical'
/** Standard acceleration of gravity g_n, m/s2: exact by definition (3rd CGPM, 1901; SI Brochure, 9th edition, 2019).
 * No block carries g (OE-07 uses it unnamed); the reference receipt rc03-reference-s1 uses the same value. */
export const standardGravity_m_per_s2 = 9.80665 // xbuild:literal g_n, exact SI conventional value (3rd CGPM 1901; SI Brochure 9th ed.)

/** The geometry of `volumeId` from its vessel block; refuses a boot (`bootPresent`) and an unbuilt head type. */
// spec: systems/separation/hp-separator.md#equipment-and-sizing-basis
// spec: systems/separation/hp-separator.md#selected-values
export const vesselGeometry = (volumeId: string): VesselGeometry => {
  const blocks = [op01SHpSeparator, op01SMpSeparator] as ReadonlyArray<{ readonly get: (key: never) => unknown }>
  const block = blocks.find(b => b.get('vesselTag' as never) === volumeId || `OP01.S.${String(b.get('vesselTag' as never))}` === volumeId)
  if (block === undefined) throw new Error(`unsupported: no weir-vessel block is built for ${volumeId} (op01-s-hp-separator, op01-s-mp-separator)`)
  const get = <T>(key: string): T => block.get(key as never) as T
  if (get('orientation') !== 'horizontal') throw new Error(`unsupported: ${volumeId} orientation ${get<string>('orientation')}; only horizontal is built`)
  if (get('headType') !== builtHead) throw new Error(`unsupported: ${volumeId} head type ${get<string>('headType')}; only ${builtHead} is built`)
  if (typeof get('bootPresent') !== 'boolean') throw new Error(`unsupported: ${volumeId} bootPresent is absent`)
  return {
    vesselTag: get('vesselTag'), internalDiameter_m: get('internalDiameter_m'), tangentLength_m: get('tangentLength_m'), headType: get('headType'),
    boot: get('bootPresent') ? { internalDiameter_m: get('bootInternalDiameter_m'), height_m: get('bootHeight_m') } : undefined,
    weirHeight_m: get('weirHeight_m'), weirDistanceFromInletTangent_m: get('weirDistanceFromInletTangent_m'), weirDischargeCoefficient_fraction: get('weirDischargeCoefficient_fraction'),
  }
}

/** Shell length of a compartment: the separation section to the weir, the oil bay the rest of the tangent length. */
const lengthOf = (g: ShellGeometry & Partial<VesselGeometry>, compartment: Compartment): number => {
  if (g.headType !== builtHead) throw new Error(`unsupported: head type ${g.headType}; only ${builtHead} is built`)
  if (compartment === 'shell') return g.tangentLength_m
  if (g.weirDistanceFromInletTangent_m === undefined) throw new Error(`unsupported: ${g.vesselTag} has no weir, so no ${compartment} compartment`)
  return compartment === 'separation' ? g.weirDistanceFromInletTangent_m : g.tangentLength_m - g.weirDistanceFromInletTangent_m
}

/** V(h) and dV/dh of one compartment, with the half-head rule. */
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const compartmentVolume = (geometry: ShellGeometry & Partial<VesselGeometry>, compartment: Compartment, level_m: number): { readonly volume_m3: number; readonly dVdh_m2: number } => {
  const D = geometry.internalDiameter_m
  if (!(level_m >= 0 && level_m <= D)) throw new Error(`unsupported: level ${level_m} m outside [0, ${D}] in ${geometry.vesselTag}`)
  const R = D / 2
  const a = D / 4 // xbuild:literal 2:1 semi-elliptical head depth a = D/4 (OE-05)
  const L = lengthOf(geometry, compartment)
  const share = compartment === 'shell' ? 1 : 1 / 2 // the shell has both heads, a compartment one
  const h = level_m
  const area = R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(Math.max(2 * R * h - h * h, 0))
  const heads = Math.PI * a * h * h * (3 * R - h) / (3 * R) // xbuild:literal OE-05 V_heads = π a h²(3R − h)/(3R)
  return {
    volume_m3: L * area + heads * share,
    dVdh_m2: 2 * L * Math.sqrt(h * (D - h)) + Math.PI * a * h * (2 * R - h) / R * share,
  }
}

/** h from V by safeguarded Newton with bisection; a volume outside [0, full] is a validity event. An empty compartment has
 * its level at the bottom: a layer is lost (E-6) only where an outlet draws it (inventory-f2.ts `drawLayer`), else absent (E-14). */
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const compartmentLevel = (geometry: ShellGeometry & Partial<VesselGeometry>, compartment: Compartment, volume_m3: number): number => {
  const D = geometry.internalDiameter_m
  const full = compartmentVolume(geometry, compartment, D).volume_m3
  if (!(volume_m3 >= 0)) { warnOrStop('layer-lost', compartment, `${compartment} liquid volume ${volume_m3} m3 of ${geometry.vesselTag} is negative`, volume_m3); return 0 }
  if (volume_m3 === 0) return 0
  if (!(volume_m3 < full)) { warnOrStop('gas-space-lost', compartment, `${compartment} liquid volume ${volume_m3} m3 of ${geometry.vesselTag} fills the compartment (${full} m3)`); return D }
  let lo = 0
  let hi = D
  let h = D / 2
  for (let iteration = 0; iteration < 200; iteration++) { // xbuild:literal iteration cap; bisection alone reaches 2^-200 D
    const { volume_m3: v, dVdh_m2: slope } = compartmentVolume(geometry, compartment, h)
    if (v === volume_m3) return h
    if (v < volume_m3) lo = h
    else hi = h
    const newton = h - (v - volume_m3) / slope
    const next = slope > 0 && newton > lo && newton < hi ? newton : (lo + hi) / 2
    if (Math.abs(next - h) <= Number.EPSILON * D || hi - lo <= Number.EPSILON * D) return next
    h = next
  }
  throw new Error(`level of ${geometry.vesselTag} ${compartment} at ${volume_m3} m3 did not converge`)
}

/** OE-06: the aqueous volume fills the boot first, h_I = −(H_b − V^a/A_b); past the boot (E-4) the rest lies on the
 * separation section's bottom and h_I follows OE-05 there. An empty boot reads its bottom (E-14). E-4 is not located:
 * the level is continuous there and only its slope changes. */
// spec: model/operating-equations.md#oe-06-boot
export const bootInterface = (geometry: ShellGeometry & Partial<VesselGeometry>, boot: NonNullable<VesselGeometry['boot']>, aqueous_m3: number): { readonly interfaceLevel_m: number; readonly shellAqueous_m3: number } => {
  const area = Math.PI * boot.internalDiameter_m ** 2 / 4 // xbuild:literal circle area
  if (!(aqueous_m3 >= 0)) { warnOrStop('layer-lost', 'aqueous', `aqueous volume ${aqueous_m3} m3 of ${geometry.vesselTag} is negative`, aqueous_m3); return { interfaceLevel_m: -boot.height_m, shellAqueous_m3: 0 } }
  const shellAqueous_m3 = aqueous_m3 - area * boot.height_m
  if (shellAqueous_m3 > 0) return { interfaceLevel_m: compartmentLevel(geometry, 'separation', shellAqueous_m3), shellAqueous_m3 }
  return { interfaceLevel_m: -(boot.height_m - aqueous_m3 / area), shellAqueous_m3: 0 }
}

/** Levels and weir overflow (m3/s of oil into the bay) from the liquid volumes. Raises a `ValidityEvent` for E-5
 * (`weir-flooded`, `water-over-weir`), E-6 (`layer-lost`) and E-7 at zero gas space (`gas-space-lost`); where the run goes
 * on over them the levels stay at the bottom or the top, liquid over the weir levels out between its sides, and water above the
 * crest is in the oil bay (`waterInBay_m3`), counts in its level and leaves with the oil. */
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
// spec: model/operating-equations.md#validity-limits
export const vesselLevels = (geometry: VesselGeometry, liquids: VesselLiquids): VesselLevels & { readonly weirFlow_m3_per_s: number; readonly waterInBay_m3: number } => {
  if (!(liquids.separationOil_m3 >= 0)) warnOrStop('layer-lost', 'oil', `separation-section oil volume ${liquids.separationOil_m3} m3 of ${geometry.vesselTag} is negative`, liquids.separationOil_m3)
  const { weirHeight_m: hw, internalDiameter_m: D } = geometry
  const layer = (aqueous_m3: number) => (geometry.boot === undefined ? { interfaceLevel_m: compartmentLevel(geometry, 'separation', aqueous_m3), shellAqueous_m3: aqueous_m3 } : bootInterface(geometry, geometry.boot, aqueous_m3))
  let { interfaceLevel_m, shellAqueous_m3 } = layer(liquids.separationAqueous_m3), waterInBay_m3 = 0
  if (interfaceLevel_m >= hw) {
    warnOrStop('water-over-weir', 'aqueous', `interface ${interfaceLevel_m} m of ${geometry.vesselTag} at or above the weir crest ${hw} m (E-5)`)
    // The water above the crest is in the oil bay as far as the bay has room below the crest; past that both sides rise.
    const above = shellAqueous_m3 - compartmentVolume(geometry, 'separation', hw).volume_m3
    waterInBay_m3 = Math.max(0, Math.min(above, compartmentVolume(geometry, 'oilBay', hw).volume_m3 - liquids.oilBay_m3));
    ({ interfaceLevel_m, shellAqueous_m3 } = layer(liquids.separationAqueous_m3 - waterInBay_m3))
  }
  const level_m = compartmentLevel(geometry, 'separation', shellAqueous_m3 + liquids.separationOil_m3)
  const oilBayLevel_m = compartmentLevel(geometry, 'oilBay', liquids.oilBay_m3 + waterInBay_m3)
  if (oilBayLevel_m >= hw) warnOrStop('weir-flooded', 'oilBay', `oil bay ${oilBayLevel_m} m of ${geometry.vesselTag} at or above the weir crest ${hw} m (E-5)`)
  const crest = 2 * Math.sqrt(hw * (D - hw))
  // Going on with the bay over the crest: the two sides level out, so the head is their difference and may turn.
  const drop = Math.max(level_m, hw) - (goesOn() ? Math.max(oilBayLevel_m, hw) : hw), head = Math.abs(drop)
  const weirFlow_m3_per_s = Math.sign(drop) * geometry.weirDischargeCoefficient_fraction * (2 / 3) * Math.sqrt(2 * standardGravity_m_per_s2) * crest * head ** 1.5 // xbuild:literal OE-07 sharp-crested weir, 2/3 and the 3/2 power
  return { level_m, interfaceLevel_m, oilBayLevel_m, weirFlow_m3_per_s, waterInBay_m3 }
}
