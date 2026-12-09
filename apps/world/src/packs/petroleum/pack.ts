// The petroleum World Pack (OP-01): the `platform` scenario item, its runtime, observation and minimal presentation.
import type { OperationalObject } from '../../core/model/index.ts'
import { packField, packStatus } from '../../core/packs/presentation.ts'
import type { WorldPack } from '../../core/packs/protocol.ts'
import { createWorldPackDescriptor } from '../../core/packs/protocol.ts'
import { petroleumObservationIds, petroleumRuntimeId, petroleumRuntimeVersion } from './runtime/ids.ts'
import { petroleumScenarioSupport } from './scenario/index.ts'
import { petroleumConfigSchema, petroleumPackId, platformPackDataSchema } from './scenario/model.ts'

const categoryId = 'petroleum'

/** World requires every Pack configuration to parse from `{}` (assembly, authoring defaults). S1 is the only stage
 * the codec admits, so it is the default here; the codec's own schema still parses the result unchanged. */
const scenarioConfigSchema = petroleumConfigSchema.extend({ stage: petroleumConfigSchema.shape.stage.default('S1') })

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
    description: 'OP-01 offshore platforms placed as an RF-1 field; an L0 kernel holds separator pressures at their loop set points, with pressure alarms and set-point commands.',
    contributions: ['runtime', 'scenario', 'presentation', 'observation'],
  }),
  scenarioConfigSchema,
  authoring: {
    configuration: {
      beforeStart: 'Place the RF-1 platforms and list any owner waivers of assembly-rule refusals (rule, code, decision) before start. Stage S1 is the only stage built.',
      liveChanges: 'world.petroleum.set-loop-set-point writes a separator pressure set point within its loop range; it applies at the next control-node scan. Platforms cannot be added or removed during a Run.',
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
        summary: data === null ? 'Invalid platform data' : `${data.template} · ${data.process === 's1-train' ? 'S1 train' : 'no process in S1'}`,
        status: data === null ? packStatus('error', 'invalid') : packStatus('ready', data.controlLocation.inCommand),
        fields: data === null
          ? [packField('error', 'Error', 'Invalid platform definition')]
          : [
              packField('template', 'Template', data.template),
              packField('configuration', 'Configuration', data.clusterId),
              packField('location-in-command', 'Location in command', data.controlLocation.inCommand),
              ...(data.operatingPoint === undefined ? [] : [packField('operating-point', 'Operating point', `${data.operatingPoint.fieldLifePoint} · ${data.operatingPoint.initialState}`)]),
            ],
        noteworthyUpdates: false,
      }
    },
  },
}
