// The block values the scenario codec reads, gathered once. Every function of the codec takes
// this record as a parameter, so a test can feed a changed element; production reads the pin here.
import { op01ControlLocationStates } from '../blocks/op01-control-location-states.ts'
import { op01FluidCatalogue } from '../blocks/op01-fluid-catalogue.ts'
import { op01HotReference } from '../blocks/op01-hot-reference.ts'
import { op01PropertyMethod } from '../blocks/op01-property-method.ts'
import { op01ReferenceConfigurations } from '../blocks/op01-reference-configurations.ts'
import { op01TemplateParameters } from '../blocks/op01-template-parameters.ts'

export interface Rf1Instance {
  readonly plantId: string
  readonly template: string
  readonly fluidId?: string
  readonly operatingPoint?: { readonly fieldLifePoint: string; readonly initialState: string }
}

export interface TemplatePort {
  readonly portId: string
  readonly kind: string
  readonly usedInS1: boolean
}

/** Present carries the receipt id; absent is the block lacking the key (`has`), never a default. */
export type PropertyReceipt = { readonly state: 'absent' } | { readonly state: 'present'; readonly receiptId: string }

export interface ScenarioInputs {
  readonly rf1Instances: ReadonlyArray<Rf1Instance>
  readonly s1FieldLifePoint: string
  readonly templatePorts: { readonly silvia: ReadonlyArray<TemplatePort>; readonly 'carl-gustaf': ReadonlyArray<TemplatePort> }
  readonly operatingPoints: { readonly fieldLifePoints: ReadonlyArray<string>; readonly initialStates: ReadonlyArray<string> }
  readonly controlLocations: ReadonlyArray<{ readonly locationId: string; readonly defaultInCommandOf: ReadonlyArray<string> }>
  readonly fluidIds: ReadonlyArray<string>
  readonly boundaryStreamFluidIds: ReadonlyArray<string>
  readonly streams: ReadonlyArray<{ readonly streamId: string; readonly fieldLifePoint: string }>
  readonly propertyTableReceipt: PropertyReceipt
}

export const readScenarioInputs = (): ScenarioInputs => ({
  rf1Instances: op01ReferenceConfigurations.get('rf1Instances'),
  s1FieldLifePoint: op01ReferenceConfigurations.get('s1FieldLifePoint'),
  templatePorts: { silvia: op01TemplateParameters.get('silviaPorts'), 'carl-gustaf': op01TemplateParameters.get('carlGustafPorts') },
  operatingPoints: op01TemplateParameters.get('operatingPoints'),
  controlLocations: op01ControlLocationStates.get('locations'),
  fluidIds: op01FluidCatalogue.get('fluids').map(fluid => fluid.id),
  boundaryStreamFluidIds: op01HotReference.get('boundaryStreamFluidIds'),
  streams: op01HotReference.get('streams'),
  propertyTableReceipt: op01PropertyMethod.has('propertyTableReceipt')
    ? { state: 'present', receiptId: String(op01PropertyMethod.require('propertyTableReceipt', 'AR-11 receipt id')) }
    : { state: 'absent' },
})
