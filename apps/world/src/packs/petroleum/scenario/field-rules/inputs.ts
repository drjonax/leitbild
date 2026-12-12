// The block values the S2 field rules read, gathered once (as scenario/inputs.ts for S1). Every rule takes this record
// as a parameter, so a test can feed a changed element; production reads the pin here. Absent is absent: a value no
// block holds is `undefined` here and the rule that needs it fails closed or records the row as not evaluated.
import { op01CMultiphasePipeline } from '../../blocks/op01-c-multiphase-pipeline.ts'
import { op01ConnectionItems } from '../../blocks/op01-connection-items.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01ProductionProfiles } from '../../blocks/op01-production-profiles.ts'
import { op01ProductionProfilesCg } from '../../blocks/op01-production-profiles-cg.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SSeparationS2 } from '../../blocks/op01-s-separation-s2.ts'
import { op01TemplateParameters } from '../../blocks/op01-template-parameters.ts'
import { op01TemplateParametersS2 } from '../../blocks/op01-template-parameters-s2.ts'
import { phasePropertiesTableS2Receipt } from '../../blocks/phase-properties-table-s2.ts'
import type { PropertyReceipt } from '../inputs.ts'

export type Range = readonly [number, number]
export type Template = 'silvia' | 'carl-gustaf'
export interface KindSpec {
  readonly connectionKind: string
  readonly endpoints: Readonly<Record<'from' | 'to', { readonly template: string; readonly portKind: string | ReadonlyArray<string> }>>
  readonly parameters: ReadonlyArray<{ readonly name: string; readonly rangeRef: string; readonly derived: boolean }>
  readonly streamRangeRef: string
}
export interface DomainElement { readonly familyId: string; readonly fluids: ReadonlyArray<string>; readonly waters: ReadonlyArray<string>; readonly aqueousNaClMolality_mol_per_kg?: Range }
export interface JointBox { readonly routeLength_m: Range; readonly gasRate_Sm3_per_s: Range; readonly warning?: { readonly code: string; readonly reason: string } }
/** `#verifiedRanges` as V5 reads it: a numeric range per field, `riserTypes` per end, the joint region. */
export type VerifiedRanges = Readonly<Record<string, unknown>> & { readonly riserTypes?: Readonly<Record<string, ReadonlyArray<string>>>; readonly jointRegion?: ReadonlyArray<JointBox> }
export interface StreamRange { readonly fluidIds: ReadonlyArray<string>; readonly gasRate_Sm3_per_s: Range; readonly condensedWaterRate_Sm3_per_s: Range }
/** The hub field-life points admitted for mixed inflow, per point with its producer range where one is given. */
export interface HubPointAdmission { readonly source: string; readonly points: Readonly<Record<string, { readonly admitted: boolean; readonly producersRange_count?: Range }>> }
export interface S2Instance { readonly plantId: string; readonly operatingPoint?: { readonly fieldLifePoint: string; readonly initialState: string }; readonly parameters?: Readonly<Record<string, number>>; readonly tagPrefix?: string }
export interface RawConnection { readonly itemId: string; readonly connectionKind: string; readonly from: unknown; readonly to: unknown; readonly parameters: Readonly<Record<string, unknown>> }

export interface FieldRuleInputs {
  readonly rf1: { readonly instances: ReadonlyArray<S2Instance>; readonly connections: ReadonlyArray<RawConnection> }
  readonly kinds: ReadonlyArray<KindSpec>
  readonly routingFactorDefault_fraction: number
  readonly countRanges: ReadonlyArray<{ readonly template: Template; readonly name: string; readonly range: Range }>
  /** The fluid of S1's boundary stream; its carrier has at least one own producer. */
  readonly boundaryStreamFluidId: string
  readonly overpressureOptions: ReadonlyArray<string>
  readonly capacity: { readonly classId: string; readonly oilCapacity_Sm3_per_s: number; readonly gasCapacity_Sm3_per_s: number; readonly liquidCapacity_m3_per_s: number; readonly mpLiquidCapacity_m3_per_s: number }
  readonly silviaRates: (point: string) => { readonly oil: number; readonly gas: number }
  readonly perWell: { readonly gas: number; readonly condensate: number; readonly condensedWater: number }
  /** HP and MP liquid at vessel conditions per hub point; evaluated only at RF-1's own point and producer count. */
  readonly stageLiquid: (hubPoint: string, producers: ReadonlyArray<number>) => Partial<Record<'hp-liquid' | 'mp-liquid', number>>
  readonly closedIn_Pa: number
  readonly stacks: ReadonlyArray<{ readonly volumeId: string; readonly template: string; readonly designPressure_Pa: number; readonly reliefBasis: string }>
  readonly lineVolumeId: string
  readonly receptionVolumeId: string
  readonly receipt: PropertyReceipt & { readonly compositionDomain?: ReadonlyArray<DomainElement> }
  /** V4 on a placed field: the fluids per family the hub's volumes read, and the inflow's coordinate value; absent at the pin. */
  readonly v4?: { readonly familyInflows: (hubFluid: string, fedFluids: ReadonlyArray<string>) => Readonly<Record<string, ReadonlyArray<string>>>; readonly coordinate: number | undefined }
  readonly verifiedRanges: VerifiedRanges | undefined
  readonly verifiedStreamRange: StreamRange | undefined
  readonly hubPointAdmission: HubPointAdmission
  readonly resolve: (reference: string) => unknown
  /** A template's tag prefix where op01-rf1-s2 states none (Silvia): the one prefix its S2 stack volume ids carry, labelled
   * as derived (SE-02; owner Q14 (a) confirms only Carl-Gustaf's; wiki issue W2-21); undefined if they give none or several. */
  readonly templatePrefix: (template: string) => { readonly value: string; readonly source: string } | undefined
}

const rf1 = op01Rf1S2.get('connections')
const plantIdOf = (plantRef: string): string => plantRef.replace(/^.*\[plantId=([^\]]+)\]$/, '$1')
const pipeline = op01CMultiphasePipeline
const blocksByFence: Readonly<Record<string, { readonly has: (key: never) => boolean; readonly require: (key: never, need: string) => unknown }>> = {
  'op01-c-multiphase-pipeline': pipeline, 'op01-connection-items': op01ConnectionItems,
}

/** Reads the pin. Without the join receipt's point admission in a block, only RF-1's Silvia point is admitted (fail closed). */
// spec: field/assembly-rules.md#s2-limits-per-rule
export const readFieldRuleInputs = (): FieldRuleInputs => {
  const silvia = op01Rf1S2.get('silviaInstance')
  const carlGustaf = op01Rf1S2.get('carlGustafInstance')
  const profiles = op01ProductionProfiles as unknown as { require: (key: string, need: string) => unknown }
  const stages = op01SSeparationS2.get('stageLiquidAtPoint')
  const ranges = pipeline.get('verifiedRanges') as unknown as VerifiedRanges
  return {
    rf1: {
      instances: [{ plantId: plantIdOf(silvia.plantRef), operatingPoint: silvia.operatingPoint }, { plantId: plantIdOf(carlGustaf.plantRef), ...carlGustaf }],
      connections: rf1,
    },
    kinds: op01ConnectionItems.get('connectionKinds'),
    routingFactorDefault_fraction: op01ConnectionItems.get('routingFactorDefault_fraction'),
    countRanges: [
      { template: 'carl-gustaf', name: 'producers_count', range: op01TemplateParametersS2.get('carlGustafProducersRange_count') as unknown as Range },
      { template: 'carl-gustaf', name: 'injectors_count', range: op01TemplateParametersS2.get('carlGustafInjectorsRange_count') as unknown as Range },
      { template: 'silvia', name: 'ownProducers_count', range: op01TemplateParameters.get('silviaOwnProducersRange_count') as unknown as Range },
      { template: 'silvia', name: 'ownInjectors_count', range: op01TemplateParameters.get('silviaOwnInjectorsRange_count') as unknown as Range },
      { template: 'silvia', name: 'tieBackSlots_count', range: op01TemplateParameters.get('silviaTieBackSlotsRange_count') as unknown as Range },
      { template: 'silvia', name: 'compressionTrains_count', range: op01TemplateParameters.get('silviaCompressionTrainsRange_count') as unknown as Range },
    ],
    boundaryStreamFluidId: op01ProductionProfiles.get('fluidId'),
    overpressureOptions: op01TemplateParametersS2.get('carlGustafOverpressureProtectionOptions'),
    capacity: op01TemplateParametersS2.get('silviaRf1CapacityClass'),
    silviaRates: point => ({
      oil: Number(profiles.require(`${point}OilRate_Sm3_per_s`, 'AR-05 oil inflow')), gas: Number(profiles.require(`${point}GasRate_Sm3_per_s`, 'AR-05 gas inflow')),
    }),
    perWell: {
      gas: op01ProductionProfilesCg.get('plateauGasRatePerWell_Sm3_per_s'),
      condensate: op01ProductionProfilesCg.get('plateauCondensateRatePerWell_Sm3_per_s'),
      condensedWater: op01ProductionProfilesCg.get('plateauCondensedWaterRatePerWell_Sm3_per_s'),
    },
    // `rf1` in #stageLiquidAtPoint is RF-1's own point: Silvia's RF-1 point with RF-1's producer count.
    stageLiquid: (hubPoint, producers) => hubPoint === silvia.operatingPoint.fieldLifePoint && producers.every(n => n === carlGustaf.parameters.producers_count)
      ? Object.fromEntries(stages.filter(entry => entry.fieldLifePoint === 'rf1').map(entry => [`${entry.stageId}-liquid`, entry.liquidRate_m3_per_s]))
      : {},
    closedIn_Pa: op01DesignBasisS2.get('carlGustafClosedInWellheadPressure_Pa'),
    stacks: op01DesignBasisS2.get('pressureStacksS2'),
    lineVolumeId: pipeline.get('pressureVolumeId'),
    receptionVolumeId: op01SHubInlet.get('pressureVolumeId'),
    receipt: { state: 'present', ...phasePropertiesTableS2Receipt, compositionDomain: phasePropertiesTableS2Receipt.compositionDomain as unknown as ReadonlyArray<DomainElement> },
    verifiedRanges: ranges,
    verifiedStreamRange: pipeline.get('verifiedStreamRange') as unknown as StreamRange,
    hubPointAdmission: { source: 'fallback: RF-1\'s Silvia point only (the join receipt\'s silviaPointAdmission is in no block)', points: { [silvia.operatingPoint.fieldLifePoint]: { admitted: true } } },
    templatePrefix: template => {
      const prefixes = new Set(op01DesignBasisS2.get('pressureStacksS2').filter(element => element.template === template).map(element => element.volumeId.replace(/\.[^.]+$/, '')))
      return prefixes.size === 1 ? { value: [...prefixes][0]!, source: 'derived from op01-design-basis-s2#pressureStacksS2 volume ids (W2-21)' } : undefined
    },
    resolve: reference => {
      const [fence, key] = reference.split('#') as [string, string]
      const block = blocksByFence[fence]
      if (block === undefined || !block.has(key as never)) return undefined
      return block.require(key as never, `connection item parameter ${reference}`)
    },
  }
}
