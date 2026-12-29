// The operator's side of an F2 platform at its boundary (`scan`, `acknowledge`, `write`, `truth`), on Carl-Gustaf with
// two producers at rf1 and a line pressure the test sets, and on Silvia at its start.
import { describe, expect, test } from 'bun:test'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { f2AlarmRecords } from '../logic/alarm-list.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import { createCarlGustafF2 } from './subsystem-f2-cg.ts'

const scan = 0.1
const table = loadPropertyTableS2(), flash = { tolerance: 1e-14, maxIterations: 30 }
const lineId = 'OP01.C.rf1-multiphase-pipeline'
const stack = (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === lineId)! as Record<string, number>
const cgArming: SafetyArming = { nodes: ['OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], commands: [],
  received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }] }
const wells = op01Rf1S2.get('carlGustafInstance').parameters.producers_count

/** Carl-Gustaf at rf1 with every alarm of its own; the line's pressure is `line.now`. */
const carlGustaf = (arming?: SafetyArming) => {
  const part = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: wells, alarms: f2AlarmRecords('carl-gustaf') }, { table, pointId: 'rf1', flash, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const line = { now: part.values.read('pressure.OP01.CG.production-manifold') }, truth = { read: (id: string) => (id === `pressure.${lineId}` ? line.now : part.values.read(id)) }
  part.steady.observe!(truth)
  if (arming !== undefined) part.steady.arm!(arming, truth)
  let k = 0
  const events: AlarmTransition[] = []
  const go = (scans = 1) => { const from = events.length; for (let i = 0; i < scans; i++) { k++; part.scan(k * scan, e => { events.push(e) }) } return events.slice(from).map(e => `${e.alarmId.split('.ALM.')[1]} ${e.change}`) }
  return { part, y, line, events, go, now: () => k * scan, alarm: (id: string) => part.truth().alarms.find(a => a.alarmId === `OP01.CG.ALM.${id}`)! }
}

describe('alarms of a running platform', () => {
  test('without safety nodes the line\'s high pressure is announced, acknowledged at the next scan, and returns', () => {
    const cg = carlGustaf(), id = 'OP01.CG.ALM.rf1-multiphase-pipeline-PAH'
    expect(cg.go(2)).toEqual([])
    cg.line.now = stack.alarmHighPressure_Pa!
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH annunciated'])
    expect([cg.part.acknowledge!(id, 'c1'), cg.part.acknowledge!(id)]).toMatchObject([{ ok: true }, { ok: false, reasonId: 'not-unacknowledged' }])
    expect(cg.alarm('rf1-multiphase-pipeline-PAH').phase).toBe('activeUnacknowledged')
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH acknowledged'])
    expect(cg.events.at(-1)).toMatchObject({ causationId: 'c1', phase: 'activeAcknowledged' })
    cg.line.now = 0.9 * stack.alarmHighPressure_Pa!
    expect(cg.go()).toEqual(['rf1-multiphase-pipeline-PAH returned'])
    expect(cg.part.acknowledge!('OP01.S.ALM.PSD')).toMatchObject({ ok: false, reasonId: 'unknown-alarm' })
  })
  test('a trip: the trip\'s alarm and the PSD\'s come in at the scan the node latches, in that order of cause, with the first-out', () => {
    const cg = carlGustaf(cgArming)
    cg.go(3); cg.line.now = stack.tripHighPressure_Pa!
    expect(cg.go().sort()).toEqual(['PSD annunciated', 'line-PAHH annunciated', 'rf1-multiphase-pipeline-PAH annunciated'])
    expect(cg.alarm('PSD').firstOutCauseIds).toEqual(['cg-line-PAHH'])
  })
})
