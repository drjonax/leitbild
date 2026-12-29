// F2 inventories (NUM, case-RC-47): the view of one inventory at y (UV solve on its face, levels for a vessel), a
// phase drawn out of it at the phase's composition and molar enthalpy (OE-01, OE-02), and y0 from a (p, T, z) state
// with the vessel's liquid volumes (OE-05 to OE-07) or, for a pipe cell or the manifold, the no-slip mixture filling V.
// The F1 weir path (inventory.ts) is unchanged.
import type { PropertyFace } from '../properties/face.ts'
import type { TablePhase } from '../properties/table-reader.ts'
import { solveUV, stateAtPT, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { leftOutOf } from '../properties/traces.ts'
import { goesOn, inVolume, ValidityEvent, warnOrStop } from '../properties/validity.ts'
import type { F2InventoryLayout, F2InventoryView, InventoryFlow } from './f2-types.ts'

/** Liquid volumes, m3, of a vessel: separation-side oil and aqueous, and the oil bay of a weir vessel. */
export interface VesselLiquidVolumes { readonly oil_m3: number; readonly aqueous_m3: number; readonly oilBay_m3?: number }
/** A vessel's levels from its liquid volumes (equipment geometry: slugCatcherLevels, vesselLevels). */
export type LevelsOf = (liquids: VesselLiquidVolumes) => NonNullable<F2InventoryView['levels_m']>

const phaseOf = (state: FlashState, phase: TablePhase) => {
  const j = state.split.phases.indexOf(phase)
  const at = state.phases.find(p => p.phase === phase)
  return at === undefined || j < 0 ? undefined : { at, x: state.split.moles[j]! }
}
const lost = (phase: TablePhase, what: string): never => {
  throw phase === 'gas' ? new ValidityEvent('gas-space-lost', `no gas phase ${what} (E-7)`) : new ValidityEvent('layer-lost', `no ${phase} phase ${what} (E-6)`)
}

/** The inventory at y: (p, T) and the split by the UV solve from `guess`; levels for a vessel (weir vessel: the bay
 * holds bay_mol of the oil phase, 0 ≤ bay ≤ oil moles, OE-07). */
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
export const f2InventoryView = (layout: F2InventoryLayout, y: Float64Array, face: PropertyFace, guess: { readonly pressure_Pa: number; readonly temperature_K: number }, settings: FlashSettings, levels?: LevelsOf): F2InventoryView => inVolume(layout.volumeId, () => {
  const { offset, nc } = layout
  const vessel = layout.kind === 'vessel' || layout.kind === 'weir-vessel'
  if (vessel !== (levels !== undefined)) throw new Error(`unsupported: levels ${levels === undefined ? 'missing for' : 'given to'} ${layout.kind} ${layout.volumeId}`)
  const state = solveUV(face, Float64Array.from(y.subarray(offset, offset + nc)), y[offset + nc]!, layout.volume_m3, guess, settings, leftOutOf(layout))
  if (levels === undefined) return { volumeId: layout.volumeId, kind: layout.kind, state }
  const volume = (phase: 'oil' | 'aqueous') => { const p = phaseOf(state, phase); return p === undefined ? 0 : p.at.moles * p.at.molarVolume_m3_per_mol }
  if (layout.kind === 'vessel') return { volumeId: layout.volumeId, kind: layout.kind, state, levels_m: levels({ oil_m3: volume('oil'), aqueous_m3: volume('aqueous') }) }
  let bay = y[offset + nc + 1]!
  const oil = phaseOf(state, 'oil')
  if (oil === undefined) { // the oil layer absent (E-14): an empty bay, or a lost one
    if (bay !== 0) warnOrStop('layer-lost', 'oil', `no oil phase in ${layout.volumeId} to hold the oil bay (E-6)`, bay)
    return { volumeId: layout.volumeId, kind: layout.kind, state, levels_m: levels({ oil_m3: 0, aqueous_m3: volume('aqueous'), oilBay_m3: 0 }) }
  }
  if (!(bay >= 0 && bay <= oil.at.moles)) { warnOrStop('layer-lost', 'oilBay', `oil-bay moles ${bay} outside [0, ${oil.at.moles}], the oil phase (OE-07)`, bay); bay = Math.min(Math.max(bay, 0), oil.at.moles) }
  const v = oil.at.molarVolume_m3_per_mol
  return { volumeId: layout.volumeId, kind: layout.kind, state, levels_m: levels({ oil_m3: (oil.at.moles - bay) * v, aqueous_m3: volume('aqueous'), oilBay_m3: bay * v }) }
})

const none = (state: FlashState): InventoryFlow => ({ component_mol_per_s: new Float64Array(state.held.split.moles[0]!.length), enthalpy_W: 0 })
/** Where the run goes on over a layer that runs empty, a draw takes at most what the layer holds in this time, s. */
const emptying_s = 1 // xbuild:literal numerical: an outlet runs dry over about a second in place of within a step

/** `rate_mol_per_s` of `phase` leaving the inventory: component moles at the phase's composition and its molar
 * enthalpy, both signed out (negative). An absent drawn phase is E-6 (liquid) or E-7 (gas); where the run goes on it gives
 * nothing, and one that runs empty gives what it has. `held_mol`: what of the phase the outlet can reach (an oil bay's).
 * NOTE, part C: gas doesn't follow the last liquid out. At a level valve with an empty layer the gas blow-by, which the
 * operator has to see in the vessel downstream, is missing here. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const drawPhase = (state: FlashState, phase: TablePhase, rate_mol_per_s: number, held_mol?: number): InventoryFlow => {
  if (!(rate_mol_per_s >= 0)) throw new Error(`unsupported: a ${phase} draw of ${rate_mol_per_s} mol/s; reverse flow is not a draw`)
  const p = phaseOf(state, phase)
  const edge = phase === 'gas' ? 'gas-space-lost' : 'layer-lost', subject = held_mol === undefined ? phase : 'oilBay'
  if (p === undefined) { warnOrStop(edge, subject, `no ${phase} phase to draw (${phase === 'gas' ? 'E-7' : 'E-6'})`); return { ...none(state), drawnShare: 0 } }
  const most = goesOn() ? Math.max(Math.min(held_mol ?? Infinity, p.at.moles), 0) / emptying_s : Infinity, rate = Math.min(rate_mol_per_s, most)
  if (rate < rate_mol_per_s) warnOrStop(edge, subject, `${phase} runs empty: ${rate} mol/s drawn of ${rate_mol_per_s}`)
  const scale = rate / p.at.moles
  return { component_mol_per_s: p.x.map(n => -n * scale), enthalpy_W: -rate * p.at.molarEnthalpy_J_per_mol, ...(rate < rate_mol_per_s ? { drawnShare: rate / rate_mol_per_s } : {}) }
}

/** A vessel's liquid layer drawn through its outlet valve at `opening`: `flow_m3_per_s` of the layer's density. A layer that
 * is absent gives no flow while the outlet is at its closed stop (E-14); an open outlet has lost it (E-6). */
// spec: model/operating-equations.md#validity-limits
export const drawLayer = (view: F2InventoryView, phase: 'oil' | 'aqueous', opening: number, flow_m3_per_s: (massDensity_kg_per_m3: number) => number, held_mol?: number): InventoryFlow => inVolume(view.volumeId, () => {
  const at = view.state.phases.find(p => p.phase === phase)
  if (at === undefined) {
    if (!(opening > 0)) return none(view.state)
    warnOrStop('layer-lost', held_mol === undefined ? phase : 'oilBay', `no ${phase} phase at an open outlet (E-6)`)
    return { ...none(view.state), drawnShare: 0 } // part C: gas blow-by belongs here (see `drawPhase`)
  }
  return drawPhase(view.state, phase, (flow_m3_per_s(at.massDensity_kg_per_m3) * at.massDensity_kg_per_m3) / at.molarMass_kg_per_mol, held_mol)
})

/** y0 of one inventory at (p, T) with feed composition z: a vessel holds `liquids` (oil and aqueous at the split's
 * phase compositions, gas filling the rest; a weir vessel's bay as bay_mol); a pipe cell holds `liquids` where given
 * (the line's slip holdup at the start), else, as the manifold, the no-slip mixture filling V. U = H − p V at that state. The start residual is the subsystem's (never scaled away). */
// spec: model/operating-equations.md#initialisation-from-the-hot-reference
export const f2InventoryStart = (layout: F2InventoryLayout, face: PropertyFace, start: { readonly pressure_Pa: number; readonly temperature_K: number; readonly feed_mol_per_mol: ReadonlyArray<number>; readonly liquids?: VesselLiquidVolumes }, y: Float64Array): void => inVolume(layout.volumeId, () => {
  const { offset, nc, volume_m3: V } = layout
  const { pressure_Pa: p, temperature_K: T, liquids } = start
  const vessel = layout.kind === 'vessel' || layout.kind === 'weir-vessel'
  if (start.feed_mol_per_mol.length !== nc || (vessel && liquids === undefined) || (layout.kind === 'manifold' && liquids !== undefined) || (layout.kind === 'weir-vessel') !== (liquids?.oilBay_m3 !== undefined)) throw new Error(`unsupported: start of ${layout.kind} ${layout.volumeId} with ${start.feed_mol_per_mol.length} components and liquids ${JSON.stringify(liquids)}`)
  const unit = stateAtPT(face, Float64Array.from(start.feed_mol_per_mol), p, T, false)
  const N = new Float64Array(nc)
  if (liquids === undefined) Float64Array.from(start.feed_mol_per_mol).forEach((z, i) => { N[i] = (z * V) / unit.V_m3 })
  else {
    const oilTotal_m3 = liquids.oil_m3 + (liquids.oilBay_m3 ?? 0)
    const fill: ReadonlyArray<readonly [TablePhase, number]> = [['oil', oilTotal_m3], ['aqueous', liquids.aqueous_m3], ['gas', V - oilTotal_m3 - liquids.aqueous_m3]]
    for (const [phase, volume] of fill) {
      if (!(volume >= 0)) throw new ValidityEvent('gas-space-lost', `liquids ${oilTotal_m3 + liquids.aqueous_m3} m3 exceed V ${V} m3 (E-7)`)
      if (volume === 0) continue
      const at = phaseOf(unit, phase) ?? lost(phase, `at the start state (${p} Pa, ${T} K) to fill ${volume} m3`)
      const moles = volume / at.at.molarVolume_m3_per_mol
      at.x.forEach((n, i) => { N[i]! += (n / at.at.moles) * moles })
    }
    if (layout.kind === 'weir-vessel') y[offset + nc + 1] = liquids.oilBay_m3! / phaseOf(unit, 'oil')!.at.molarVolume_m3_per_mol
  }
  const filled = stateAtPT(face, N, p, T, false)
  y.set(N, offset)
  y[offset + nc] = filled.H_J - p * filled.V_m3
})
