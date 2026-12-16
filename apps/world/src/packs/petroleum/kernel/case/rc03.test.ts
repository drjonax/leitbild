// Boundary tests of kernel/case/sampler.ts and rc03.ts: the per-step truth log on a synthetic trace, RC-03's three keys
// from it against op01-rc-reference-outputs#rc03, the surge from the blocks, and one headless F1 run of RC-03 through
// fieldFromPlatforms (keys and the receipt schema). 20LIC1001's peak is expected red (W-18 / CR-35).
import { describe, expect, test } from 'bun:test'
import { describeCase } from '../../tools/case-gate.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import type { ProcessValues } from '../network/subsystem.ts'
import { loadPropertyTable } from '../properties/table-reader.ts'
import { fieldFromPlatforms, type PlatformInstance } from './field.ts'
import { rc03CaseInputsAtPin, rc03Keys, rc03Sampled, rc03Surge } from './rc03.ts'
import { advanceSampled, createCaseSampler } from './sampler.ts'

const inputs = rc03CaseInputsAtPin()
const truthOf = (values: Readonly<Record<string, number>>): ProcessValues => ({ read: id => values[id] ?? Number.NaN })

describeCase('the case sampler', () => {
  test('extrema, the last instant outside a band, strict crossings and the envelope flag', () => {
    const sampler = createCaseSampler([{ variableId: 'level.V', band: { centre: 1, halfWidth: 0.1 }, limits: [{ id: 'hi', direction: 'high', value: 1.5 }, { id: 'lo', direction: 'low', value: 0.5 }], envelope: { low: 0.5, high: 1.5 } }])
    // 1.5 is on the limit (inside); 1.6 enters past it once, 1.7 stays past, 1.2 leaves, 1.6 enters again; 1.05 settles.
    const trace = [[0, 1], [1, 1.5], [2, 1.6], [3, 1.7], [4, 1.2], [5, 1.6], [6, 1.05], [7, 1]] as const
    for (const [t, v] of trace) sampler.sample(t, truthOf({ 'level.V': v }))
    expect(sampler.summary()[0]).toEqual({ variableId: 'level.V', max: 1.7, maxAt_s: 3, min: 1, minAt_s: 0, lastOutsideBand_s: 5, crossings: { hi: 2, lo: 0 }, outsideEnvelope: true })
  })
  test('a variable never sampled, or not finite, is refused', () => {
    expect(() => createCaseSampler([{ variableId: 'level.V' }]).summary()).toThrow(/never sampled/)
    expect(() => createCaseSampler([{ variableId: 'level.V' }]).sample(0, truthOf({}))).toThrow(/^unsupported/)
  })
  test('SE-33: a stream is sampled from the flows at every call, its total molar flow times the scale', () => {
    const sampler = createCaseSampler([{ streamId: 'S', scale_per_mol_per_s: 2, envelope: { low: 1, high: 5 } }])
    expect(sampler.needsFlows).toBe(true)
    const flows = (...n: number[]) => ({ streams: new Map([['S', Float64Array.from(n)]]) })
    sampler.sample(0, truthOf({}), flows(1, 1))
    sampler.sample(1, truthOf({}), flows(0.25, 0.25))
    sampler.sample(2, truthOf({}), flows(1, 0.5))
    expect(sampler.summary()).toEqual([{ streamId: 'S', max: 4, maxAt_s: 0, min: 1, minAt_s: 1, lastOutsideBand_s: undefined, crossings: {}, outsideEnvelope: false }])
    expect(() => sampler.sample(3, truthOf({}))).toThrow(/^unsupported/)
    expect(createCaseSampler([{ variableId: 'level.V' }]).needsFlows).toBe(false)
  })
})

describeCase('RC-03 keys on a synthetic trace', () => {
  const sampled = rc03Sampled(inputs, '20VA001')
  test('the sampler logs the three 20VA001 levels, bands on the two loops only (weir section: limits only)', () => {
    expect(sampled.map(v => [v.variableId, v.band?.centre, v.limits?.length])).toEqual([['level.20VA001', undefined, 2], ['oilBayLevel.20VA001', 1.38, 2], ['interfaceLevel.20VA001', 1.06, 2]])
  })
  // Hand values at pin 02d3c7a6 (CR-35: references from receipt:rc03-reference-s1's coupled weir): oil bay peaks at 1.75
  // (reference 1.6839, error 0.0661) and is last outside ±0.01 m at 200 s (reference 200.8 s, error 0.8 s); the interface
  // never leaves its band (reference 0 s); the weir section crosses its high alarm once.
  test('peak, settling and crossing errors per element; the value is the worst element', () => {
    const sampler = createCaseSampler(sampled)
    const at = (t: number, level: number, bay: number, iface: number) => sampler.sample(t, truthOf({ 'level.20VA001': level, 'oilBayLevel.20VA001': bay, 'interfaceLevel.20VA001': iface }))
    at(0, 2.0645, 1.38, 1.06)
    at(40, 2.22, 1.75, 1.0607)
    at(200, 2.1, 1.395, 1.06)
    at(300, 2.0645, 1.38, 1.06)
    const keys = rc03Keys(sampler.summary())
    const element = (key: string, name: string) => (keys.find(k => k.key === key) as { elements: ReadonlyArray<{ element?: string; error: number }> }).elements.find(e => e.element === name)!.error
    expect(element('rc03PeakLevelError_m', '20LIC1001')).toBeCloseTo(0.0661, 10)
    expect(element('rc03PeakLevelError_m', '20LIC1002')).toBeCloseTo(0, 10)
    expect(element('rc03SettlingTimeError_s', '20LIC1001')).toBeCloseTo(0.8, 10)
    expect(element('rc03SettlingTimeError_s', '20LIC1002')).toBe(0)
    expect(element('rc03AlarmLimitExcursionError_count', '20VA001')).toBe(1)
    expect(keys.map(k => (k.status === 'measured' ? k.value : Number.NaN))).toEqual([expect.closeTo(0.0661, 10), expect.closeTo(0.8, 10), 1])
  })
})

describeCase('the RC-03 surge', () => {
  test('on the scan grid from t₀ for the design duration; zero outside, right-continuous at both edges', () => {
    const surge = rc03Surge(inputs, loadPropertyTable(), { streamId: 'wells-inlet', fieldLifePoint: 'plateau' })
    expect(surge.steps.map(s => s.t_s)).toEqual([inputs.surgeStart_s, inputs.surgeStart_s + inputs.designSurgeDuration_s])
    const total = (t: number) => Array.from(surge.source(t)).reduce((a, b) => a + b, 0)
    expect(total(inputs.surgeStart_s - 1e-9)).toBe(0)
    expect(total(inputs.surgeStart_s)).toBeGreaterThan(0)
    expect(total(inputs.surgeStart_s + inputs.designSurgeDuration_s)).toBe(0)
  })
})

describeCase('RC-03 headless on F1', () => {
  test('one run through fieldFromPlatforms: the three keys, green against the CR-35 references (pin 02d3c7a6), parsed by the receipt schema', () => {
    const table = loadPropertyTable()
    const feed = { streamId: 'wells-inlet', fieldLifePoint: 'plateau' }
    const platforms: ReadonlyArray<PlatformInstance> = [{ plantId: 'silvia', process: 's1-train', ports: [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, feed: { ...feed, rate: 'hot-reference' } }] }]
    const field = fieldFromPlatforms(platforms, { alarmIds: ['OP01.S.ALM.20VA001-PAH'], propertyTable: table, fidelity: 'F1', boundary: rc03Surge(inputs, table, feed) })
    const sampler = createCaseSampler(rc03Sampled(inputs, '20VA001'))
    const report = advanceSampled(field, 'silvia', sampler, inputs.simulationTime_s)
    expect(report.scans).toBe(Math.round(inputs.simulationTime_s / field.scanPeriod_s))
    const keys = rc03Keys(sampler.summary())
    const value = (key: string) => (keys.find(k => k.key === key) as { value: number }).value
    // At pin 02d3c7a6 the references are the coupled weir's own (CR-35: peak 1.6839 m, tolerance 0.0304 m; settling
    // 200.8 s, tolerance 19.1 s): the run lands on them (peak error about 1.5e-4 m).
    expect(value('rc03PeakLevelError_m')).toBeLessThan(0.0304)
    expect(value('rc03SettlingTimeError_s')).toBeLessThan(19.1)
    expect(value('rc03AlarmLimitExcursionError_count')).toBe(0)
    const receipt = { case: 'RC-03', pin: '82f685a529728da3df7cd0e32c964f57f25f2df2', leitbild: { commit: 'c28568ad5' }, fidelity: field.fidelity, consumedPages: [], commands: [], keys, perf: { simulated_s: inputs.simulationTime_s, wall_s: 0, cpu_s: 0, ...report } }
    expect(caseReceiptSchema.strip().parse(receipt).keys).toHaveLength(3)
  }, 60_000)
})
