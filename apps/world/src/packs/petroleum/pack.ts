// The petroleum World Pack (OP-01): the `platform` scenario item, its runtime, observation and minimal presentation.
import type { OperationalObject } from '../../core/model/index.ts'
import { packField, packStatus } from '../../core/packs/presentation.ts'
import type { WorldPack } from '../../core/packs/protocol.ts'
import { createWorldPackDescriptor } from '../../core/packs/protocol.ts'
import { petroleumObservationIds, petroleumRuntimeId, petroleumRuntimeVersion } from './runtime/ids.ts'
import { petroleumScenarioSupport } from './scenario/index.ts'
import { petroleumConfigSchema, petroleumPackId, platformPackDataSchema } from './scenario/model.ts'

const categoryId = 'petroleum'

const dataFor = (object: OperationalObject) => {
  const parsed = platformPackDataSchema.safeParse(object.packData)
  return object.packId === petroleumPackId && parsed.success ? parsed.data : null
}

export const petroleumPack: WorldPack = {
  inspectionReferences: () => [],
  descriptor: createWorldPackDescriptor({
    id: petroleumPackId,
    version: '1.0.0',
    name: 'Petroleum',
    description: 'OP-01 offshore platforms placed as an RF-1 field; an F0 kernel holds separator pressures at their loop set points, with pressure alarms and set-point commands.',
    contributions: ['runtime', 'scenario', 'presentation', 'observation'],
  }),
  scenarioConfigSchema: petroleumConfigSchema,
  authoring: {
    configuration: {
      beforeStart: 'Place the RF-1 platforms, choose the stage and the fidelity (F0 or F1) and list any owner waivers of assembly-rule refusals (rule, code, decision) before start. A stage or fidelity whose field is not yet built is refused.',
      liveChanges: 'world.petroleum.set-loop-set-point writes a loop set point, in the loop\'s unit, within its range; it applies at the next control-node scan. At F1 (config `fidelity`), world.petroleum.set-loop-mode puts a level loop in auto or manual and world.petroleum.acknowledge-alarm acknowledges an alarm, both at the next scan. Platforms cannot be added or removed during a Run.',
      requiresNewRevision: 'Changing platforms, their configuration, the stage or the waivers requires a new Scenario Revision and Run.',
    },
    itemTypes: [
      {
        id: 'platform',
        label: 'Platform',
        description: 'One OP-01 platform instance of an RF-1 reference configuration; its template, fluid and operating point come from the configuration.',
        idPrefix: 'plant',
        defaultItem: { configuration: 'RF-1' },
        placement: { kind: 'point', path: ['location'] },
        fields: [],
      },
      { id: 'connection', label: 'Connection', idPrefix: 'conn', defaultItem: { connectionKind: 'multiphase-pipeline', from: { portId: 'prod-out' }, to: { portId: 'prod-in[1]' }, parameters: {} },
        description: 'Stage S2: one connection item between two placed platforms, ports with their index; the field assembly rules check it.',
        fields: [{ path: ['connectionKind'], label: 'Connection kind', control: { kind: 'text' } }, ...(['from', 'to'] as const).flatMap(end => [
          { path: [end, 'plantId'], label: `${end} platform`, control: { kind: 'reference', itemTypes: ['platform'] } } as const, { path: [end, 'portId'], label: `${end} port`, control: { kind: 'text' } } as const])] },
    ],
  },
  runtime: {
    runtimes: [{ id: petroleumRuntimeId, version: petroleumRuntimeVersion, label: 'Local petroleum kernel', kind: 'local', clock: 'simulation' }],
    defaultRuntimeId: petroleumRuntimeId,
  },
  scenario: petroleumScenarioSupport,
  // The runtime's Capabilities (observation/), named here so the main app never loads them; assembly checks they exist.
  observation: { categories: [categoryId], declarations: petroleumObservationIds.declarations, read: petroleumObservationIds.read },
  presentation: {
    categories: [{ id: categoryId, label: 'Platforms', emptyLabel: 'No platforms', matches: object => dataFor(object) !== null }],
    presentObject: object => {
      const data = dataFor(object)
      return {
        categoryId,
        icon: 'factory',
        color: '#0f915f',
        summary: data === null ? 'Invalid platform data' : `${data.template} · ${data.process === 's1-train' ? 'S1 train' : 'no process in this stage'}`,
        status: data === null ? packStatus('error', 'invalid') : packStatus('ready', data.controlLocation.inCommand),
        fields: data === null
          ? [packField('error', 'Error', 'Invalid platform definition')]
          : [
              packField('template', 'Template', data.template),
              packField('configuration', 'Configuration', data.definition.configuration),
              packField('location-in-command', 'Location in command', data.controlLocation.inCommand),
              ...(data.operatingPoint === undefined ? [] : [packField('operating-point', 'Operating point', `${data.operatingPoint.fieldLifePoint} · ${data.operatingPoint.initialState}`)]),
            ],
        noteworthyUpdates: false,
      }
    },
  },
}
