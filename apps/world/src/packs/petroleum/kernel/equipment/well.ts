// Carl-Gustaf producers (FA, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2). Algebraic, no state: each
// producer is a quasi-steady point on `op01-cg-wells#deliverabilityCurvePlateau` (interpolated linearly in rate between
// flowing points, never extrapolated), solved with its choke inside the right-hand side against the live manifold
// pressure. Valid for changes slower than `#tubingTransitTimeOperating_s`; RC-13 and RC-14 state whether they are.
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { Choke, ChokeCurveProps, ChokeRegime } from './choke.ts'

/** One producer as the curve gives it: flowing wellhead pressure and temperature against rate. */
export interface Well {
  readonly wellId: string
  readonly chokeTag: string
  /** Flowing points of the curve in rate order, as the block states them. */
  readonly curve: ReadonlyArray<{ readonly rate_Sm3_per_s: number; readonly wellheadPressure_Pa: number; readonly wellheadTemperature_K: number }>
  /** Wellstream composition (FL-CG-A with W-COND), op01-fluid-basis#components order. */
  readonly moleFraction_mol_per_mol: ReadonlyArray<number>
}

/** The well-and-choke point at a choke travel and manifold state; `flow` enters the manifold. */
export interface WellPoint {
  readonly wellId: string
  readonly rate_Sm3_per_s: number
  readonly wellheadPressure_Pa: number
  readonly wellheadTemperature_K: number
  readonly regime: ChokeRegime
  readonly flow: InventoryFlow
}

/** The producer's curve from `op01-cg-wells` at the instance's operating point. */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellAtPoint = (wellId: string, fieldLifePoint: string): Well =>
  unsupported('case-RC-47 (well)', `wellAtPoint(${wellId}, ${fieldLifePoint})`)

/** Per flowing curve point, the choke inlet properties on the `cg-wellstream` face (once, at init; plan-RC-47 Wells). */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellCurveProps = (well: Well, face: PropertyFace): ReadonlyArray<ChokeCurveProps> =>
  unsupported('case-RC-47 (well)', `wellCurveProps(${well.wellId}, ${face.volumeId})`)

/** Rate q with choke flow(wellhead(q), manifold, travel) = q; zero when the choke or a tree valve is shut. A rate
 * outside the curve's flowing points raises `unsupported` (no extrapolation). */
// spec: systems/wells/carl-gustaf-wells.md#equations-and-validity
export const wellPoint = (well: Well, curve: ReadonlyArray<ChokeCurveProps>, choke: Choke, travel_fraction: number, manifold: FlashState): WellPoint =>
  unsupported('case-RC-47 (well)', `wellPoint(${well.wellId}, ${curve.length} curve points, ${choke.tag}, ${travel_fraction}, ${manifold.pressure_Pa})`)
