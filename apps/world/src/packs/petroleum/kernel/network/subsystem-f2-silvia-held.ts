// Silvia's held values at F2 (split out of subsystem-f2-silvia.ts for the RC-53/RC-14 wiring, valves lane, xbuild
// 2026-12-12-s2; bodies unchanged): set-point references read through their blocks, D2-40's held-p gas draw of 20VA002
// (`MP p held (W2-23)`), the F0 nodes' held (p, T) and Silvia's own feed into the F0 train. fix-rc53-hold (D2-66): the
// signed rate and the direction-only hold's switch rule for armed runs.
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01SExportCompressor } from '../../blocks/op01-s-export-compressor.ts'
import { op01SRecompression } from '../../blocks/op01-s-recompression.ts'
import { op01SSeparation } from '../../blocks/op01-s-separation.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01FieldHotReference } from '../../blocks/op01-field-hot-reference.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { one } from '../../blocks/reader.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import { op01SLpSeparator } from '../../blocks/op01-s-lp-separator.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { op01SCoalescerStabilisation } from '../../blocks/op01-s-coalescer-stabilisation.ts'
import { op01SScrubbersCoolers } from '../../blocks/op01-s-scrubbers-coolers.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import { drawPhase } from '../inventory/inventory-f2.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { PropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { solveUV, stateAtPT, unlogged, type FlashSettings, type FlashState } from '../properties/uv.ts'
import { inVolume, warnOrStop } from '../properties/validity.ts'
import { unsupported } from '../unsupported.ts'
import { faceOf, molesOf, negate } from './subsystem-f2.ts'

type Row = Readonly<Record<string, unknown>>
const blocks: Readonly<Record<string, { readonly get: (key: never) => unknown }>> = { 'op01-design-basis': op01DesignBasis, 'op01-design-basis-s2': op01DesignBasisS2, 'op01-s-hub-inlet': op01SHubInlet, 'op01-s-hp-separator': op01SHpSeparator, 'op01-s-mp-separator': op01SMpSeparator, 'op01-s-lp-separator': op01SLpSeparator, 'op01-s-coalescer-stabilisation': op01SCoalescerStabilisation, 'op01-s-scrubbers-coolers': op01SScrubbersCoolers, 'op01-s-separation': op01SSeparation, 'op01-s-recompression': op01SRecompression, 'op01-s-export-compressor': op01SExportCompressor }
/** A set-point reference `<fence>#<key>` or `<fence>#<array>[<field>=<value>,…].<key>` read through its block. */
// spec: model/hot-reference.md#valve-openings-and-controller-outputs
export const referenceValue = (ref: string): number => {
  const m = /^([a-z0-9-]+)#([A-Za-z0-9_]+)(?:\[([A-Za-z]+=[^\]]+)\]\.([A-Za-z0-9_]+))?$/.exec(ref)
  const block = m === null ? undefined : blocks[m[1]!]
  if (m === null || block === undefined) throw new Error(`unsupported: set-point reference ${ref} is not read at F2 in RC-47`)
  const [, , key, match, leaf] = m, fields = match?.split(',').map(part => part.split('=') as [string, string])
  const value = fields === undefined ? block.get(key as never) : (one(block.get(key as never) as ReadonlyArray<Row>, r => fields.every(([field, is]) => String(r[field]) === is), ref) as Row)[leaf!]
  if (typeof value !== 'number') throw new Error(`unsupported: ${ref} is not a number`)
  return value
}

/** Forward-difference step of the held-p draw, relative to the inventory's moles (numerical setting, code-rc52). */
const heldPressureStep = 2 ** -20 // xbuild:literal numerical: difference step of the held-p draw, not a plant value

/** D2-40 (`MP p held (W2-23)`): the gas draw, mol/s, that holds a rigid volume's pressure, dp/dt = 0. With p(N, U) from
 * the UV solve, it is ∂p/∂a ÷ ∂p/∂g: a the volume's rate without the draw (`rest`, component moles and enthalpy), g one
 * mole of its gas phase at the phase's composition and molar enthalpy (OE-01, OE-02), each a forward difference of the
 * UV solve from `state`. A negative draw is not a draw (the MP gas link has no reverse law; CR-43). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const heldPressureDraw = (face: PropertyFace, N: Float64Array, U: number, V: number, state: FlashState, rest: InventoryFlow, flash: FlashSettings): number => {
  const rate = heldPressureRate(face, N, U, V, state, rest, flash)
  return rate >= 0 ? rate : unsupported('case-RC-53 (CR-43, the MP gas link)', `a gas draw of ${rate} mol/s to hold ${face.volumeId} at ${state.pressure_Pa} Pa`)
}
/** The signed rate `heldPressureDraw` checks (same arithmetic): below zero the hold would need an inflow. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const heldPressureRate = (face: PropertyFace, N: Float64Array, U: number, V: number, state: FlashState, rest: InventoryFlow, flash: FlashSettings): number => {
  if (!state.phases.some(p => p.phase === 'gas')) { inVolume(face.volumeId, () => { warnOrStop('gas-space-lost', 'gas', 'no gas phase to draw (E-7)') }); return 0 } // nothing to hold p with
  const total = N.reduce((a, b) => a + b, 0), gas = negate(drawPhase(state, 'gas', 1))
  const slope = (d: InventoryFlow) => {
    const e = (heldPressureStep * total) / d.component_mol_per_s.reduce((a, b) => a + Math.abs(b), 0)
    return (unlogged(() => solveUV(face, Float64Array.from(N, (n, i) => n + e * d.component_mol_per_s[i]!), U + e * d.enthalpy_W, V, state, flash, state.leftOut)).pressure_Pa - state.pressure_Pa) / e
  }
  return slope(rest) / slope(gas)
}

/** D2-66's label on the armed runs' MP hold (Q-RC53-HOLD), boundary-limited (D2-08). */
export const directionOnlyHoldLabel = 'MP p held; outlet closed when the hold needs inflow (Q-RC53-HOLD)'
/** The direction-only hold's mode: `held` (D2-40, the draw the unknown, never below 0) or `floating` (draw 0, p live). */
export type MpHoldMode = 'held' | 'floating'
/** One switch of the hold, logged at the accepted state it was decided on. */
export interface MpHoldSwitch { readonly t_s: number; readonly direction: 'held-to-floating' | 'floating-to-held'; readonly pressure_Pa: number; readonly rate_mol_per_s: number }
/** D2-66's switch rule, evaluated only at an accepted state (its mode then fixed for every evaluation of the next step):
 * held → floating when the hold's rate there is below 0 (it would need an inflow); floating → held when p is at or above
 * the set point and the rate there is ≥ 0. `rate()` is asked only when it decides. No value beyond the set point (a
 * block reference) and the sign of the rate: while floating, p falls from the held value and must rise back to the
 * set point before the hold resumes, so a sign change of the rate alone does not switch back (no chatter). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
export const mpHoldNext = (mode: MpHoldMode, pressure_Pa: number, setPoint_Pa: number, rate: () => number): { readonly mode: MpHoldMode; readonly rate_mol_per_s?: number } => {
  if (mode === 'held') { const r = rate(); return { mode: r < 0 ? 'floating' : 'held', rate_mol_per_s: r } }
  if (pressure_Pa < setPoint_Pa) return { mode }
  const r = rate()
  return { mode: r >= 0 ? 'held' : 'floating', rate_mol_per_s: r }
}

/** An F0 node's held (p, T): its outlet state in the field hot reference at the point, else (20VA001, absent there) its
 * outlet in op01-hot-reference at Silvia's point. */
// spec: model/hot-reference.md#hot-reference-point-and-field-life-points
export const heldStateAt = (node: string, pointId: string, silviaPoint: string): { readonly pressure_Pa: number; readonly temperature_K: number } => {
  const at = (op01FieldHotReference.get('fieldStreams') as ReadonlyArray<{ tag: string; pointId: string; pressure_Pa: number; temperature_K: number }>).find(s => s.tag === `OP01.S.${node}` && s.pointId === pointId)
    ?? op01HotReference.get('streams').find(s => s.tag === node && s.fieldLifePoint === silviaPoint && s.streamId !== 'wells-inlet')
  if (at === undefined) throw new Error(`unsupported: no held state of ${node} at ${pointId} (${silviaPoint})`)
  return { pressure_Pa: at.pressure_Pa, temperature_K: at.temperature_K }
}
/** Silvia's own feed (the S1 boundary stream at Silvia's point) into its entry node, at that node's held state. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const silviaFeedAt = (feed: { readonly streamId: string; readonly fieldLifePoint: string }, pointId: string, table: PropertyTableS2) => {
  const stream = one(op01HotReference.get('streams'), s => s.streamId === feed.streamId && s.fieldLifePoint === feed.fieldLifePoint, `op01-hot-reference#streams[streamId=${feed.streamId},fieldLifePoint=${feed.fieldLifePoint}]`)
  const face = faceOf(table, `OP01.S.${stream.tag}`), moles = molesOf(stream.massFlow_kg_per_s, stream.moleFraction_mol_per_mol), at = heldStateAt(stream.tag, pointId, feed.fieldLifePoint)
  return { node: stream.tag, moles, face, state: stateAtPT(face, moles, at.pressure_Pa, at.temperature_K, false) }
}
