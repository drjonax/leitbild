// The F0 train with several entries and boundary nodes (NUM, body in case-RC-47; interface by SE, xbuild 2026-12-12-s2,
// split out of train/ per REL plan-rc47). The Silvia train beyond 20VA002 stays F0 (Q2): split nodes at held p, T as
// S1 (train/topology.ts, train/solve.ts unchanged), entered by (i) the Silvia boundary stream into 20VA001, (ii)
// 20VA002's gas, oil and water outflows at the F0 network's held downstream pressure, and (iii) 20PV5001's gas into
// 27VG001; the streams routed to `OP01.S.20VA002` leave as `f0-to-f2` crossings. Each held-T node carries its implied
// heat, so the silvia-train energy closes by construction (logged as `f0HeldTemperatureHeat_W`). Faces come from an
// injected provider (the S2 face at RF-1, D2-11).
import type { F0BoundaryCrossing, F0BoundaryVolumeId } from '../../inventory/f2-types.ts'
import type { PropertyFace } from '../../properties/face.ts'
import { unsupported } from '../../unsupported.ts'
import type { Train } from './topology.ts'

const unit = 'case-RC-47 (train boundary)'

/** One entry into the F0 train: component flows, mol/s, and their enthalpy flow, W, into node `to`. */
export interface TrainEntry {
  readonly streamId: string
  readonly to: string
  readonly component_mol_per_s: Float64Array
  readonly enthalpy_W: number
}

/** The F0 solve with its boundary nodes: crossings back to F2, the held-T heat per node, machine work and cooler duty
 * (explicit energy terms of the silvia-train segment). */
export interface F0Solution {
  readonly crossings: ReadonlyArray<F0BoundaryCrossing>
  readonly heldTemperatureHeat_W: ReadonlyArray<{ readonly nodeId: string; readonly W: number }>
  readonly machineWork_W: number
  readonly coolerDuty_W: number
}

/** The face provider the F0 nodes read (the S2 face per volume at RF-1; the S1 adapter is untouched). */
export type TrainFaceProvider = (volumeId: string) => PropertyFace

/** F0 train solved with several entries; nodes in `boundaries` are external (their inflows leave as crossings). */
// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: systems/separation/train-overview.md#topology-and-interfaces
// spec: systems/gas-compression/train-overview.md#topology-and-interfaces
export const solveF0WithBoundaries = (train: Train, entries: ReadonlyArray<TrainEntry>, boundaries: ReadonlyArray<F0BoundaryVolumeId>, faces: TrainFaceProvider): F0Solution =>
  unsupported(unit, `solveF0WithBoundaries(${entries.length} entries, ${boundaries.join(', ')}, ${typeof faces})`)
