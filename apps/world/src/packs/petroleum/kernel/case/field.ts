// Builds the kernel field from the compiled scenario's platform data (NUM, owner decision 1): one subnetwork per
// platform instance; the S1 train on the instance whose process is 's1-train', fed at its own-entry port. The port
// feed is the one source of the field-life point and of the boundary rate.
import { one } from '../../blocks/reader.ts'
import { controlNodeScanPeriodAtPin, logicInputsAt } from '../logic/inputs.ts'
import { createField, type Field, type FieldCheckpoint } from '../network/field.ts'
import type { PropertyTable } from '../properties/table-reader.ts'
import { trainInputsAt } from '../network/inputs.ts'
import { createScanGridIntegrator } from '../network/integrator.ts'
import { createIdleSubsystem, createTrainSubsystem, type PortState } from '../network/subsystem.ts'
import type { BoundarySource } from '../network/subsystem-f1.ts'
import { assembleTrain } from '../network/train/topology.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'

/** The boundary rate at a fed port: the hot-reference stream's mass flow at the feed's point through the molar
 * masses, or a stated molar flow (a rate source, RC-03). */
export type RateSource = 'hot-reference' | { readonly molarFlow_mol_per_s: number }

export interface BoundaryFeed {
  readonly streamId: string
  readonly fieldLifePoint: string
  readonly rate: RateSource
}

/** What the kernel needs of a compiled platform instance; the scenario codec's packData carries these fields. */
export interface PlatformInstance {
  readonly plantId: string
  readonly process: 's1-train' | 'none'
  readonly ports: ReadonlyArray<PortState & { readonly feed?: BoundaryFeed | undefined }>
}

export interface FieldOptions {
  readonly alarmIds: ReadonlyArray<string>
  /** The property table every split node reads (loadPropertyTable(), once per caller; SE-27). */
  readonly propertyTable: PropertyTable
  /** A field checkpoint to continue from (Field.checkpoint()). */
  readonly start?: FieldCheckpoint | undefined
  /** Model fidelity (plan-RC-03). Omitted: the F0 path, unchanged; F1 is built in code-subsystem-f1. */
  readonly fidelity?: 'F0' | 'F1' | undefined
  /** F1 only: the boundary's component flows in time (the RC-03 surge, kernel/case/rc03.ts). */
  readonly boundary?: BoundarySource | undefined
}

const portOf = ({ portId, kind, usedInS1 }: PortState) => ({ portId, kind, usedInS1 })

// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const fieldFromPlatforms = (platforms: ReadonlyArray<PlatformInstance>, options: FieldOptions): Field => {
  if (options.fidelity === 'F1') throw new Error('unsupported: the F1 field is built in code-subsystem-f1')
  if (options.boundary !== undefined) throw new Error('unsupported at F0: a boundary source needs F1 inventories')
  const subnetworks = platforms.map(platform => {
    if (platform.process === 'none') return createIdleSubsystem(platform.plantId, platform.ports.map(portOf))
    const entries = platform.ports.filter(port => port.usedInS1 && port.feed !== undefined)
    if (entries.length !== 1) throw new Error(`unsupported: ${platform.plantId} needs exactly one fed inlet port in S1, found ${entries.length}`)
    const feed = entries[0]!.feed!
    const inputs = trainInputsAt(feed.streamId, feed.fieldLifePoint, options.propertyTable)
    const train = assembleTrain(inputs)
    const stream = one(inputs.streams, item => item.streamId === feed.streamId, `boundary stream ${feed.streamId} at ${feed.fieldLifePoint}`)
    const molarFlow = feed.rate === 'hot-reference'
      ? molarFlowOf(stream.massFlow_kg_per_s, stream.moleFraction_mol_per_mol, molarMassesAtPin())
      : feed.rate.molarFlow_mol_per_s
    const start = options.start?.subsystems[platform.plantId]
    if (options.start !== undefined && start === undefined) throw new Error(`unsupported: the checkpoint lacks platform ${platform.plantId}`)
    return createTrainSubsystem({
      plantId: platform.plantId,
      ports: platform.ports.map(port => (port === entries[0] ? { ...portOf(port), at: { kind: 'node' as const, id: train.entry.to } } : portOf(port))),
      train,
      logic: logicInputsAt(feed.fieldLifePoint),
      alarmIds: options.alarmIds,
      entryScale: molarFlow / stream.moleFraction_mol_per_mol.reduce((sum, x) => sum + x, 0),
      start,
    })
  })
  const properties = { tableId: options.propertyTable.id, tableSha256: options.propertyTable.sha256, kset: 'table-per-state' as const }
  return createField(subnetworks, [], { integrator: createScanGridIntegrator(controlNodeScanPeriodAtPin()), properties, start: options.start })
}
