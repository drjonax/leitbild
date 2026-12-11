// The F1 train subsystem (NUM, join; interface by SE at plan-RC-03, body in code-subsystem-f1): wires inventory,
// valves, measurement, controllers and alarms behind `PlatformSubsystem`. Scan order is
// op01-icss#logicNodes[PCS-1].scanOrder; the members RC-03 uses are queued writes, `loops` and `alarms` (measurement
// samples first); the others stay empty and are named in one refusal list. The F1 checkpoint is parked (RC-40):
// `checkpoint()` and a `start` raise `unsupported`.
import type { HeldDropValve } from '../equipment/valve.ts'
import type { VesselGeometry } from '../equipment/vessel.ts'
import type { F1StateLayout } from '../inventory/inventory.ts'
import type { LevelLoop } from '../logic/controllers.ts'
import type { LogicInputs } from '../logic/inputs.ts'
import type { AlarmRecord } from '../logic/alarms.ts'
import type { VolumeFace } from '../properties/node-split.ts'
import type { PlatformSubsystem, SubnetworkPort, SubsystemCheckpoint } from './subsystem.ts'
import type { Train } from './train/topology.ts'

/** Component flows into the train's entry at t_s, mol/s, op01-fluid-basis#components order (kernel/case/field.ts). */
export type BoundarySource = (t_s: number) => Float64Array

export interface F1TrainConfig {
  readonly plantId: string
  readonly ports: ReadonlyArray<SubnetworkPort>
  readonly train: Train
  readonly logic: LogicInputs
  readonly layout: F1StateLayout
  /** One per inventory of `layout`, same order. */
  readonly vessels: ReadonlyArray<{ readonly volumeId: string; readonly face: VolumeFace; readonly geometry: VesselGeometry }>
  /** One per valve of `layout`, same order. */
  readonly valves: ReadonlyArray<HeldDropValve>
  readonly loops: ReadonlyArray<LevelLoop>
  /** The MA records of the alarms in scope (the six 20VA001 LAH/LAL and the PAH). */
  readonly alarms: ReadonlyArray<AlarmRecord>
  readonly boundary: BoundarySource
  readonly scanPeriod_s: number
  readonly start?: SubsystemCheckpoint | undefined
}

/** `PlatformSubsystem` with `acknowledge` present, plus the start residual f(y₀) for the receipt. */
export interface F1TrainSubsystem extends PlatformSubsystem {
  readonly acknowledge: NonNullable<PlatformSubsystem['acknowledge']>
  readonly startResidual: () => Float64Array
}

/** The members of `scanOrder` F1-RC03 does not build (each runs empty and is listed in the receipt). */
// spec: model/computational-design-review.md#grid-rule-evaluation-order-and-scanorder
export const unbuiltScanMembers = (scanOrder: ReadonlyArray<string>): ReadonlyArray<string> => {
  throw new Error('unsupported: unbuiltScanMembers is built in code-subsystem-f1')
}

// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createF1TrainSubsystem = (config: F1TrainConfig): F1TrainSubsystem => {
  throw new Error('unsupported: createF1TrainSubsystem is built in code-subsystem-f1')
}
