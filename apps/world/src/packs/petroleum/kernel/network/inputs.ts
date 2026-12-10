// The block values the S1 train reads, gathered once (NUM). Functions take this record so that a test
// can feed a changed element; production reads it from blocks/ only.
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { one } from '../../blocks/reader.ts'
import { op01SAntiSurge } from '../../blocks/op01-s-anti-surge.ts'
import { op01SCompression } from '../../blocks/op01-s-compression.ts'
import { op01SScrubbersCoolers } from '../../blocks/op01-s-scrubbers-coolers.ts'
import { op01SSeparation } from '../../blocks/op01-s-separation.ts'
import { molarFlowOf, molarMassesAtPin } from '../properties/molar-mass.ts'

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
  /** The recycle streams of the point (`<valveTag>-recycle`), each routed; imposed at F0 (owner Q7). */
  readonly recycles: ReadonlyArray<ImposedRecycle>
}

export interface CompressionStage {
  readonly stageId: string; readonly machineTag: string; readonly suctionScrubberTag: string
  readonly recycleCoolerTag?: string | undefined; readonly suctionCoolerTag?: string | undefined; readonly recycleReturnTo?: string | undefined
  readonly suctionFrom: ReadonlyArray<string>; readonly dischargeTo: ReadonlyArray<string>
}

/** A recycle stream at its hot-reference flow and composition: drawn from an outlet stream (the machine's or pump's
 * flow), returned into a split node. `moles` are its component flows, mol/s. */
export interface ImposedRecycle {
  readonly valveTag: string
  readonly streamId: string
  readonly drawnFrom: string
  readonly returnTo: string
  readonly moles: Float64Array
}

// A loop whose set point is a machine's minimum continuous flow manipulates a recycle (minimum-flow) valve.
const minimumFlowRef = /\.minimumContinuousFlow_m3_per_s$/
const recycleSuffix = '-recycle'
/** The booster pumps' minimum-flow recycle returns to the LP separator, whose liquid the pumps draw
 * (model/hot-reference.md, Duty booster pump: "20FV4001 returns the difference to the LP"). */
const minimumFlowReturnStage = 'lp'

const isGasStream = (stream: StreamElement): boolean => stream.vapourFraction_mol_per_mol === 1
const outletOf = (streams: ReadonlyArray<StreamElement>, tag: string, gas: boolean, point: string): string =>
  one(streams, stream => stream.tag === tag && isGasStream(stream) === gas, `${gas ? 'gas' : 'liquid'} outlet of ${tag} at ${point}`).streamId

/** Where a recycle valve draws and returns: a machine's recycle (op01-s-anti-surge#machines) is its scrubber's gas,
 * returned through `recycleReturnTo` (a cooler) into the scrubber that cooler feeds; a minimum-flow valve draws the LP
 * liquid and returns it to the LP. A valve neither names is unroutable and raises. */
export const routeRecycle = (valveTag: string, minimumFlowTags: ReadonlyArray<string>, streams: ReadonlyArray<StreamElement>, point: string) => {
  const machine = op01SAntiSurge.get('machines').find(item => item.recycleValveTag === valveTag)
  if (machine !== undefined) {
    const stages: ReadonlyArray<CompressionStage> = op01SCompression.get('trainArrangement')
    const stage = one(stages, item => item.stageId === machine.stageId, `op01-s-compression#trainArrangement stage ${machine.stageId}`)
    const back = one(stages, item => stage.recycleReturnTo !== undefined && [item.recycleCoolerTag, item.suctionCoolerTag].includes(stage.recycleReturnTo), `stage whose cooler is ${stage.recycleReturnTo} (recycle of ${valveTag})`)
    return { drawnFrom: outletOf(streams, stage.suctionScrubberTag, true, point), returnTo: back.suctionScrubberTag }
  }
  if (!minimumFlowTags.includes(valveTag)) throw new Error(`unsupported: recycle valve ${valveTag} is routed by no machine of op01-s-anti-surge and no minimum-flow loop`)
  const lp = one(op01SSeparation.get('stages'), item => item.stageId === minimumFlowReturnStage, `separation stage ${minimumFlowReturnStage}`)
  return { drawnFrom: outletOf(streams, lp.vesselTag, false, point), returnTo: lp.vesselTag }
}

/** The S1 train at a field-life point (the port feed's), entered by the own-entry boundary stream. */
export const trainInputsAt = (entryStreamId: string, fieldLifePoint: string): TrainInputs => {
  const equipment: ReadonlyArray<EquipmentElement> = op01HotReference.get('equipment')
  const atPoint = <T extends { fieldLifePoint: string }>(items: ReadonlyArray<T>) => items.filter(item => item.fieldLifePoint === fieldLifePoint)
  const streams: ReadonlyArray<StreamElement> = atPoint(op01HotReference.get('streams'))
  const minimumFlowTags = op01LoopsSeparation.get('loops').flatMap(loop => (minimumFlowRef.test(loop.setPointRef) ? loop.manipulatedTags : []))
  const molarMass = molarMassesAtPin()
  const recycles = streams.filter(stream => stream.streamId === `${stream.tag}${recycleSuffix}`).map(stream => {
    const x = stream.moleFraction_mol_per_mol
    const scale = molarFlowOf(stream.massFlow_kg_per_s, x, molarMass) / x.reduce((total, value) => total + value, 0)
    return { valveTag: stream.tag, streamId: stream.streamId, ...routeRecycle(stream.tag, minimumFlowTags, streams, fieldLifePoint), moles: Float64Array.from(x, value => value * scale) }
  })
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
    recycleValveTags: [...minimumFlowTags, ...op01SAntiSurge.get('machines').map(machine => machine.recycleValveTag)],
    recycles,
  }
}
