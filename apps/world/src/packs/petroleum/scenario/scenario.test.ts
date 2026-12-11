// Boundary tests of the petroleum scenario codec: PackScenarioSupport, plus the inputs seam of expand.ts.
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { OperationalObject } from '../../../core/model/index.ts'
import type { PackScenarioExpansionContext } from '../../../core/packs/protocol.ts'
import { canonical } from '../../../../scripts/ld01-x1.ts'
import rf1Case from '../kernel/case/rf1-case.json'
import { propertyReceiptRecord } from '../kernel/properties/table-reader.ts'
import { canonicalJson, createPlatformObject, platformPackData, validityRefusals } from './expand.ts'
import { petroleumScenarioSupport, validatePlatforms } from './index.ts'
import { readScenarioInputs, type ScenarioInputs } from './inputs.ts'
import { petroleumConfigSchema, platformItemSchema, platformPackDataSchema, type PetroleumConfig, type PlatformItem } from './model.ts'

const at = '2026-12-09T00:00:00.000Z'
const pin = readScenarioInputs()
// Test double: only `at` and `packConfigs` are read by the codec.
const context = (config: unknown) => ({ at, packConfigs: { petroleum: config } }) as unknown as PackScenarioExpansionContext

const waiver = (rule: string, code: string) => ({ rule, code, decision: `owner waives ${code} for the S1 skeleton (test)` })
// At the pin Carl-Gustaf's FL-CG-A is not covered by the S1 table (V-03), Silvia's FL-S1 is (V-01); D-19 scopes the waiver.
const ar11 = { ...waiver('AR-11', 'fluid_not_covered'), plantId: 'plant:rf1-carl-gustaf' }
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
  test('compiles with the AR-01, AR-10 and AR-11 (Carl-Gustaf fluid_not_covered) waivers', async () => {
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

  test('without any waiver, Silvia FL-S1 compiles (V-01) and Carl-Gustaf FL-CG-A is refused (V-03)', () => {
    expect(() => expandAll([silvia], [])).not.toThrow()
    expect(codesOf(() => expandAll([carlGustaf], []))).toEqual(['fluid_not_covered'])
    expect(issuesOf(() => expandAll([carlGustaf], []))[0]).toMatchObject({
      code: 'custom', path: ['packs', 'petroleum', 'items', 'plant:rf1-carl-gustaf', 'fluidId'],
      message: 'fluid_not_covered: fluid FL-CG-A is not covered by property receipt receipt:phase-properties-table-s1',
    })
  })
})

describe('waivers are recorded, not thrown', () => {
  test.each([
    ['Silvia', silvia, []],
    ['Carl-Gustaf', carlGustaf, ['fluid_not_covered', 'topology_outlet_unconnected', 'no_control_path']],
  ] as const)('%s', (_, platform, codes) => {
    const data = platformPackDataSchema.parse(expandAll([platform], rf1Waivers)[0]!.packData)
    expect(data.fieldCheck.waived.map(entry => entry.code)).toEqual([...codes])
    if (codes.length > 0) expect(data.fieldCheck.waived[0]!.decision).toBe(ar11.decision)
  })

  test('a waived entry names the platform it was raised for and the waiver scope (LB-21)', () => {
    const data = platformPackDataSchema.parse(expandAll([carlGustaf], rf1Waivers)[0]!.packData)
    expect(data.fieldCheck.waived.map(({ code, plantId, scope }) => ({ code, plantId, scope }))).toEqual([
      { code: 'fluid_not_covered', plantId: carlGustaf.id, scope: 'instance' },
      { code: 'topology_outlet_unconnected', plantId: carlGustaf.id, scope: 'field' },
      { code: 'no_control_path', plantId: carlGustaf.id, scope: 'field' },
    ])
  })
})

describe('waiver_unused (SE-29) and unscoped AR-11 waivers (SE-32)', () => {
  test.each([
    ['a scoped waiver whose plantId names no platform', [silvia, carlGustaf], [...rf1Waivers, { ...ar11, plantId: 'plant:no-such-plant' }], [3]],
    ['a field-wide waiver no refusal of the field needs', [silvia], [waiver('AR-01', 'topology_outlet_unconnected')], [0]],
    ['a scoped waiver of a platform the rule does not refuse', [silvia], [{ ...waiver('AR-11', 'fluid_not_covered'), plantId: silvia.id }], [0]],
  ] as const)('%s refuses the config', (_, items, waivers, indices) => {
    const objects = expandAll([...items], [...waivers])
    const issues = issuesOf(() => validatePlatforms(objects, config([...waivers])))
    expect(issues.map(issue => (issue as { params?: { code: string } }).params?.code)).toEqual(indices.map(() => 'waiver_unused'))
    expect(issues.map(issue => issue.path)).toEqual(indices.map(index => ['packs', 'petroleum', 'config', 'ownerWaivers', index]))
  })

  test('an AR-11 waiver without plantId is refused with waiver_unscoped', () => {
    const run = () => config([waiver('AR-11', 'fluid_not_covered')])
    expect(codesOf(run)).toEqual(['waiver_unscoped'])
    expect(issuesOf(run)[0]!.path).toEqual(['ownerWaivers', 0])
    expect(() => config([waiver('AR-01', 'topology_outlet_unconnected')])).not.toThrow()
  })
})

describe('instance-scoped waivers (D-19)', () => {
  const notCovered = withSilvia(() => ({ fluidId: 'FL-CG-A' }))
  test.each([
    ['applies to Carl-Gustaf', carlGustaf, pin, [ar11], []],
    ['the same code on Silvia is not waived', silvia, notCovered, [ar11], ['fluid_not_covered']],
    // At item expansion the field is not known; validatePlatforms refuses the waiver as waiver_unused (SE-29, below).
    ['a scoped waiver with an unknown plantId waives nothing at item expansion', carlGustaf, pin, [{ ...ar11, plantId: 'plant:no-such-plant' }], ['fluid_not_covered']],
  ] as const)('%s', (_, platform, inputs, waivers, codes) => {
    const run = () => platformPackData(platform, inputs, config([...waivers]))
    if (codes.length === 0) expect(platformPackDataSchema.parse(run()).fieldCheck.waived.map(entry => entry.code)).toContain('fluid_not_covered')
    else expect(codesOf(run)).toEqual([...codes])
  })

  test('the case scenario (rf1-case.json) compiles both platforms with its waivers', async () => {
    const objects = await Promise.all([silvia, carlGustaf].map(async platform =>
      (await petroleumScenarioSupport.expandItem(platform, context(rf1Case.config))).objects[0]!))
    expect(() => petroleumScenarioSupport.validateInitialObjects!(objects, rf1Case.config, at as never, [])).not.toThrow()
    const [s, cg] = objects.map(object => platformPackDataSchema.parse(object.packData))
    expect(s!.fieldCheck.waived).toEqual([])
    expect(cg!.fieldCheck.waived.map(entry => entry.code)).toEqual(['fluid_not_covered', 'topology_outlet_unconnected', 'no_control_path'])
  })
})

describe('AR-01 and AR-10 (whole field)', () => {
  test.each([
    ['AR-01-in / AR-10-in: Silvia alone', [silvia], [], []],
    ['AR-01-out / AR-10-out: unconnected Carl-Gustaf', [silvia, carlGustaf], [ar11], ['topology_outlet_unconnected', 'no_control_path']],
  ] as const)('%s', (_, items, waivers, codes) => {
    const objects = expandAll([...items], [...waivers])
    if (codes.length === 0) expect(() => validatePlatforms(objects, config([...waivers]))).not.toThrow()
    else expect(codesOf(() => validatePlatforms(objects, config([...waivers])))).toEqual([...codes])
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

describe('AR-11 V0 to V3 (item expansion)', () => {
  const live = pin.propertyTableReceipt
  if (live.state !== 'present') throw new Error('the pin carries the S1 property receipt')
  // Synthetic receipts: the live hashes unless a case changes them.
  const receipt = (coveredEntries: string[], consumedBlocks = live.consumedBlocks): ScenarioInputs['propertyTableReceipt'] =>
    ({ state: 'present', receiptId: 'receipt:test', coveredEntries, consumedBlocks })
  const all = ['FL-S1', 'W-S1', 'W-COND']
  const withReceipt = (propertyTableReceipt: ScenarioInputs['propertyTableReceipt'], base: ScenarioInputs = pin): ScenarioInputs => ({ ...base, propertyTableReceipt })
  const changed = (fence: string): ScenarioInputs => ({
    ...pin,
    fluidBlocks: pin.fluidBlocks.map(carried => carried.fence === fence ? { fence, block: { ...carried.block, changedAfterReceipt: true } } : carried),
  })
  const element = (plantId: string, inputs: ScenarioInputs) => inputs.rf1Instances.find(candidate => candidate.plantId === plantId)!

  test.each([
    ['V-01: live pin, Silvia FL-S1', silvia.id, pin, []],
    ['V-03: live pin, Carl-Gustaf FL-CG-A', carlGustaf.id, pin, ['fluid_not_covered']],
    ['V2 inside: receipt covers FL-S1, W-S1 and W-COND', silvia.id, withReceipt(receipt(all)), []],
    ['V-04: W-S1 not covered', silvia.id, withReceipt(receipt(['FL-S1', 'W-COND'])), ['fluid_not_covered']],
    ['V-04b: W-COND not covered', silvia.id, withReceipt(receipt(['FL-S1', 'W-S1'])), ['fluid_not_covered']],
    ['V2 outside: FL-S1 not covered', silvia.id, withReceipt(receipt(['W-S1', 'W-COND'])), ['fluid_not_covered']],
    ['V3 inside: recorded hashes equal the carried blocks', silvia.id, withReceipt(receipt(all, [...live.consumedBlocks].reverse())), []],
    ['V-05: carried catalogue changed after the receipt', silvia.id, withReceipt(receipt(all), changed('op01-fluid-catalogue')), ['property_receipt_stale']],
    ['V-06: carried fluid basis changed after the receipt', silvia.id, withReceipt(receipt(all), changed('op01-fluid-basis')), ['property_receipt_stale']],
    ['V3 outside: receipt records no catalogue hash', silvia.id,
      withReceipt(receipt(all, live.consumedBlocks.filter(entry => entry.fence !== 'op01-fluid-catalogue'))), ['property_receipt_stale']],
    ['V2 and V3 outside together', silvia.id, withReceipt(receipt(['FL-S1']), changed('op01-fluid-basis')), ['fluid_not_covered', 'property_receipt_stale']],
    ['V-08: no fluidId', silvia.id, withSilvia(() => ({ fluidId: undefined })), ['fluid_missing']],
    ['V-02: fluid not in catalogue', silvia.id, withSilvia(() => ({ fluidId: 'FL-XX' })), ['fluid_not_in_catalogue']],
    ['V-07: no receipt', silvia.id, withReceipt({ state: 'absent' }), ['property_receipt_missing']],
    ['V-08 without a receipt', silvia.id, withReceipt({ state: 'absent' }, withSilvia(() => ({ fluidId: undefined }))), ['fluid_missing', 'property_receipt_missing']],
  ] as const)('%s', (_, plantId, inputs, codes) => {
    expect(validityRefusals(element(plantId, inputs), inputs).map(found => found.code)).toEqual([...codes])
  })

  test('the refusal names the fluid and the receipt, at the item path', () => {
    const inputs = withReceipt(receipt(['FL-S1', 'W-S1']))
    expect(issuesOf(() => platformPackData(silvia, inputs, config([])))[0]).toMatchObject({
      code: 'custom', path: ['packs', 'petroleum', 'items', 'plant:rf1-silvia', 'fluidId'],
      message: 'fluid_not_covered: fluid FL-S1 is not covered by property receipt receipt:test',
    })
  })

  test('V3 hashes: the pack blocks hash, in the harness canonical form, to the receipt consumedBlocks', () => {
    for (const { block } of pin.fluidBlocks) expect(canonicalJson(block)).toBe(canonical(block))
    const hashes = Object.fromEntries(pin.fluidBlocks.map(({ fence, block }) => [fence, new Bun.CryptoHasher('sha256').update(canonicalJson(block)).digest('hex')]))
    expect(hashes).toEqual({
      'op01-fluid-basis': '9d4b9d4241a6b4fabf6e904396a63cc6adc2adf0f3210599a01c79ac04c899a7',
      'op01-fluid-catalogue': 'd3e82d5211923e06aa055c8b1e3e5a864f895ff2bb42dfd7cbce42a33f01615b',
    })
    expect(Object.fromEntries(propertyReceiptRecord().consumedBlocks.map(entry => [entry.fence, entry.sha256]))).toEqual(hashes)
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
