// Builds the kernel field from the compiled scenario's platform data (NUM, owner decision 1): one subsystem per
// platform instance; the S1 train on the instance whose process is 's1-train', fed at its own-entry port.
import { logicInputsAtPin } from '../logic/inputs.ts'
import { createField, type Field } from '../network/field.ts'
import { trainInputsAtPin } from '../network/inputs.ts'
import { createIdleSubsystem, createTrainSubsystem, type PortState, type SubsystemCheckpoint } from '../network/subsystem.ts'
import { assembleTrain } from '../network/topology.ts'

/** What the kernel needs of a compiled platform instance; the scenario codec's packData carries these fields. */
export interface PlatformInstance {
  readonly plantId: string
  readonly process: 's1-train' | 'none'
  readonly ports: ReadonlyArray<PortState & { readonly feed?: { readonly streamId: string } | undefined }>
}

export interface FieldOptions {
  readonly alarmIds: ReadonlyArray<string>
  readonly checkpoints?: Readonly<Record<string, SubsystemCheckpoint>> | undefined
}

// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const fieldFromPlatforms = (platforms: ReadonlyArray<PlatformInstance>, options: FieldOptions): Field => {
  const logic = logicInputsAtPin()
  return createField(platforms.map(platform => {
    const start = options.checkpoints?.[platform.plantId]
    if (platform.process === 'none') return createIdleSubsystem(platform.plantId, platform.ports, start)
    const entries = platform.ports.filter(port => port.usedInS1 && port.feed !== undefined)
    if (entries.length !== 1) throw new Error(`unsupported: ${platform.plantId} needs exactly one fed inlet port in S1, found ${entries.length}`)
    const train = assembleTrain(trainInputsAtPin(entries[0]!.feed!.streamId))
    return createTrainSubsystem({ plantId: platform.plantId, ports: platform.ports, train, logic, alarmIds: options.alarmIds, start })
  }), [])
}
