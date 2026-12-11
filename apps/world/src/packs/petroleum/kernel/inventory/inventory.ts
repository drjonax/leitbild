// Generic inventories (NUM; interface by SE at plan-RC-03, body in code-inventories). At F1-RC03 only 20VA001 holds
// inventory; every other volume stays an F0 split node (a cut in train/solve.ts). S2's line pack and slug catcher join
// here (note only; no code for them).
//
// y slice of an F1 train subsystem, in this order:
//   per inventory (op01-s-separation#stages order): N[i] over op01-fluid-basis#components, then bay_mol if a weir vessel;
//   per CA-driven valve (op01-loops-separation#loops manipulatedTags order): hStar, h.
// Owners (only the owner writes its derivative or value):
//   N[i], bay_mol: inventory (dN = inflow − draws; dBay = weir − oil draw) | hStar, h: valve (equipment/valve.ts)
//   held p: logic pressureHolds set point | held T: hot-reference gas outlet | CA integral, mode, output: controllers
//   (logic state, not y) | alarm phase: alarms | boundary component flows: kernel/case/field.ts source | U: none (T held)
import type { VesselGeometry } from '../equipment/vessel.ts'
import type { PhaseSplit, VolumeFace } from '../properties/node-split.ts'

export interface InventoryLayout {
  readonly volumeId: string
  /** Index of N[0] in the subsystem's y slice. */
  readonly offset: number
  /** Number of components (op01-fluid-basis#components). */
  readonly nc: number
  /** A weir vessel: bay_mol follows N at offset + nc. */
  readonly partition: boolean
}

/** The subsystem's y layout: inventories, then the CA-driven valves' travel pairs. */
export interface F1StateLayout {
  readonly inventories: ReadonlyArray<InventoryLayout>
  readonly valves: ReadonlyArray<{ readonly valveTag: string; readonly offset: number }>
  readonly size: number
}

/** An inventory evaluated at a state: the algebraic per-phase view of its split (not a separate conserved state).
 * The split's gas β is a receipt line only (REL plan-rc03), not part of the view. */
export interface InventoryView {
  readonly volumeId: string
  /** Held at F1-RC03. */
  readonly pressure_Pa: number
  readonly temperature_K: number
  /** splitPhases(N, face.ksetAt(p, T)). */
  readonly split: PhaseSplit
  readonly molarVolume_m3_per_mol: { readonly oil: number; readonly aqueous: number }
  readonly levels_m: { readonly level: number; readonly interfaceLevel: number; readonly oilBayLevel: number }
  readonly weirFlow_m3_per_s: number
}

/** A liquid draw by an outlet valve; the oil draw is from the bay (OE-07). */
export type Draw = { readonly phase: 'oil' | 'aqueous'; readonly flow_m3_per_s: number }

/** The layout of the given inventories (stages order) and valves (loops' manipulatedTags order). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const f1StateLayout = (inventories: ReadonlyArray<{ readonly volumeId: string; readonly partition: boolean }>, nc: number, valveTags: ReadonlyArray<string>): F1StateLayout => {
  throw new Error('unsupported: f1StateLayout is built in code-inventories')
}

/** The view of one inventory at y (p and T held). */
// spec: model/phase-properties.md#online-phase-split
// spec: model/phase-properties.md#phase-properties-at-runtime
export const inventoryView = (layout: InventoryLayout, y: Float64Array, face: VolumeFace, geometry: VesselGeometry, held: { readonly pressure_Pa: number; readonly temperature_K: number }): InventoryView => {
  throw new Error('unsupported: inventoryView is built in code-inventories')
}

/** dN and dBay into dy: inflow component flows (mol/s) less the draws at the inventory's phase compositions. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
export const inventoryDerivative = (layout: InventoryLayout, view: InventoryView, inflow_mol_per_s: Float64Array, draws: ReadonlyArray<Draw>, dy: Float64Array): void => {
  throw new Error('unsupported: inventoryDerivative is built in code-inventories')
}

/** y₀ of one inventory from the hot-reference levels: phase volumes ÷ v̄ at the split's compositions. The start
 * residual f(y₀) is the subsystem's to report (receipt), never scaled away. */
// spec: model/operating-equations.md#initialisation-from-the-hot-reference
export const inventoryStart = (layout: InventoryLayout, face: VolumeFace, geometry: VesselGeometry, start: { readonly pressure_Pa: number; readonly temperature_K: number; readonly levels_m: InventoryView['levels_m']; readonly feed_mol_per_mol: ReadonlyArray<number> }, y: Float64Array): void => {
  throw new Error('unsupported: inventoryStart is built in code-inventories')
}
