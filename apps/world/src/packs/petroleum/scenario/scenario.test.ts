// Boundary tests of the petroleum scenario codec: PackScenarioSupport, plus the inputs seam of expand.ts.
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { createPlatformObject, platformPackData } from './expand.ts'
import { petroleumScenarioSupport, validatePlatforms } from './index.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, platformItemSchema, platformPackDataSchema, type PetroleumConfig, type PlatformItem } from './model.ts'

const at = '2026-12-09T00:00:00.000Z'
const pin = readScenarioInputs()
// Test double: only `at` and `packConfigs` are read by the codec.
const context = (config: unknown) => ({ at, packConfigs: { petroleum: config } }) as unknown as PackScenarioExpansionContext

const waiver = (rule: string, code: string) => ({ rule, code, decision: `owner waives ${code} for the S1 skeleton (test)` })
const ar11 = waiver('AR-11', 'property_receipt_missing')
const rf1Waivers = [waiver('AR-01', 'topology_outlet_unconnected'), waiver('AR-10', 'no_control_path'), ar11]
const config = (ownerWaivers: PetroleumConfig['ownerWaivers']) => petroleumConfigSchema.parse({ stage: 'S1', ownerWaivers })

const item = (id: string): PlatformItem =>
  platformItemSchema.parse({ pack: 'petroleum', type: 'platform', id, label: id, location: [1.9, 58.4], configuration: 'RF-1' })
const silvia = item('plant:rf1-silvia')
const carlGustaf = item('plant:rf1-carl-gustaf')

const issuesOf = (run: () => unknown) => {
  try { run() } catch (error) {
    if (error instanceof z.ZodError) return error.issues
    throw error
  }
  throw new Error('expected a refusal')
}
const codesOf = (run: () => unknown) => issuesOf(run).map(issue => (issue as { params?: { code: string } }).params?.code)

const expandAll = (items: PlatformItem[], waivers: PetroleumConfig['ownerWaivers']): OperationalObject[] =>
  items.map(platform => createPlatformObject(platform, context(config(waivers)), pin, config(waivers)))

const withSilvia = (change: (element: ScenarioInputs['rf1Instances'][number]) => object): ScenarioInputs => ({
  ...pin,
  rf1Instances: pin.rf1Instances.map(element => element.plantId === silvia.id ? { ...element, ...change(element) } : element),
})

describe('RF-1 at the pin', () => {
  test('compiles with the AR-01, AR-10 and AR-11 waivers', async () => {
    const objects = await Promise.all([silvia, carlGustaf].map(async platform =>
      (await petroleumScenarioSupport.expandItem(platform, context({ stage: 'S1', ownerWaivers: rf1Waivers }))).objects[0]!))
    expect(() => petroleumScenarioSupport.validateInitialObjects!(objects, { stage: 'S1', ownerWaivers: rf1Waivers }, at as never, [])).not.toThrow()
    const [s, cg] = objects.map(object => platformPackDataSchema.parse(object.packData))
    expect(s!.ports.find(port => port.portId === 'own-entry')).toEqual(
      { portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { streamId: 'wells-inlet', fieldLifePoint: 'plateau', rate: 'hot-reference' } })
    expect(s!.operatingPoint).toEqual({ fieldLifePoint: 'plateau', initialState: 'producing' })
    expect([s!.process, cg!.process, cg!.operatingPoint]).toEqual(['s1-train', 'none', undefined])
    expect(cg!.ports.every(port => port.usedInS1 === false)).toBe(true)
    expect(cg!.controlLocation).toEqual({ inCommand: 'onshore-control-centre', state: 'in-command' })
    expect(objects[0]!.kind).toBe('facility')
  })

  test('without the whole-field waivers, one error lists every issue', () => {
    const objects = expandAll([silvia, carlGustaf], [ar11])
    const issues = issuesOf(() => validatePlatforms(objects, config([ar11])))
    expect(issues.map(issue => issue.message)).toEqual([
      'topology_outlet_unconnected: wellhead plant:rf1-carl-gustaf production outlet prod-out is not connected to a hub inlet',
      'no_control_path: platform plant:rf1-carl-gustaf has no communications path to a control location',
    ])
    expect(issues[0]).toMatchObject({ code: 'custom', path: ['packs', 'petroleum', 'items', 'plant:rf1-carl-gustaf', 'ports', 'prod-out'] })
  })

  test('without any waiver, item expansion refuses under AR-11 (V-12)', () => {
    for (const platform of [silvia, carlGustaf]) {
      expect(codesOf(() => expandAll([platform], []))).toEqual(['property_receipt_missing'])
    }
    expect(issuesOf(() => expandAll([silvia], []))[0]).toMatchObject({
      code: 'custom', path: ['packs', 'petroleum', 'items', 'plant:rf1-silvia', 'fluidId'],
      message: 'property_receipt_missing: fluid FL-S1 is not covered by property receipt none',
    })
  })
})

describe('waivers are recorded, not thrown', () => {
  test.each([
    ['Silvia', silvia, ['property_receipt_missing']],
    ['Carl-Gustaf', carlGustaf, ['property_receipt_missing', 'topology_outlet_unconnected', 'no_control_path']],
  ] as const)('%s', (_, platform, codes) => {
    const data = platformPackDataSchema.parse(expandAll([platform], rf1Waivers)[0]!.packData)
    expect(data.fieldCheck.waived.map(entry => entry.code)).toEqual([...codes])
    expect(data.fieldCheck.waived[0]!.decision).toBe(ar11.decision)
  })
})

describe('AR-01 and AR-10 (whole field)', () => {
  test.each([
    ['AR-01-in / AR-10-in: Silvia alone', [silvia], []],
    ['AR-01-out / AR-10-out: unconnected Carl-Gustaf', [silvia, carlGustaf], ['topology_outlet_unconnected', 'no_control_path']],
  ] as const)('%s', (_, items, codes) => {
    const objects = expandAll([...items], [ar11])
    if (codes.length === 0) expect(() => validatePlatforms(objects, config([ar11]))).not.toThrow()
    else expect(codesOf(() => validatePlatforms(objects, config([ar11])))).toEqual([...codes])
  })
})

describe('AR-03 operating point (item expansion)', () => {
  test.each([
    ['AR-03-in: RF-1 Silvia', pin, []],
    ['AR-03-out: initial state settle-out', withSilvia(() => ({ operatingPoint: { fieldLifePoint: 'plateau', initialState: 'settle-out' } })), ['operating_point_unknown']],
    ['AR-03-out: Silvia with no operating point', withSilvia(() => ({ operatingPoint: undefined })), ['operating_point_unknown']],
  ] as const)('%s', (_, inputs, codes) => {
    const run = () => platformPackData(silvia, inputs, config([ar11]))
    if (codes.length === 0) expect(run).not.toThrow()
    else expect(codesOf(run)).toEqual([...codes])
  })

  test('message names the value and the list', () => {
    const inputs = withSilvia(() => ({ operatingPoint: { fieldLifePoint: 'plateau', initialState: 'settle-out' } }))
    expect(issuesOf(() => platformPackData(silvia, inputs, config([ar11])))[0]).toMatchObject({
      path: ['packs', 'petroleum', 'items', 'plant:rf1-silvia', 'operatingPoint', 'initialState'],
      message: 'operating_point_unknown: plant:rf1-silvia operating point settle-out is not one of producing, shut-in-pressurised, depressurised',
    })
  })
})

describe('AR-11 V0, V1 and the receipt (item expansion)', () => {
  test.each([
    ['V-08: no fluidId', withSilvia(() => ({ fluidId: undefined })), ['fluid_missing', 'property_receipt_missing']],
    ['V-02: fluid not in catalogue', withSilvia(() => ({ fluidId: 'FL-XX' })), ['fluid_not_in_catalogue', 'property_receipt_missing']],
    ['V-12: live S1 state', pin, ['property_receipt_missing']],
  ] as const)('%s', (_, inputs, codes) => {
    expect(codesOf(() => platformPackData(silvia, inputs, config([])))).toEqual([...codes])
  })

  test('a present receipt is unsupported, not passed', () => {
    const inputs: ScenarioInputs = { ...pin, propertyTableReceipt: { state: 'present', receiptId: 'receipt:test' } }
    expect(() => platformPackData(silvia, inputs, config([]))).toThrow(/unsupported: AR-11 V2\/V3/)
  })
})

describe('construction refusals (run codes, not waivable)', () => {
  test.each([
    ['instance_unknown', () => platformPackData(item('plant:rf1-other'), pin, config(rf1Waivers))],
    ['initial_state_unsupported', () => platformPackData(silvia,
      withSilvia(() => ({ operatingPoint: { fieldLifePoint: 'plateau', initialState: 'shut-in-pressurised' } })), config(rf1Waivers))],
  ] as const)('%s', (code, run) => {
    expect(codesOf(run)).toEqual([code])
  })

  test('a control-location block without exactly one default holder is a block error, not a refusal', () => {
    expect(() => platformPackData(silvia, { ...pin, controlLocations: [] }, config(rf1Waivers))).toThrow(/expected exactly one default location in command/)
  })
})
