// The block values the scenario codec reads, gathered once. Every function of the codec takes
// this record as a parameter, so a test can feed a changed element; production reads the pin here.
import { op01ControlLocationStates } from '../blocks/op01-control-location-states.ts'
import { op01FluidBasis } from '../blocks/op01-fluid-basis.ts'
import { op01FluidCatalogue } from '../blocks/op01-fluid-catalogue.ts'
import { op01PropertyMethod } from '../blocks/op01-property-method.ts'
import { op01ReferenceConfigurations } from '../blocks/op01-reference-configurations.ts'
import { op01TemplateParameters } from '../blocks/op01-template-parameters.ts'
import { propertyReceiptRecord, type PropertyReceiptRecord } from '../kernel/properties/table-reader.ts'
import type { BlockReader } from '../blocks/reader.ts'
import { readFieldRuleInputs, type FieldRuleInputs } from './field-rules/inputs.ts'

export interface Rf1Instance {
  readonly plantId: string
  readonly template: string
  readonly fluidId?: string
  readonly operatingPoint?: { readonly fieldLifePoint: string; readonly initialState: string }
  readonly parameters?: Readonly<Record<string, number>>
  readonly overpressureProtection?: string
}

export interface TemplatePort {
  readonly portId: string
  readonly kind: string
  readonly usedInS1: boolean
}

/** Present carries the receipt id and the fields V2 and V3 read; absent is the block lacking the key (`has`), never a default. */
export type PropertyReceipt =
  | { readonly state: 'absent' }
  | ({ readonly state: 'present' } & Pick<PropertyReceiptRecord, 'receiptId' | 'coveredEntries' | 'consumedBlocks' | 'usedValues' | 'notUsed'>)

/** A catalogue entry as AR-11 V2 reads it: the fluid and the waters it brings. */
export interface FluidEntry {
  readonly id: string
  readonly waterId?: string
  readonly condensedWaterId?: string
}

/** A fluid block as the pack carries it (every key the block holds at the pin), for the V3 hash. */
export interface CarriedBlock {
  readonly fence: string
  readonly block: Readonly<Record<string, unknown>>
}

export interface ScenarioInputs {
  readonly rf1Instances: ReadonlyArray<Rf1Instance>
  readonly s1FieldLifePoint: string
  readonly templatePorts: { readonly silvia: ReadonlyArray<TemplatePort>; readonly 'carl-gustaf': ReadonlyArray<TemplatePort> }
  readonly operatingPoints: { readonly fieldLifePoints: ReadonlyArray<string>; readonly initialStates: ReadonlyArray<string> }
  readonly controlLocations: ReadonlyArray<{ readonly locationId: string; readonly defaultInCommandOf: ReadonlyArray<string> }>
  readonly fluids: ReadonlyArray<FluidEntry>
  /** op01-fluid-basis and op01-fluid-catalogue as generated into blocks/. */
  readonly fluidBlocks: ReadonlyArray<CarriedBlock>
  readonly propertyTableReceipt: PropertyReceipt
  /** What the S2 field rules read (field-rules/inputs.ts). */
  readonly s2: FieldRuleInputs
}

const carried = <Data extends object, Key extends string>(reader: BlockReader<Data, Key>): CarriedBlock => ({
  fence: reader.meta.fence,
  block: Object.fromEntries((Object.keys(reader.meta.keys) as Key[]).filter(reader.has).map(key => [key, reader.require(key, 'the V3 block hash')])),
})

/** The generated receipt record, refused when it is not the receipt the block names (a stale generation). */
const presentReceipt = (receiptId: string): PropertyReceipt => {
  const record = propertyReceiptRecord()
  if (record.receiptId !== receiptId) throw new Error(`blocks/phase-properties-table-s1.ts holds ${record.receiptId}, op01-property-method names ${receiptId}; run tools/generate-table.ts`)
  const { coveredEntries, consumedBlocks, usedValues, notUsed } = record
  return { state: 'present', receiptId, coveredEntries, consumedBlocks, usedValues, notUsed }
}

export const readScenarioInputs = (): ScenarioInputs => ({
  rf1Instances: op01ReferenceConfigurations.get('rf1Instances'),
  s1FieldLifePoint: op01ReferenceConfigurations.get('s1FieldLifePoint'),
  templatePorts: { silvia: op01TemplateParameters.get('silviaPorts'), 'carl-gustaf': op01TemplateParameters.get('carlGustafPorts') },
  operatingPoints: op01TemplateParameters.get('operatingPoints'),
  controlLocations: op01ControlLocationStates.get('locations'),
  fluids: op01FluidCatalogue.get('fluids').map(({ id, waterId, condensedWaterId }) => ({ id, waterId, condensedWaterId })),
  fluidBlocks: [carried(op01FluidBasis), carried(op01FluidCatalogue)],
  propertyTableReceipt: op01PropertyMethod.has('propertyTableReceipt')
    ? presentReceipt(String(op01PropertyMethod.require('propertyTableReceipt', 'AR-11 receipt id')))
    : { state: 'absent' },
  s2: readFieldRuleInputs(),
})
