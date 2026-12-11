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
import { compartmentVolume, vesselLevels, type VesselGeometry } from '../equipment/vessel.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'
import { splitPhases, type PhaseSplit, type VolumeFace } from '../properties/node-split.ts'
import { phaseMolarVolumesAt } from '../properties/phase-volume.ts'
import type { TableLayout } from '../properties/table-reader.ts'
import { inVolume, ValidityEvent } from '../properties/validity.ts'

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
  if (!(Number.isInteger(nc) && nc > 0)) throw new Error(`unsupported: ${nc} components`)
  let offset = 0
  const laid = inventories.map(({ volumeId, partition }) => {
    const layout = { volumeId, offset, nc, partition }
    offset += nc + (partition ? 1 : 0)
    return layout
  })
  const valves = valveTags.map(valveTag => ({ valveTag, offset: (offset += 2) - 2 }))
  return { inventories: laid, valves, size: offset }
}

type Liquid = 'oil' | 'aqueous'

/** Index of a liquid phase the split holds moles of; a drawn layer that is absent is E-6 (`layer-lost`). */
const liquid = (split: PhaseSplit, phase: Liquid): number => {
  const j = split.phases.indexOf(phase)
  if (j < 0 || !(split.amounts[j]! > 0)) throw new ValidityEvent('layer-lost', `no ${phase} phase in the inventory's split (E-6)`)
  return j
}

/** Moles of phase j: the sum of its component moles, so that its composition sums to one exactly. */
const molesOf = (split: PhaseSplit, j: number): number => split.moles[j]!.reduce((sum, n) => sum + n, 0)

/** Runtime molar mass of phase j of the split, ions included, kg/mol. */
const molarMassOf = (split: PhaseSplit, j: number): number => {
  const M = molarMassesAtPin()
  return split.moles[j]!.reduce((sum, n, i) => sum + n * M[i]!, 0) / molesOf(split, j)
}

const molarVolumes = (split: PhaseSplit, face: VolumeFace, grid: TableLayout['grid'], held: { readonly pressure_Pa: number; readonly temperature_K: number }) => {
  const v = phaseMolarVolumesAt(face.family, grid, held.pressure_Pa, held.temperature_K, molarMassOf(split, liquid(split, 'aqueous')))
  return { oil: v.oil_m3_per_mol, aqueous: v.aqueous_m3_per_mol }
}

const weirOnly = (layout: InventoryLayout): void => {
  if (!layout.partition) throw new Error(`unsupported: ${layout.volumeId} has no weir; only weir vessels hold inventory at F1-RC03 (LP in unit 5)`)
}

/** The view of one inventory at y (p and T held), on the face's family with the table's `grid` (signature change). */
// spec: model/phase-properties.md#online-phase-split
// spec: model/phase-properties.md#phase-properties-at-runtime
export const inventoryView = (layout: InventoryLayout, y: Float64Array, face: VolumeFace, grid: TableLayout['grid'], geometry: VesselGeometry, held: { readonly pressure_Pa: number; readonly temperature_K: number }): InventoryView => inVolume(layout.volumeId, () => {
  weirOnly(layout)
  const { offset, nc } = layout
  const split = splitPhases(Float64Array.from(y.subarray(offset, offset + nc)), face.ksetAt(held.pressure_Pa, held.temperature_K))
  const v = molarVolumes(split, face, grid, held)
  const oil = molesOf(split, liquid(split, 'oil'))
  const bay = y[offset + nc]!
  if (!(bay >= 0 && bay <= oil)) throw new ValidityEvent('layer-lost', `oil-bay moles ${bay} outside [0, ${oil}], the oil phase (OE-07)`)
  const levels = vesselLevels(geometry, { separationOil_m3: (oil - bay) * v.oil, separationAqueous_m3: molesOf(split, liquid(split, 'aqueous')) * v.aqueous, oilBay_m3: bay * v.oil })
  return {
    volumeId: layout.volumeId, pressure_Pa: held.pressure_Pa, temperature_K: held.temperature_K, split, molarVolume_m3_per_mol: v,
    levels_m: { level: levels.level_m, interfaceLevel: levels.interfaceLevel_m, oilBayLevel: levels.oilBayLevel_m }, weirFlow_m3_per_s: levels.weirFlow_m3_per_s,
  }
})

/** dN and dBay into dy: inflow component flows (mol/s) less the draws at the inventory's phase compositions. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
export const inventoryDerivative = (layout: InventoryLayout, view: InventoryView, inflow_mol_per_s: Float64Array, draws: ReadonlyArray<Draw>, dy: Float64Array): void => {
  weirOnly(layout)
  const { offset, nc } = layout
  if (inflow_mol_per_s.length !== nc) throw new Error(`unsupported: inflow over ${inflow_mol_per_s.length} components into ${layout.volumeId} of ${nc}`)
  for (let i = 0; i < nc; i++) dy[offset + i] = inflow_mol_per_s[i]!
  let oilOut = 0
  for (const draw of draws) {
    if (!(draw.flow_m3_per_s >= 0)) throw new Error(`unsupported: ${draw.phase} draw ${draw.flow_m3_per_s} m3/s from ${layout.volumeId}; reverse flow is not built`)
    const F = draw.flow_m3_per_s / view.molarVolume_m3_per_mol[draw.phase]
    if (F === 0) continue
    const j = inVolume(layout.volumeId, () => liquid(view.split, draw.phase))
    const n = molesOf(view.split, j)
    for (let i = 0; i < nc; i++) dy[offset + i]! -= F * view.split.moles[j]![i]! / n
    if (draw.phase === 'oil') oilOut += F
  }
  dy[offset + nc] = view.weirFlow_m3_per_s / view.molarVolume_m3_per_mol.oil - oilOut
}

/** y₀ of one inventory from the hot-reference levels: phase volumes ÷ v̄ at the split's compositions (no gas holdup at
 * held p), on the face's family with the table's `grid` (signature change). The start residual f(y₀) is the
 * subsystem's to report (receipt), never scaled away. */
// spec: model/operating-equations.md#initialisation-from-the-hot-reference
export const inventoryStart = (layout: InventoryLayout, face: VolumeFace, grid: TableLayout['grid'], geometry: VesselGeometry, start: { readonly pressure_Pa: number; readonly temperature_K: number; readonly levels_m: InventoryView['levels_m']; readonly feed_mol_per_mol: ReadonlyArray<number> }, y: Float64Array): void => inVolume(layout.volumeId, () => {
  weirOnly(layout)
  const { offset, nc } = layout
  if (start.feed_mol_per_mol.length !== nc) throw new Error(`unsupported: start feed over ${start.feed_mol_per_mol.length} components for ${layout.volumeId} of ${nc}`)
  const split = splitPhases(Float64Array.from(start.feed_mol_per_mol), face.ksetAt(start.pressure_Pa, start.temperature_K))
  const v = molarVolumes(split, face, grid, start)
  const separation = (h: number) => compartmentVolume(geometry, 'separation', h).volume_m3
  const aqueous = separation(start.levels_m.interfaceLevel) / v.aqueous
  const bay = compartmentVolume(geometry, 'oilBay', start.levels_m.oilBayLevel).volume_m3 / v.oil
  const oil = (separation(start.levels_m.level) - separation(start.levels_m.interfaceLevel)) / v.oil + bay
  const [o, a] = [liquid(split, 'oil'), liquid(split, 'aqueous')]
  const [no, na] = [molesOf(split, o), molesOf(split, a)]
  for (let i = 0; i < nc; i++) y[offset + i] = oil * split.moles[o]![i]! / no + aqueous * split.moles[a]![i]! / na
  y[offset + nc] = bay
})
