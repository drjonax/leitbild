// The block values the S1 train reads, gathered once (NUM). Functions take this record so that a test
// can feed a changed element; production reads it from blocks/ only.
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01SAntiSurge } from '../../blocks/op01-s-anti-surge.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SScrubbersCoolers } from '../../blocks/op01-s-scrubbers-coolers.ts'
import { op01SSeparation } from '../../blocks/op01-s-separation.ts'
import type { PropertyTable } from '../properties/table-reader.ts'
import { molarMassesAtPin } from '../properties/molar-mass.ts'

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
  readonly trainArrangement: ReadonlyArray<CompressionStage>
  readonly headers: ReadonlyArray<{ headerId: string; connects: ReadonlyArray<string> }>
  readonly scrubbers: ReadonlyArray<{ tag: string; liquidTo: string }>
  /** Valves that return flow upstream: the manipulated valves of the minimum-flow loops and the machines' recycle valves. */
  readonly recycleValveTags: ReadonlyArray<string>
  /** op01-s-anti-surge#machines: each machine's stage and recycle valve. */
  readonly machineRecycles: ReadonlyArray<{ readonly stageId: string; readonly recycleValveTag: string }>
  /** The manipulated valves of the loops whose set point is a machine's minimum continuous flow. */
  readonly minimumFlowValveTags: ReadonlyArray<string>
  /** The separation stage a minimum-flow recycle returns to (W-13). */
  readonly minimumFlowReturnStage: string
  /** Per component, kg/mol, in component order. */
  readonly molarMass_kg_per_mol: Float64Array
  /** The S1 property table (receipt:phase-properties-table-s1): each split node's K-value set (D-17). An input of the
   * field (fieldFromPlatforms' `propertyTable`), never loaded here (SE-27). */
  readonly propertyTable: PropertyTable
}

export interface CompressionStage {
  readonly stageId: string; readonly machineTag: string; readonly suctionScrubberTag: string
  readonly recycleCoolerTag?: string | undefined; readonly suctionCoolerTag?: string | undefined; readonly recycleReturnTo?: string | undefined
  readonly suctionFrom: ReadonlyArray<string>; readonly dischargeTo: ReadonlyArray<string>
}

// A loop whose set point is a machine's minimum continuous flow manipulates a recycle (minimum-flow) valve.
const minimumFlowRef = /\.minimumContinuousFlow_m3_per_s$/
/** W-13: no block names where a minimum-flow recycle returns. The booster pumps draw the LP liquid and 20FV4001
 * "returns the difference to the LP" (model/hot-reference.md, Duty booster pump), so the join is kept here as data. */
const minimumFlowReturnStage = 'lp'

/** The S1 train at a field-life point (the port feed's), entered by the own-entry boundary stream, read with `propertyTable`. */
export const trainInputsAt = (entryStreamId: string, fieldLifePoint: string, propertyTable: PropertyTable): TrainInputs => {
  const equipment: ReadonlyArray<EquipmentElement> = op01HotReference.get('equipment')
  const atPoint = <T extends { fieldLifePoint: string }>(items: ReadonlyArray<T>) => items.filter(item => item.fieldLifePoint === fieldLifePoint)
  const streams: ReadonlyArray<StreamElement> = atPoint(op01HotReference.get('streams'))
  const minimumFlowTags = op01LoopsSeparation.get('loops').flatMap(loop => (minimumFlowRef.test(loop.setPointRef) ? loop.manipulatedTags : []))
  const machines = op01SAntiSurge.get('machines').map(({ stageId, recycleValveTag }) => ({ stageId, recycleValveTag }))
  return {
    components: op01FluidBasis.get('components'),
    fieldLifePoint,
    entryStreamId,
    streams,
    equipment: atPoint(equipment),
    stages: op01SSeparation.get('stages'),
    trainArrangement: op01SCompression.get('trainArrangement'),
    headers: op01SCompression.get('headers'),
    scrubbers: op01SScrubbersCoolers.get('scrubbers'),
    recycleValveTags: [...minimumFlowTags, ...machines.map(machine => machine.recycleValveTag)],
    machineRecycles: machines,
    minimumFlowValveTags: minimumFlowTags,
    minimumFlowReturnStage,
    molarMass_kg_per_mol: molarMassesAtPin(),
    propertyTable,
  }
}
