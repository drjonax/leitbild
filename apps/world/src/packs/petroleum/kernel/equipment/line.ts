// The interfield line as one inventory (FA, body in code-line, case-RC-47; interface by SE, xbuild 2026-12-12-s2).
// OE-13 cells (N, U per cell, vessel split), OE-14 dynamic face momentum dW_f/dt (REL: no quasi-steady form) with the
// drift form of slip (HY-7: the selected closure per face class only), OE-15 valve end links to the CG manifold and the
// slug catcher, OE-16 heat loss to sea for submerged cells, adiabatic above. No wall heat capacity. E-12 (donor switch)
// is reported per face for counting, never located. E-13 is a `line-cell-liquid-full` validity event.
import type { LineClosureInputs } from '../../blocks/line-closure-inputs.ts'
import type { InventoryFlow } from '../inventory/f2-types.ts'
import type { PropertyFace } from '../properties/face.ts'
import type { FlashState } from '../properties/uv.ts'
import { unsupported } from '../unsupported.ts'
import type { MultiphaseLaw } from './choke.ts'

const unit = 'code-line, case-RC-47'

/** The item's parameters as read for the line (op01-c-multiphase-pipeline via the item's references; derived fields
 * from their sources: design pressure from the stack, end depths from op01-site-seabed). */
export interface LineParameters {
  readonly itemId: string
  readonly routeLength_m: number
  readonly innerDiameter_m: number
  readonly overallHeatTransferCoefficient_W_per_m2_K: number
  readonly seaTemperature_K: number
  readonly fromEndWaterDepth_m: number
  readonly toEndWaterDepth_m: number
  /** Per end, as `op01-c-multiphase-pipeline#risers` states it (type and topsides elevation). */
  readonly risers: ReadonlyArray<{ readonly end: 'from' | 'to'; readonly riserType: string; readonly topsidesElevation_m: number }>
  /** Topsides spool lengths: `lineClosureInputs.topsidesSpool_m` (D2-09; CR-38 asks for a block). */
  readonly spoolLength_m: { readonly from: number; readonly to: number }
}

export interface LineCell { readonly cellId: string; readonly length_m: number; readonly volume_m3: number; readonly elevation_m: number; readonly submerged: boolean }

/** HY-7 face class: tabulated wavy-stratified drift (a) on seabed faces, Nicklin (b) on riser faces. */
export type FaceClass = 'seabed' | 'riser'

/** Face f joins cells `from` and `from + 1`; a valve at the face (riser and inlet ESDV) adds to its friction and,
 * closed (E-2), makes it a wall: W_f = 0 and held. */
export interface LineFace { readonly faceId: string; readonly from: number; readonly length_m: number; readonly sinTheta: number; readonly faceClass: FaceClass; readonly valveTag?: string | undefined }

/** OE-15: a valve link between a platform volume and an end cell (departing ESDV + 15 m spool at CG, 20HV5001 at
 * Silvia). Both RF-1 links are two-phase, so the link takes choke.ts's multiphase law (HY-4; W2-15, CR-39): the
 * series coefficient 1/C² = Σ 1/C_k² of the valve C and the spool's C = A√(2/K), and C_dA_t = C/√2 (W2-14). */
export interface EndLink {
  readonly end: 'from' | 'to'
  readonly valveTag: string
  readonly volumeId: string
  readonly pipeLength_m: number
  /** C of the elements in series, m2 (1/C² summed at full travel of the valve; the valve's characteristic scales its own C). */
  readonly seriesCoefficient_m2: number
  readonly throatArea: 'C/sqrt2 (W2-14)'
  /** HEM critical pressure ratio at the point, computed once at init (the wells' argmax code); a drop at or past it
   * raises `unsupported` (REL: subcritical HEM only). */
  readonly hemCriticalRatio_fraction: number
}

export interface LineGeometry {
  readonly itemId: string
  readonly innerDiameter_m: number
  readonly area_m2: number
  readonly cells: ReadonlyArray<LineCell>
  readonly faces: ReadonlyArray<LineFace>
  readonly links: readonly [EndLink, EndLink]
  readonly overallHeatTransferCoefficient_W_per_m2_K: number
  readonly seaTemperature_K: number
}

/** Phase flows through a face, positive downstream, each at its donor's phase composition and enthalpy. */
export interface FaceFlux {
  readonly gas: InventoryFlow
  readonly liquid: InventoryFlow
  readonly mixtureFlux_m_per_s: number
  readonly drift_m_per_s: number
  /** The donor sides; a change between accepted steps is one E-12 crossing (counted, not located). */
  readonly donor: { readonly convective: 'from' | 'to'; readonly drift: 'from' | 'to' }
}

/** Cells and faces along the route, the cell grid per section from `lineClosureInputs.cells` (D2-09; N = 60 in RC-47). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: connections/multiphase-pipeline.md#equations-and-validity
export const lineGeometry = (parameters: LineParameters, cells: LineClosureInputs['cells']): LineGeometry =>
  unsupported(unit, `lineGeometry(${parameters.itemId}, ${cells.seabed} seabed cells)`)

/** HY-7 drift velocity s at a face, m/s, from its class's selected closure. */
// spec: model/hydraulics.md#hy-7-drift-closure-for-oe-14
export const driftVelocity = (faceClass: FaceClass, liquidFraction: number, mixtureFlux_m_per_s: number, sinTheta: number): number =>
  unsupported(unit, `driftVelocity(${faceClass}, ${liquidFraction}, ${mixtureFlux_m_per_s}, ${sinTheta})`)

/** OE-14 phase flows at face f for mixture mass flow W (kg/s) between the cell states a (from) and b (to). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
export const faceFlux = (face: LineFace, area_m2: number, a: FlashState, b: FlashState, W_kg_per_s: number): FaceFlux =>
  unsupported(unit, `faceFlux(${face.faceId}, ${area_m2}, ${a.pressure_Pa}, ${b.pressure_Pa}, ${W_kg_per_s})`)

/** OE-14 dW_f/dt, kg/s2; a closed face valve returns 0 with W held at 0 (E-2). `travel` is the face valve's, if any. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: model/operating-equations.md#stiffness-and-integration-of-the-line
export const faceMomentumDerivative = (face: LineFace, geometry: LineGeometry, a: FlashState, b: FlashState, W_kg_per_s: number, travel?: number): number =>
  unsupported(unit, `faceMomentumDerivative(${face.faceId}, ${geometry.itemId}, ${a.pressure_Pa}, ${b.pressure_Pa}, ${W_kg_per_s}, ${travel})`)

/** OE-16 heat loss of a cell to sea, W (positive out); 0 above the sea surface. */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
export const cellHeatLoss = (geometry: LineGeometry, cell: LineCell, temperature_K: number): number =>
  unsupported(unit, `cellHeatLoss(${geometry.itemId}, ${cell.cellId}, ${temperature_K})`)

/** OE-15 link flow from `upstream` to `downstream` (mixture at in-situ fractions, no slip in a valve), by the law the
 * upstream gas mass fraction selects; γ from the upstream face's `gasGammaAt` (D2-13). 0 when the valve is closed;
 * Δp ≤ 0 raises `unsupported` (reverse flow and the low-drop branch are parked). */
// spec: model/operating-equations.md#s2-the-interfield-line-as-one-inventory
// spec: model/hydraulics.md#hy-4-multiphase-choke
export const endLinkFlow = (link: EndLink, upstream: { readonly state: FlashState; readonly face: PropertyFace }, downstream: FlashState, travel: number): { readonly flow: InventoryFlow; readonly law: MultiphaseLaw } =>
  unsupported(unit, `endLinkFlow(${link.valveTag}, ${upstream.state.pressure_Pa} on ${upstream.face.volumeId}, ${downstream.pressure_Pa}, ${travel})`)
