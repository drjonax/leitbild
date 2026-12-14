// Boundary test of kernel/logic/safety-node against the page's hand cases (sif-register *Response time against
// process safety time*, reference-cases RC-53 and RC-14): a latch at scan t_k releases its demand at t_k + one scan;
// RC-53's LALL SB closes 20XV5001 and the closed switch trips the heater with no LB; RC-14's Silvia PSD press latches
// PSD and activates every USD, with the S1 elements logic-only; Carl-Gustaf's line PAHH isolates every wing and
// master at one scan + 30 s = 30.1 s; HIPPS logged only; the healthy hub-to-wellhead input refused (D2-61).
import { describe, expect, test } from 'bun:test'
import { op01CgTreesChokes } from '../../blocks/op01-cg-trees-chokes.ts'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import type { Measurement } from '../measurement/measurement.ts'
import { endStateErrors, type FinalElementRecord } from './levels.ts'
import { createPlatformSafety, safetyScanPeriod, type FinalElementPort, type ReceivedInputFailure, type SafetyArming } from './safety-node.ts'

const scan = op01Icss.get('safetyNodeScanPeriod_s')
const stroke = (tag: string): number => {
  const hub = (op01SHubInlet.get('shutdownValves') as ReadonlyArray<{ tag: string; strokeTimeClose_s: number }>).find(valve => valve.tag === tag)
  const cg = (op01CgTreesChokes.get('valves') as ReadonlyArray<{ tag: string; strokeTimeClose_s: number }>).find(valve => tag.startsWith(`OP01.CG.${valve.tag.replace('{nn}', '')}`))
  return (hub ?? cg)!.strokeTimeClose_s
}
const tripHigh = (volumeId: string) => (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === volumeId)!.tripHighPressure_Pa as number

/** Test double: on-off valves close at demand + stroke; the heater trips at its demand; `.BCL` once closed. */
const port = (modelled: ReadonlyArray<string>) => {
  const commanded = new Map<string, { action: 'close' | 'trip'; at_s: number }>()
  let now = 0
  const closedAt = (tag: string) => commanded.get(tag)!.at_s + stroke(tag)
  const elements: FinalElementPort = {
    models: tag => modelled.includes(tag),
    demand: (tag, action, at_s) => { if (!commanded.has(tag)) commanded.set(tag, { action, at_s }) },
    status: terminal => { const tag = terminal.replace(/\.BCL$/, ''); return commanded.has(tag) && closedAt(tag) <= now },
    records: () => [...commanded].map(([tag, { action, at_s }]): FinalElementRecord => tag.endsWith('20HA5001')
      ? { tag, action, commanded_s: at_s, element: 'heater' }
      : { tag, action, commanded_s: at_s, element: 'on-off', ...(closedAt(tag) <= now ? { closed_s: closedAt(tag) } : {}) }),
  }
  return { elements, advance: (t_s: number) => { now = t_s } }
}
const measurement = (values: Map<string, number>): Measurement => ({ sample: () => {}, read: tag => ({ tag, variableId: `level.${tag}`, value: values.get(tag)!, sampled_s: 0 }) })
const run = (safety: { scan: (t: number) => void }, advance: (t: number) => void, until_s: number, each?: (t: number) => void) => {
  for (let k = 1; k * scan <= until_s + scan / 2; k++) { const t = Math.round(k * scan * 1e6) / 1e6; advance(t); each?.(t); safety.scan(t) }
}
const silviaValves = ['OP01.S.20XV5001', 'OP01.S.20XV5002', 'OP01.S.20XV5003', 'OP01.S.20HA5001']
const silviaIndications = () => new Map([['OP01.S.20PT5002', 4.43e6], ['OP01.S.20PT5004', 4.43e6], ['OP01.S.20LT5004', 1.2], ['OP01.S.20LT5005', 0.5]])
const received: ReceivedInputFailure = { failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }

describe('safetyScanPeriod', () => {
  test('the icss safety scan when it equals the field scan, else refused', () => {
    expect(safetyScanPeriod(scan)).toBe(scan)
    expect(() => safetyScanPeriod(scan * 2)).toThrow('unsupported')
  })
})

describe('RC-53: 20VA005 LALL on 20LT5004 (SIF OP01.S.SIF.20VA005-LALL)', () => {
  const values = silviaIndications()
  const { elements, advance } = port(silviaValves)
  const arming: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1'], failures: [], received: [], commands: [] }
  const safety = createPlatformSafety('silvia', arming, elements, measurement(values), scan)
  run(safety, advance, 10, t => { if (t >= 1.0) values.set('OP01.S.20LT5004', op01SHubInlet.get('levelTripLow_m')) })
  const records = safety.records()
  const psd = records.find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!
  test('SB latched at the detecting scan, 20XV5001 commanded one scan later, closed after its 3.0 s stroke', () => {
    expect(psd.latches.find(latch => latch.tag === 'OP01.S.SB.20VA005-LALL')).toMatchObject({ kind: 'SB', at_s: 1.0, firstOut: ['20VA005-LALL'] })
    const valve = psd.finalElements.find(element => element.tag === 'OP01.S.20XV5001')!
    expect(valve.commanded_s).toBeCloseTo(1.1, 9)
    expect(valve.closed_s! - 1.0).toBeCloseTo(scan + stroke('OP01.S.20XV5001'), 9)
  })
  test('the heater trips on the closed switch read at the next scan; no LB; RC-53 end state met; HIPPS logged only', () => {
    expect(psd.latches.find(latch => latch.tag === 'OP01.S.SB.DT-20HA5001')!.at_s).toBeCloseTo(4.2, 9)
    expect(psd.latches.filter(latch => latch.kind === 'LB')).toEqual([])
    expect(psd.warnings).toEqual([{ causeId: '20VA005-HIPPS', label: 'Q-LOGIC (D2-06)', tripped: false }])
    expect(psd.notEvaluated.map(item => item.causeId)).toContain('20HA5001-element-TSHH')
    const expected = { finalElements: [{ tag: 'OP01.S.20XV5001', endAction: 'close' }, { tag: 'OP01.S.20HA5001', endAction: 'trip' }], sbMustLatch: ['OP01.S.SB.20VA005-LALL', 'OP01.S.SB.DT-20HA5001'], lbMustLatch: [], lbMustNotLatch: ['OP01.S.LB.PSD', 'OP01.S.LB.USD-20VA002'], mustNotAct: ['OP01.S.20XV5002', 'OP01.S.20XV5003'], firstOutCauseIds: { 'OP01.S.SB.20VA005-LALL': { causeId: '20VA005-LALL' } } }
    expect(endStateErrors(records.flatMap(r => r.latches), records.flatMap(r => r.finalElements), expected)).toEqual([])
  })
  test('a HIPPS trip is logged as a warning, never latched or demanded', () => {
    const v = silviaIndications(); v.set('OP01.S.20PT5004', tripHigh('OP01.S.20VA005')); v.set('OP01.S.20PT5002', 0.5 * tripHigh('OP01.S.20VA005') + 0.5 * 4.43e6)
    const p = port(silviaValves)
    const s = createPlatformSafety('silvia', arming, p.elements, measurement(v), scan)
    run(s, p.advance, 0.3)
    const node = s.records().find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!
    expect(node.warnings[0]).toMatchObject({ tripped: true, at_s: scan })
    expect(node.latches.map(latch => latch.tag)).not.toContain('OP01.S.SB.20VA005-HIPPS')
  })
})

describe('RC-14: Silvia PSD by PSD-manual-silvia-cr at 0⁺; Carl-Gustaf on its own line PAHH', () => {
  const s = port(silviaValves)
  const silvia = createPlatformSafety('silvia', { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1'], failures: [], received: [], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0 }] }, s.elements, measurement(silviaIndications()), scan)
  run(silvia, s.advance, 6)
  const sv = silvia.records().find(record => record.nodeId === 'OP01.S.NODE.PSD-1')!
  test('PSD latched at the first scan; every USD activated by it with its first-out', () => {
    expect(sv.latches.find(latch => latch.tag === 'OP01.S.LB.PSD')).toMatchObject({ at_s: scan, firstOut: ['PSD-manual-silvia-cr'] })
    const usd = sv.latches.filter(latch => latch.tag.startsWith('OP01.S.LB.USD-'))
    expect(usd.length).toBe(7)
    for (const latch of usd) expect(latch).toMatchObject({ activatedBy: 'OP01.S.LB.PSD', firstOut: ['PSD-manual-silvia-cr'] })
  })
  test('hub-inlet valves commanded one scan after; S1 elements logic-only, labelled; ES SBs and ESD not latched', () => {
    for (const tag of ['OP01.S.20XV5003', 'OP01.S.20XV5001', 'OP01.S.20XV5002']) expect(sv.finalElements.find(e => e.tag === tag)!.commanded_s).toBeCloseTo(2 * scan, 9)
    expect(sv.finalElements.find(e => e.tag === '20XV1003')).toMatchObject({ element: 'logic-only', action: 'close', label: 'final element at F0 (logic only)' })
    expect(sv.finalElements.find(e => e.tag === '23KA001')).toMatchObject({ element: 'logic-only', action: 'trip' })
    const all = silvia.records().flatMap(record => record.latches.map(latch => latch.tag))
    for (const tag of ['OP01.S.LB.ESD', 'OP01.S.LB.APS', 'OP01.S.SB.ES-20XV5003']) expect(all).not.toContain(tag)
  })

  const values = new Map([['OP01.CG.13PT0011', 6e6], ['OP01.CG.13PT0009', 6e6]])
  const c = port([1, 2, 3, 4].flatMap(n => [`OP01.CG.13XV0002-P0${n}`, `OP01.CG.13XV0003-P0${n}`]))
  const cgArming: SafetyArming = { nodes: ['OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], received: [received], commands: [] }
  const cg = createPlatformSafety('carl-gustaf', cgArming, c.elements, measurement(values), scan)
  run(cg, c.advance, 40, t => { if (t >= 5) values.set('OP01.CG.13PT0011', tripHigh('OP01.C.rf1-multiphase-pipeline')) })
  const node = cg.records().find(record => record.nodeId === 'OP01.CG.NODE.PSD-1')!
  test('isolation: from the PAHH latch to the last wing or master closed = one scan + 30 s (30.1 s)', () => {
    const lb = node.latches.find(latch => latch.tag === 'OP01.CG.LB.PSD')!
    expect(lb).toMatchObject({ at_s: 5, firstOut: ['cg-line-PAHH'] })
    expect(node.finalElements.length).toBe(8)
    expect(Math.max(...node.finalElements.map(e => e.closed_s!)) - lb.at_s!).toBeCloseTo(30.1, 9)
    expect(node.received).toEqual([received])
  })
  test('a healthy received input refuses, naming the parked leaf; an unknown command refuses', () => {
    expect(() => createPlatformSafety('carl-gustaf', { ...cgArming, received: [] }, c.elements, measurement(values), scan)).toThrow('cross-platform leaf')
    expect(() => createPlatformSafety('carl-gustaf', { ...cgArming, commands: [{ causeId: 'PSD-manual-nowhere', at_s: 0 }] }, c.elements, measurement(values), scan)).toThrow('unsupported')
  })
})
