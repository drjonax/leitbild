// The block values the S1 train reads, gathered once (NUM). Functions take this record so that a test
// can feed a changed element; production reads it from blocks/ only.
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01ReferenceConfigurations } from '../../blocks/op01-reference-configurations.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SScrubbersCoolers } from '../../blocks/op01-s-scrubbers-coolers.ts'
import { op01SSeparation } from '../../blocks/op01-s-separation.ts'

export interface StreamElement {
  readonly streamId: string
  readonly tag: string
  readonly fieldLifePoint: string
  readonly massFlow_kg_per_s: number
  readonly pressure_Pa: number
  readonly temperature_K: number
  readonly vapourFraction_mol_per_mol: number
  readonly gasMassFlow_kg_per_s: number
  readonly oilMassFlow_kg_per_s: number
  readonly aqueousMassFlow_kg_per_s: number
  readonly moleFraction_mol_per_mol: ReadonlyArray<number>
}

export interface EquipmentElement {
  readonly tag: string
  readonly fieldLifePoint: string
  readonly valveOpening_fraction?: number | undefined
  readonly setPoint_si?: number | undefined
}

export interface TrainInputs {
  readonly components: ReadonlyArray<string>
  readonly fieldLifePoint: string
  readonly entryStreamId: string
  readonly streams: ReadonlyArray<StreamElement>
  readonly equipment: ReadonlyArray<EquipmentElement>
  readonly stages: ReadonlyArray<{ stageId: string; vesselTag: string; gasTo?: string | undefined; oilTo?: string | undefined; waterTo?: string | undefined }>
  readonly trainArrangement: ReadonlyArray<{ stageId: string; machineTag: string; suctionScrubberTag: string; suctionFrom: ReadonlyArray<string>; dischargeTo: ReadonlyArray<string> }>
  readonly headers: ReadonlyArray<{ headerId: string; connects: ReadonlyArray<string> }>
  readonly scrubbers: ReadonlyArray<{ tag: string; liquidTo: string }>
}

/** The S1 train at op01-reference-configurations#s1FieldLifePoint, entered by the own-entry boundary stream. */
export const trainInputsAtPin = (entryStreamId: string): TrainInputs => {
  const fieldLifePoint = op01ReferenceConfigurations.get('s1FieldLifePoint')
  const atPoint = <T extends { fieldLifePoint: string }>(items: ReadonlyArray<T>) => items.filter(item => item.fieldLifePoint === fieldLifePoint)
  return {
    components: op01FluidBasis.get('components'),
    fieldLifePoint,
    entryStreamId,
    streams: atPoint(op01HotReference.get('streams')),
    equipment: atPoint(op01HotReference.get('equipment') as ReadonlyArray<EquipmentElement>),
    stages: op01SSeparation.get('stages'),
    trainArrangement: op01SCompression.get('trainArrangement'),
    headers: op01SCompression.get('headers'),
    scrubbers: op01SScrubbersCoolers.get('scrubbers'),
  }
}
