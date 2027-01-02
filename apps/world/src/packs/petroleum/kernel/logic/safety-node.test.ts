// Boundary test of kernel/logic/safety-node against the page's hand cases (sif-register *Response time against
// process safety time*, reference-cases RC-53 and RC-14): per scan, sample (t_k) → scan (t_k) → advance, on the field's
// grid; a latch at t_k releases its demand at t_k + one scan, stamped with that scan's t; RC-53's LALL SB closes
// 20XV5001 and the closed switch trips the heater with no LB; 20VA002's level rows evaluated, its PAHH boundary-limited
// (D2-63); the platform's one measurement carries the failure for loops and nodes alike (SP-03); RC-14's Silvia PSD
// press latches PSD and activates every USD, S1 elements logic-only; Carl-Gustaf's line PAHH isolates every wing and
// master at one scan + 30 s = 30.1 s; HIPPS logged only; the arming split per platform; the refusals.
import { describe, expect, test } from 'bun:test'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01SEsdSegmentsS5 } from '../../blocks/op01-s-esd-segments-s5.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import { caseReceiptSchema } from '../../gates/receipt.ts'
import { failHigh, withFailures, type ArmableMeasurement } from '../measurement/injection.ts'
import { createMeasurement, type VariableId } from '../measurement/measurement.ts'
import type { ProcessValues } from '../network/subsystem.ts'
import type { PartFidelity } from './ce.ts'
import { endStateErrors, expectedEndState, type FinalElementRecord } from './levels.ts'
import { armingOn, boundaryLimitedItems, createPlatformSafety, safetyScanPeriod, scanIndex, tripBindingsOf, type FinalElementPort, type PlatformSafety, type ReceivedInputFailure, type SafetyArming } from './safety-node.ts'

const scan = op01Icss.get('safetyNodeScanPeriod_s')
const stroke = (tag: string): number => {
  const hub = ([...op01SHubInlet.get('shutdownValves'), ...op01SEsdSegmentsS5.get('valves')] as unknown as ReadonlyArray<{ tag: string; strokeTimeClose_s: number }>).find(valve => valve.tag === tag)
  const cg = (op01CgTreesChokes.get('valves') as ReadonlyArray<{ tag: string; strokeTimeClose_s: number }>).find(valve => tag.startsWith(`OP01.CG.${valve.tag.replace('{nn}', '')}`))
  return (hub ?? cg)!.strokeTimeClose_s
}
const tripHigh = (volumeId: string) => (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === volumeId)!.tripHighPressure_Pa as number

/** Test double: on-off valves close at demand + stroke; the heater trips at its demand; `.BCL` once closed. Records
 * every demand with the scan instant it was made in (SP-02). */
const port = (modelled: ReadonlyArray<string>) => {
  const commanded = new Map<string, { action: 'close' | 'trip'; at_s: number }>()
  const demands: Array<{ tag: string; at_s: number; scan_s: number }> = []
  let now = 0
  const closedAt = (tag: string) => commanded.get(tag)!.at_s + stroke(tag)
  const elements: FinalElementPort = {
    models: tag => modelled.includes(tag),
    demand: (tag, action, at_s) => { if (action === 'open') throw new Error(`no node opens ${tag}`); demands.push({ tag, at_s, scan_s: now }); if (!commanded.has(tag)) commanded.set(tag, { action, at_s }) },
    status: (terminal, t_s) => { const tag = terminal.replace(/\.BCL$/, ''); return commanded.has(tag) && closedAt(tag) <= t_s },
    records: () => [...commanded].map(([tag, { action, at_s }]): FinalElementRecord => tag.endsWith('20HA5001')
      ? { tag, action, commanded_s: at_s, element: 'heater' }
      : { tag, action, commanded_s: at_s, element: 'on-off', ...(closedAt(tag) <= now ? { closed_s: closedAt(tag) } : {}) }),
  }
  return { elements, demands, at: (t_s: number) => { now = t_s } }
}
/** A measurement double: each tag reads `values` as sampled at the last `sample`. */
const measurement = (values: Map<string, number>): ArmableMeasurement => {
  let sampled_s = Number.NaN
  return { arm: () => {}, has: () => true, sample: t_s => { sampled_s = t_s }, read: tag => ({ tag, variableId: `level.${tag}`, value: values.get(tag)!, sampled_s }), saveState: () => [], loadState: () => {} }
}
const truth = ['pressure.OP01.S.20VA005', 'level.OP01.S.20VA005', 'interfaceLevel.OP01.S.20VA005', 'level.OP01.S.20VA002', 'interfaceLevel.OP01.S.20VA002', 'oilBayLevel.OP01.S.20VA002', 'pressure.OP01.C.rf1-multiphase-pipeline', 'pressure.OP01.CG.production-manifold']
const fidelity: PartFidelity = { computes: (id: VariableId) => truth.includes(id), mpPressureHeld: true }
const platform = (p: ReturnType<typeof port>, m: ArmableMeasurement) => ({ elements: p.elements, measurement: m, fieldScanPeriod_s: scan, armed_s: 0, fidelity })
/** sample (t_k) → scan (t_k) → advance, at t_k = k · scan from the arm instant 0. */
const run = (safety: PlatformSafety, m: ArmableMeasurement, p: ReturnType<typeof port>, until_s: number, each?: (t: number) => void, truthAt: ProcessValues = { read: () => 0 }) => {
  for (let k = 1; k * scan <= until_s + scan / 2; k++) { const t = k * scan; each?.(t); p.at(t); m.sample(t, truthAt); safety.scan(t) }
}
const silviaValves = ['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5003', 'OP01.S.20XV5007', 'OP01.S.20HA5001']
const hippsValves = ['OP01.S.20XV5005', 'OP01.S.20XV5006']
const mp = (key: 'levelTripHigh_m' | 'levelTripLow_m') => op01SMpSeparator.get(key) as number
const silviaIndications = () => new Map([['OP01.S.20PT5002', 4.43e6], ['OP01.S.20PT5004', 4.43e6], ['OP01.S.20LT5004', 1.2], ['OP01.S.20LT5005', 0.5],
  ['20LT2004', (mp('levelTripHigh_m') + mp('levelTripLow_m')) / 2], ['20LT2005', 1], ['20LT2006', 1]])
const received: ReceivedInputFailure = { failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }
const rc53: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1'], failures: [], received: [], commands: [] }

describe('safetyScanPeriod and the scan grid', () => {
  test('the icss safety scan when it equals the field scan, else refused; t_k = k · scan, off-grid refused', () => {
    expect(safetyScanPeriod(scan)).toBe(scan)
    expect(() => safetyScanPeriod(scan * 2)).toThrow('unsupported')
    expect(scanIndex(351 * scan, scan)).toBe(351)
    expect(() => scanIndex(scan / 2, scan)).toThrow('off the scan grid')
  })
  test('a scan skipping an instant, or scanned before the sample at its instant, refuses', () => {
    const p = port(silviaValves), m = measurement(silviaIndications())
    const safety = createPlatformSafety('silvia', rc53, platform(p, m))
    expect(() => safety.scan(2 * scan)).toThrow('consecutive')
    expect(() => safety.scan(scan)).toThrow('sample before scan')
  })
})

describe('RC-53: 20VA005 LALL on 20LT5004 (SIF OP01.S.SIF.20VA005-LALL)', () => {
  const values = silviaIndications()
  const p = port(silviaValves), m = measurement(values)
  const safety = createPlatformSafety('silvia', rc53, platform(p, m))
  run(safety, m, p, 10, t => { if (t >= 1.0) values.set('OP01.S.20LT5004', op01SHubInlet.get('levelTripLow_m')) })
  const records = safety.records()
  const psd = records.find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!
  test('SB latched at the detecting scan, 20XV5001 commanded one scan later, closed after its stroke', () => {
    expect(psd.latches.find(latch => latch.tag === 'OP01.S.SB.20VA005-LALL')).toMatchObject({ kind: 'SB', at_s: 1.0, firstOut: ['20VA005-LALL'] })
    const valve = psd.finalElements.find(element => element.tag === 'OP01.S.20XV5001')!
    expect(valve.commanded_s).toBe(11 * scan)
    expect(valve.closed_s! - 1.0).toBeCloseTo(scan + stroke('OP01.S.20XV5001'), 9)
  })
  test('every demand is stamped with the scan it is made in (at_s === t), once per tag', () => {
    expect(p.demands.map(d => d.tag)).toEqual(['OP01.S.20XV5001', 'OP01.S.20HA5001'])
    for (const d of p.demands) expect(d.at_s).toBe(d.scan_s)
  })
  test('the heater trips on the closed switch read at the next scan; no LB; RC-53 end state met', () => {
    expect(psd.latches.find(latch => latch.tag === 'OP01.S.SB.DT-20HA5001')!.at_s).toBeCloseTo(1.0 + scan + stroke('OP01.S.20XV5001') + scan, 9)
    expect(psd.latches.filter(latch => latch.kind === 'LB')).toEqual([])
    expect(records.flatMap(record => record.warnings)).toEqual([])
    expect(psd.notEvaluated.map(item => item.causeId)).toContain('20HA5001-element-TSHH')
    expect(endStateErrors(records.flatMap(r => r.latches), records.flatMap(r => r.finalElements), expectedEndState('RC-53'))).toEqual([])
  })
  test('the 20VA002 PAHH is boundary-limited: its USD-20VA002 item reported as `MP p held (W2-23)`, not passed', () => {
    expect(boundaryLimitedItems(records, expectedEndState('RC-53'))).toEqual([{ item: 'lbMustNotLatch', tag: 'OP01.S.LB.USD-20VA002', causeId: '20VA002-PAHH', label: 'MP p held (W2-23)' }])
  })
  test('the records parse into the strict receipt schema (SL-06)', () => {
    const injections = [{ kind: 'signal-held' as const, target: 'OP01.S.20LT5001', from_s: 0 }]
    expect(() => caseReceiptSchema.shape.safety.unwrap().parse({ points: [{ pointId: 'rf1', nodes: records, injections }] })).not.toThrow()
  })
  test('20VA002 level at levelTripHigh_m latches USD-20VA002: rc53 counts lbMustNotLatch (the item is measured)', () => {
    const v = silviaIndications(); v.set('20LT2004', mp('levelTripHigh_m'))
    const q = port(silviaValves), n = measurement(v)
    const s = createPlatformSafety('silvia', rc53, platform(q, n))
    run(s, n, q, 0.3)
    const r = s.records()
    expect(endStateErrors(r.flatMap(x => x.latches), r.flatMap(x => x.finalElements), expectedEndState('RC-53')).map(e => `${e.item} ${e.tag}`)).toContain('lbMustNotLatch OP01.S.LB.USD-20VA002')
  })
  test('a HIPPS trip acts from its own node: latched, and 20XV5005 and 20XV5006 demanded', () => {
    const v = silviaIndications(); v.set('OP01.S.20PT5004', tripHigh('OP01.S.20VA005')); v.set('OP01.S.20PT5002', 0.5 * tripHigh('OP01.S.20VA005') + 0.5 * 4.43e6)
    const q = port([...silviaValves, ...hippsValves]), n = measurement(v)
    const s = createPlatformSafety('silvia', rc53, platform(q, n))
    run(s, n, q, 0.3)
    const node = (id: string) => s.records().find(record => record.nodeId === id)!
    expect(node('OP01.S.NODE.HIPPS-1').latches.map(latch => latch.tag)).toEqual(['OP01.S.SB.20VA005-HIPPS'])
    expect(node('OP01.S.NODE.PSD-1').latches.map(latch => latch.tag)).not.toContain('OP01.S.SB.20VA005-HIPPS')
    expect(q.demands.map(d => d.tag)).toEqual(expect.arrayContaining(['OP01.S.20XV5005', 'OP01.S.20XV5006']))
  })
})

describe('SP-03: one measurement per platform, failures armed once, read by the loop and the node', () => {
  const variables = ['pressure.OP01.S.20VA005', 'level.OP01.S.20VA005', 'interfaceLevel.OP01.S.20VA005']
  const f: PartFidelity = { computes: id => variables.includes(id), mpPressureHeld: true }
  const level = { now: 1.2 }
  const truthAt: ProcessValues = { read: id => (id === 'level.OP01.S.20VA005' ? level.now : id.startsWith('interface') ? 0.5 : 4.43e6) }
  const m = withFailures(createMeasurement([{ tag: 'OP01.S.20LT5001', variableId: 'level.OP01.S.20VA005' }, ...tripBindingsOf(['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1'], f)]))
  m.sample(0, truthAt)
  const p = port(silviaValves)
  const safety = createPlatformSafety('silvia', { ...rc53, failures: [failHigh('OP01.S.20LT5001', 0)] }, { ...platform(p, m), fidelity: f })
  run(safety, m, p, 1.0, t => { if (t >= 1.0) level.now = op01SHubInlet.get('levelTripLow_m') }, truthAt)
  test('20LIC5001 reads the failed 20LT5001 (2.99 m) and LALL trips on 20LT5004 (truth) from the same instance', () => {
    expect(m.read('OP01.S.20LT5001').value).toBe(2.99)
    expect(m.read('OP01.S.20LT5004').value).toBe(op01SHubInlet.get('levelTripLow_m'))
    expect(safety.records().find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!.latches.find(latch => latch.tag === 'OP01.S.SB.20VA005-LALL')).toMatchObject({ at_s: 1.0 })
  })
  test('tripBindingsOf: Silvia PSD-1 one binding per tag (20VA002 levels with them under RC-53), CG the two PTs', () => {
    expect(tripBindingsOf(['OP01.S.NODE.PSD-1'], fidelity).map(b => b.tag).sort()).toEqual(['20LT2003', '20LT2004', '20LT2005', '20LT2006', 'OP01.S.20LT2007', 'OP01.S.20LT2008', 'OP01.S.20LT5004', 'OP01.S.20LT5005', 'OP01.S.20LT5006', 'OP01.S.20LT5007', 'OP01.S.20PT5002', 'OP01.S.20PT5007'] /* two readings a trip */)
    expect(tripBindingsOf(['OP01.S.NODE.HIPPS-1'], fidelity).map(b => b.tag)).toEqual(['OP01.S.20PT5004'])
    expect(tripBindingsOf(['OP01.CG.NODE.PSD-1'], fidelity)).toEqual([{ tag: 'OP01.CG.13PT0011', variableId: 'pressure.OP01.C.rf1-multiphase-pipeline' }, { tag: 'OP01.CG.13PT0009', variableId: 'pressure.OP01.CG.production-manifold' }])
  })
})

describe('armingOn (SL-02): one field arming split per platform', () => {
  const field: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [failHigh('OP01.S.20LT5001', 0)], received: [received], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] }
  test('Silvia takes its nodes, failure and press; Carl-Gustaf its nodes and the received input', () => {
    expect(armingOn('silvia', field)).toEqual({ nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1'], failures: field.failures, received: [], commands: field.commands })
    expect(armingOn('carl-gustaf', field)).toEqual({ nodes: ['OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [received], commands: [] })
  })
  test('an item on neither template refuses', () => {
    expect(() => armingOn('silvia', { ...field, commands: [{ causeId: 'PSD-manual-nowhere', at_s: 0 }] })).toThrow('neither template')
  })
})

describe('RC-14: Silvia PSD by PSD-manual-silvia-cr at 0⁺; Carl-Gustaf on its own line PAHH', () => {
  const field: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [received], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] }
  const s = port(silviaValves), sm = measurement(silviaIndications())
  const silvia = createPlatformSafety('silvia', field, platform(s, sm))
  run(silvia, sm, s, 6)
  const sv = silvia.records().find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!
  test('PSD latched at the first scan; every USD activated by it with its first-out', () => {
    expect(sv.latches.find(latch => latch.tag === 'OP01.S.LB.PSD')).toMatchObject({ at_s: scan, firstOut: ['PSD-manual-silvia-cr'] })
    const usd = sv.latches.filter(latch => latch.tag.startsWith('OP01.S.LB.USD-'))
    expect(usd.length).toBe(7)
    for (const latch of usd) expect(latch).toMatchObject({ activatedBy: 'OP01.S.LB.PSD', firstOut: ['PSD-manual-silvia-cr'] })
  })
  test('hub-inlet valves commanded one scan after, each once (20XV5001 by PSD and USD); S1 elements logic-only; ES SBs and ESD not latched', () => {
    for (const tag of ['OP01.S.20XV5003', 'OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5007']) expect(sv.finalElements.find(e => e.tag === tag)!.commanded_s).toBe(2 * scan)
    expect(s.demands.filter(d => d.tag === 'OP01.S.20XV5001').length).toBe(1)
    expect(sv.finalElements.find(e => e.tag === '20XV1003')).toMatchObject({ element: 'logic-only', action: 'close', label: 'final element at F0 (logic only)' })
    expect(sv.finalElements.find(e => e.tag === 'OP01.S.46XV0001')).toMatchObject({ element: 'logic-only', action: 'close' })
    expect(sv.finalElements.find(e => e.tag === '23KA001')).toMatchObject({ element: 'logic-only', action: 'trip' })
    expect(sv.finalElements.find(e => e.tag === 'OP01.S.KB.SYS-02')).toMatchObject({ element: 'logic-only', action: 'abort-sequence' })
    const all = silvia.records().flatMap(record => record.latches.map(latch => latch.tag))
    for (const tag of ['OP01.S.LB.ESD', 'OP01.S.LB.APS', 'OP01.S.SB.ES-20XV5003']) expect(all).not.toContain(tag)
  })
  test('an S2 element the platform does not model refuses (SP-01)', () => {
    const q = port(silviaValves.filter(tag => tag !== 'OP01.S.20XV5002')), n = measurement(silviaIndications())
    expect(() => run(createPlatformSafety('silvia', field, platform(q, n)), n, q, 0.3)).toThrow('not logic-only')
  })

  const values = new Map([['OP01.CG.13PT0011', 6e6], ['OP01.CG.13PT0009', 6e6]])
  const cgValves = [1, 2, 3, 4].flatMap(n => [`OP01.CG.13XV0002-P0${n}`, `OP01.CG.13XV0003-P0${n}`])
  const c = port(cgValves), cm = measurement(values)
  const cg = createPlatformSafety('carl-gustaf', field, platform(c, cm))
  run(cg, cm, c, 40, t => { if (t >= 5) values.set('OP01.CG.13PT0011', tripHigh('OP01.C.rf1-multiphase-pipeline')) })
  const node = cg.records().find(record => record.nodeId === 'OP01.CG.NODE.PSD-1')!
  test('isolation: from the PAHH latch to the last wing or master closed = one scan + 30 s (30.1 s)', () => {
    const lb = node.latches.find(latch => latch.tag === 'OP01.CG.LB.PSD')!
    expect(lb).toMatchObject({ at_s: 5, firstOut: ['cg-line-PAHH'] })
    expect(node.finalElements.filter(e => e.element === 'on-off').length).toBe(8)
    expect(Math.max(...node.finalElements.filter(e => e.element === 'on-off').map(e => e.closed_s!)) - lb.at_s!).toBeCloseTo(30.1, 9)
    expect(node.received).toEqual([received])
  })
  test('a port lacking a producer valve (P04) refuses; a healthy received input refuses naming the parked leaf', () => {
    const q = port(cgValves.filter(tag => !tag.endsWith('P04'))), n = measurement(new Map([['OP01.CG.13PT0011', tripHigh('OP01.C.rf1-multiphase-pipeline')], ['OP01.CG.13PT0009', 6e6]]))
    expect(() => run(createPlatformSafety('carl-gustaf', field, platform(q, n)), n, q, 0.3)).toThrow('13XV0002-P04')
    expect(() => createPlatformSafety('carl-gustaf', { ...field, received: [] }, platform(c, cm))).toThrow('parked: cross.ts (D2-61)')
  })
})
