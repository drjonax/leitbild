// A horizontal separator's levels from its phase volumes (PRC; interface by SE at plan-RC-03, body in code-vessel-hp).
// OE-05 per compartment with the half-head rule, OE-07 weir and oil-bay partition, no boot. Geometry comes from the
// vessel's block (op01-s-hp-separator at F1-RC03); any other head type or a boot is refused. Level is never a state.

/** The two compartments of a weir vessel: the separation section (upstream of the weir) and the oil bay. */
export type Compartment = 'separation' | 'oilBay'

/** What OE-05 and OE-07 read of a vessel block. `headType` is `1-semi-elliptical` at F1-RC03; others are refused. */
export interface VesselGeometry {
  readonly vesselTag: string
  readonly internalDiameter_m: number
  readonly tangentLength_m: number
  readonly headType: string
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

/** The geometry of `volumeId` from its vessel block; refuses a boot (`bootPresent`) and an unbuilt head type. */
// spec: systems/separation/hp-separator.md#equipment-and-sizing-basis
// spec: systems/separation/hp-separator.md#selected-values
export const vesselGeometry = (volumeId: string): VesselGeometry => {
  throw new Error('unsupported: vesselGeometry is built in code-vessel-hp')
}

/** V(h) and dV/dh of one compartment, with the half-head rule. */
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const compartmentVolume = (geometry: VesselGeometry, compartment: Compartment, level_m: number): { readonly volume_m3: number; readonly dVdh_m2: number } => {
  throw new Error('unsupported: compartmentVolume is built in code-vessel-hp')
}

/** h from V by safeguarded Newton with bisection; a volume outside [0, full] is a validity event. */
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const compartmentLevel = (geometry: VesselGeometry, compartment: Compartment, volume_m3: number): number => {
  throw new Error('unsupported: compartmentLevel is built in code-vessel-hp')
}

/** Levels and weir overflow (m3/s of oil into the bay) from the liquid volumes. Raises a `ValidityEvent` for E-5
 * (`weir-not-free`, `water-over-weir`), E-6 (`layer-lost`) and E-7 at zero gas space (`gas-space-lost`). */
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
// spec: model/operating-equations.md#validity-limits
export const vesselLevels = (geometry: VesselGeometry, liquids: VesselLiquids): VesselLevels & { readonly weirFlow_m3_per_s: number } => {
  throw new Error('unsupported: vesselLevels is built in code-vessel-hp')
}
