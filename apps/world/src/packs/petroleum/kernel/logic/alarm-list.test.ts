// Boundary test of kernel/logic/alarm-list on the records at the pin: which alarms the F2 equipment has, a warning's
// limit and band, a trip's alarm without a band, a level's alarm with its first-out causes, the low warning taken off
// the list while the trip it leads to stands, and acknowledgement.
import { describe, expect, test } from 'bun:test'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { createAlarmList, f2AlarmIds, f2AlarmRecords, f2AlarmsOf } from './alarm-list.ts'
import type { LatchRecord } from './levels.ts'

const scan = 0.1
const listOf = (template: 'silvia' | 'carl-gustaf', ids: ReadonlyArray<string>) => {
  const values = new Map<string, number>(), latches = new Map<string, LatchRecord>()
  const list = createAlarmList(f2AlarmRecords(template).filter(r => ids.includes(r.alarmId)))
  let k = 0
  const reads = () => ({ indication: (tag: string) => { const { variableId } = list.bindings.find(b => b.tag === tag)!; return { tag, variableId, value: values.get(tag)!, sampled_s: k * scan } }, latch: (tag: string) => latches.get(tag) })
  return { list, values, latches, scan: (causes = new Map<string, string>()) => { k++; return list.scan(k * scan, reads(), causes).map(t => `${t.alarmId.split('.ALM.')[1]} ${t.change} ${t.phase}`) } }
}
const phase = (l: ReturnType<typeof listOf>, id: string) => l.list.truth().find(a => a.alarmId === id)!

describe('the alarms of the equipment in F2', () => {
  test('warnings, trips and levels of 20VA005, 20VA002, the manifold and the line; none on an action no node takes', () => {
    const ids = f2AlarmIds()
    for (const id of ['OP01.S.ALM.20VA005-LAH', 'OP01.S.ALM.20VA005-LAHH', 'OP01.S.ALM.20VA002-PAH', 'OP01.S.ALM.PSD', 'OP01.CG.ALM.line-PAHH', 'OP01.CG.ALM.rf1-multiphase-pipeline-PAL', 'OP01.CG.ALM.PSD']) expect(ids).toContain(id)
    for (const id of ['OP01.S.ALM.20VA001-LAH', 'OP01.S.ALM.20VA002-PAHH', 'OP01.S.ALM.20VA002-LAHH-ESD-1', 'OP01.S.ALM.20HA5001-element-TSHH']) expect(ids).not.toContain(id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(f2AlarmsOf(['OP01.CG.ALM.PSD'], 'silvia')).toEqual([])
    expect(() => f2AlarmsOf(['OP01.S.ALM.20VA001-LAH'], 'silvia')).toThrow('unsupported')
  })
  test('20VA005 LAH: in at its limit, held within its band, out below it; acknowledged after it came in', () => {
    const id = 'OP01.S.ALM.20VA005-LAH', l = listOf('silvia', [id]), limit = op01SHubInlet.get('levelAlarmHigh_m') as number, band = 0.155
    l.values.set('OP01.S.20LT5001', limit - 0.01); expect(l.scan()).toEqual([])
    l.values.set('OP01.S.20LT5001', limit); expect(l.scan(new Map([['level.OP01.S.20VA005', 'command-1']]))).toEqual(['20VA005-LAH annunciated activeUnacknowledged'])
    expect(l.list.acknowledge(id, 1, 'command-2')).toMatchObject({ change: 'acknowledged', phase: 'activeAcknowledged', causationId: 'command-2' })
    expect(l.list.refusal(id)?.reasonId).toBe('not-unacknowledged')
    l.values.set('OP01.S.20LT5001', limit - band / 2); expect(l.scan()).toEqual([])
    l.values.set('OP01.S.20LT5001', limit - band); expect(l.scan()).toEqual(['20VA005-LAH returned normal'])
    expect(l.list.refusal('OP01.S.ALM.none')?.reasonId).toBe('unknown-alarm')
    expect(l.list.limits()).toEqual([{ variableId: 'level.OP01.S.20VA005' as never, limit }, { variableId: 'level.OP01.S.20VA005' as never, limit: limit - band }])
  })
  test('a trip\'s alarm has no band: it stands at the limit and returns past it', () => {
    const id = 'OP01.S.ALM.20VA005-LAHH', l = listOf('silvia', [id]), limit = op01SHubInlet.get('levelTripHigh_m') as number
    l.values.set('OP01.S.20LT5004', limit); expect([l.scan(), l.scan()]).toEqual([['20VA005-LAHH annunciated activeUnacknowledged'], []])
    l.values.set('OP01.S.20LT5004', limit - 1e-6); expect(l.scan()).toEqual(['20VA005-LAHH returned clearedUnacknowledged'])
  })
})

describe('levels and designed suppression on Carl-Gustaf', () => {
  const psd = 'OP01.CG.ALM.PSD', pal = 'OP01.CG.ALM.rf1-multiphase-pipeline-PAL', tag = 'OP01.CG.13PT0011'
  test('the PSD\'s one alarm comes with its first-out cause and goes with the reset of its LB; the PAL is off the list meanwhile, and comes in on its own if it still stands', () => {
    const l = listOf('carl-gustaf', [psd, pal]), limit = phase(l, pal).limit
    l.values.set(tag, limit + 1e6); expect(l.scan()).toEqual([])
    l.latches.set('OP01.CG.LB.PSD', { tag: 'OP01.CG.LB.PSD', kind: 'LB', latched: true, at_s: 0.2, firstOut: ['cg-line-PAHH'] })
    expect(l.scan()).toEqual(['PSD annunciated activeUnacknowledged'])
    expect(phase(l, psd)).toMatchObject({ active: true, firstOutCauseIds: ['cg-line-PAHH'], priority: 'urgent', unit: '1' })
    l.values.set(tag, limit); expect(l.scan()).toEqual(['rf1-multiphase-pipeline-PAL suppressed suppressed'])
    expect(phase(l, pal).active).toBe(false)
    const saved = l.list.saveState(), other = listOf('carl-gustaf', [psd, pal]); other.list.loadState(saved)
    expect(other.list.truth()).toEqual(l.list.truth())
    l.latches.delete('OP01.CG.LB.PSD')
    expect(l.scan().sort()).toEqual(['PSD returned clearedUnacknowledged', 'rf1-multiphase-pipeline-PAL annunciated activeUnacknowledged'])
    expect(phase(l, psd).firstOutCauseIds).toBeUndefined()
  })
})
