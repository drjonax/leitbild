// F2 state layout and ownership (SE with NUM, xbuild 2026-12-12-s2, unit `interfaces`; bodies in case-RC-47). One
// conserved state per inventory: component moles N[i] (op01-fluid-basis#components order) and internal energy U; p
// and T come from (N, U, V) by the UV solve on the volume's face (properties/uv.ts). The F1 layout (inventory.ts) is
// unchanged and stays F1's.
//
// y slice of an F2 subsystem (platform or connection), in this order:
//   per inventory (subsystem order): N[0..nc), U, then bay_mol for a 'weir-vessel' (the F1 OE-07 partition kept);
//   per line face (cell order): W_f, mixture mass flow, kg/s, positive downstream (OE-14);
//   per valve with a travel (subsystem order): hStar, h when `positioner`, else h alone.
// Owners (only the owner writes the derivative or value):
//   N, U, bay_mol: the inventory (sum of the flows its links, wells, faces and boundary crossings deliver) | W_f: the
//   line face (equipment/line.ts) | hStar, h: the valve's module (valve.ts, choke.ts, on-off-valve.ts) | demand: logic
//   (held between scans) | HX-6 duty: heater.ts, algebraic, no state; a trip sets it to 0 | wells: well.ts, algebraic,
//   no state | F0 train beyond 20VA002: the S1 network at held p and T (F0Boundary) | CA state, alarms: logic.
import type { FlashState } from '../properties/uv.ts'

/** Model fidelity (plan.md): F0 split nodes, F1 inventories at held p, F2 N and U per inventory with live p. */
export type Fidelity = 'F0' | 'F1' | 'F2'

/** The four F2 inventory kinds. `vessel`: three-phase, no weir (20VA005, 2:1 heads); `weir-vessel`: the F1 weir vessel
 * with U added (20VA002 at F2); `pipe-cell`: OE-13 line cell; `manifold`: the CG production manifold (OE-01 to OE-03). */
export type F2InventoryKind = 'vessel' | 'weir-vessel' | 'pipe-cell' | 'manifold'

export interface F2InventoryLayout {
  readonly volumeId: string
  readonly kind: F2InventoryKind
  /** Index of N[0] in the subsystem's slice; U at offset + nc; bay_mol at offset + nc + 1 for a weir vessel. */
  readonly offset: number
  readonly nc: number
  /** Rigid volume, m3 (vessel geometry, cell A·dx, manifold block volume). */
  readonly volume_m3: number
}

export interface F2FaceLayout { readonly faceId: string; readonly offset: number }

export interface F2ValveLayout {
  readonly valveTag: string
  readonly offset: number
  /** hStar, h (CA valves with a positioner lag) or h alone (chokes: lag cut by REL; on-off valves: rate-limited). */
  readonly positioner: boolean
}

export interface F2StateLayout {
  readonly inventories: ReadonlyArray<F2InventoryLayout>
  readonly faces: ReadonlyArray<F2FaceLayout>
  readonly valves: ReadonlyArray<F2ValveLayout>
  readonly size: number
}

/** An inventory evaluated at y: the UV state, plus levels for a vessel (OE-05; OE-07 for a weir vessel). */
export interface F2InventoryView {
  readonly volumeId: string
  readonly kind: F2InventoryKind
  readonly state: FlashState
  readonly levels_m?: { readonly level: number; readonly interfaceLevel: number; readonly oilBayLevel?: number } | undefined
}

/** A flow into an inventory (negative: out of it): component moles and the enthalpy it carries, signed alike. */
export interface InventoryFlow {
  readonly component_mol_per_s: Float64Array
  readonly enthalpy_W: number
}

/** Logic to network write port: a valve's demanded travel, applied at the scan and held to the next (zero-order hold).
 * CA outputs (through split ranges) and, from RC-53, safety-node final-element demands (0 or 1) use it. */
export interface ValveDemandPort { readonly setDemand: (valveTag: string, demand_fraction: number) => void }

/** Logic to network write port: HX-6 tripped (duty 0) or not, from RC-53. */
export interface HeaterTripPort { readonly setTripped: (heaterTag: string, tripped: boolean) => void }

/** D2-08 reason, verbatim; the gate shows `green (boundary-limited)` / `green-ref (boundary-limited)`. */
export const boundaryLimitedReason = 'flow across the F0 boundary at 20VA002'

/** The F2/F0 boundary nodes of RF-1 (D2-08, D2-12): 20VA002 (its outlets and the train's returns) and 27VG001 (the inlet
 * gas from 20PV5001, the second crossing). */
export type F0BoundaryVolumeId = 'OP01.S.20VA002' | 'OP01.S.27VG001'

/** The reason a key reading each node's crossings carries (D2-12 extends D2-08's label to 27VG001). */
export const boundaryLimitedReasons: Readonly<Record<F0BoundaryVolumeId, string>> = {
  'OP01.S.20VA002': boundaryLimitedReason,
  'OP01.S.27VG001': 'flow across the F0 boundary at 27VG001 (20PV5001 gas, D2-12)',
}

/** One stream crossing the F2/F0 boundary. `f2-to-f0`: an F2 outflow at live F2 pressure against F0's held downstream
 * pressure (20VA002's outlets; 20PV5001's gas into 27VG001); `f0-to-f2`: the F0 train's streams into 20VA002 (the HP
 * oil, the scrubber liquid with `liquidTo: 20VA002`) at the F0 network's flows and held T. Held per accepted step in
 * integration (zero-order hold); solved inside f in the steady residual. */
export interface F0BoundaryCrossing {
  readonly volumeId: F0BoundaryVolumeId
  readonly streamId: string
  readonly direction: 'f2-to-f0' | 'f0-to-f2'
  readonly flow: InventoryFlow
}

/** The F0 boundary of the Silvia train (Q2, D2-08, D2-12). Every key that reads a crossing carries
 * `boundaryLimited: true` (plan-RC lists the keys per case). */
export interface F0Boundary {
  readonly volumeIds: ReadonlyArray<F0BoundaryVolumeId>
  /** The crossings at the last evaluation. */
  readonly crossings: () => ReadonlyArray<F0BoundaryCrossing>
}

/** The layout of the given inventories, line faces and valves. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const f2StateLayout = (inventories: ReadonlyArray<Omit<F2InventoryLayout, 'offset'>>, faceIds: ReadonlyArray<string>, valves: ReadonlyArray<Omit<F2ValveLayout, 'offset'>>): F2StateLayout => {
  let offset = 0
  const laid = inventories.map(inventory => {
    if (!(Number.isInteger(inventory.nc) && inventory.nc > 0 && inventory.volume_m3 > 0)) throw new Error(`unsupported: inventory ${inventory.volumeId} with ${inventory.nc} components in ${inventory.volume_m3} m3`)
    const at = { ...inventory, offset }
    offset += inventory.nc + 1 + (inventory.kind === 'weir-vessel' ? 1 : 0)
    return at
  })
  const faces = faceIds.map(faceId => ({ faceId, offset: offset++ }))
  const laidValves = valves.map(valve => {
    const at = { ...valve, offset }
    offset += valve.positioner ? 2 : 1
    return at
  })
  const ids = [...laid.map(i => i.volumeId), ...faceIds, ...valves.map(v => v.valveTag)]
  if (new Set(ids).size !== ids.length) throw new Error(`unsupported: an id is laid out twice in ${ids.join(', ')}`)
  return { inventories: laid, faces, valves: laidValves, size: offset }
}

/** dN, dU into dy from the inflows (each signed, into the inventory); outflows by phase are inflows with negative
 * sign at the drawn phase's composition and molar enthalpy (OE-01, OE-02; rigid V, so no p dV term). A weir vessel
 * also takes dBay = weir overflow − oil draw, mol/s (OE-07, as at F1); any other kind refuses `bay_mol_per_s`. */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const f2InventoryDerivative = (layout: F2InventoryLayout, flows: ReadonlyArray<InventoryFlow>, dy: Float64Array, bay_mol_per_s?: number): void => {
  const { offset, nc } = layout
  if ((layout.kind === 'weir-vessel') !== (bay_mol_per_s !== undefined)) throw new Error(`unsupported: bay flow ${bay_mol_per_s} for ${layout.kind} ${layout.volumeId} (only a weir vessel has a bay, and it needs one)`)
  for (let i = 0; i <= nc; i++) dy[offset + i] = 0
  for (const flow of flows) {
    if (flow.component_mol_per_s.length !== nc) throw new Error(`unsupported: a flow over ${flow.component_mol_per_s.length} components into ${layout.volumeId} of ${nc}`)
    for (let i = 0; i < nc; i++) dy[offset + i]! += flow.component_mol_per_s[i]!
    dy[offset + nc]! += flow.enthalpy_W
  }
  if (bay_mol_per_s !== undefined) dy[offset + nc + 1] = bay_mol_per_s
}
