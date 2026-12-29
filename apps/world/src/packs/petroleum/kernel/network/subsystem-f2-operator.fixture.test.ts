// The two F2 platforms at rf1 on their own, without the line and the integrator: for the tests of the operator's side.
import { deserialize, serialize } from 'node:v8'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01Rf1S2 } from '../../blocks/op01-rf1-s2.ts'
import { f2AlarmRecords } from '../logic/alarm-list.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import type { SafetyArming } from '../logic/safety-node.ts'
import { loadPropertyTableS2 } from '../properties/table-s2/adapter.ts'
import type { WriteCommand } from './subsystem.ts'
import { components, f2Scales, type F2Platform } from './subsystem-f2.ts'
import { createCarlGustafF2 } from './subsystem-f2-cg.ts'
import { createSilviaF2 } from './subsystem-f2-silvia.ts'
import { silviaFeedAt } from './subsystem-f2-silvia-held.ts'

export const scan = 0.1
const table = loadPropertyTableS2(), flash = { tolerance: 1e-14, maxIterations: 30 }
const lineId = 'OP01.C.rf1-multiphase-pipeline'
export const stack = (op01DesignBasisS2.get('pressureStacksS2') as unknown as ReadonlyArray<Record<string, number | string>>).find(item => item.volumeId === lineId)! as Record<string, number>
export const cgArming: SafetyArming = { nodes: ['OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1'], failures: [], commands: [],
  received: [{ failureId: 'hub-to-cg-shutdown-signal-failed', nodeId: 'OP01.CG.NODE.PSD-1', lbTag: 'OP01.S.LB.PSD', from_s: 0, label: 'hub-to-wellhead signal failed, undetected; leaf parked (D2-61)' }] }
export const wells = op01Rf1S2.get('carlGustafInstance').parameters.producers_count

/** One scan of the control valves' travels alone (no process step): each moves at its own rate and stops at its demand. */
const stroke = (part: F2Platform, portId: string, y: Float64Array) => {
  const dy = new Float64Array(part.size)
  part.portDerivative(0, y, new Map([[portId, { component_mol_per_s: new Float64Array(components().length), enthalpy_W: 0 }]]), dy)
  for (let r = 0; r < part.size; r++) if (part.steady.rowOwner(r).endsWith('.h')) y[r]! += dy[r]! * scan
  part.steady.rest!(y); part.setState(y)
}
/** A platform's state as a file would hold it, and a freshly started one put at it. */
const saved = (part: F2Platform, k: number) => serialize({ k, y: part.state(), state: part.steady.saveState!() })
const put = (part: F2Platform, y: Float64Array, bytes: Uint8Array): number => {
  const s = deserialize(bytes) as { k: number; y: Float64Array; state: never }
  y.set(s.y); part.setState(y); part.evaluate(0, y); part.steady.loadState!(s.state)
  return s.k
}
/** Carl-Gustaf at rf1 with every alarm of its own; the line's pressure is `line.now`. */
export const carlGustaf = (arming?: SafetyArming) => {
  const part = createCarlGustafF2({ plantId: 'CG', ports: [{ portId: 'prod-out', kind: 'production', usedInS1: false }], producers: wells, alarms: f2AlarmRecords('carl-gustaf') }, { table, pointId: 'rf1', flash, scales: { inflow_mol_per_s: 1, heatCapacity_W_per_K: 1 } })
  const y = new Float64Array(part.size)
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const line = { now: part.values.read('pressure.OP01.CG.production-manifold'), hubPsd: 0 }, truth = { read: (id: string) => (id === 'status.OP01.S.LB.PSD' ? line.hubPsd : id === `pressure.${lineId}` ? line.now : part.values.read(id)) }
  part.steady.observe!(truth, [])
  if (arming !== undefined) part.steady.arm!(arming, truth)
  let k = 0
  const events: AlarmTransition[] = []
  const go = (scans = 1) => { const from = events.length; for (let i = 0; i < scans; i++) { k++; stroke(part, 'prod-out', y); part.scan(k * scan, e => { events.push(e) }) } return events.slice(from).map(e => `${e.alarmId.split('.ALM.')[1]} ${e.change}`) }
  return { part, y, line, events, go, pause: () => saved(part, k), resume: (bytes: Uint8Array) => { k = put(part, y, bytes) }, now: () => k * scan, alarm: (id: string) => part.truth().alarms.find(a => a.alarmId === `OP01.CG.ALM.${id}`)! }
}

/** Silvia at rf1 with every alarm of its own, its loops started, the line's arrival pressure and the inlet choke the test's. */
export const silvia = (arming?: SafetyArming) => {
  const feed = { streamId: 'wells-inlet', fieldLifePoint: 'late' }, at = silviaFeedAt(feed, 'rf1', table)
  const ports = [{ portId: 'own-entry', kind: 'boundary-stream-inlet', usedInS1: true, at: { kind: 'node' as const, id: at.node } }, { portId: 'hub-inlet', kind: 'production', usedInS1: false }]
  const part = createSilviaF2({ plantId: 'S', ports, inletPortId: 'hub-inlet', feed, mpPressureHeld: true, alarms: f2AlarmRecords('silvia') }, { table, pointId: 'rf1', flash, scales: f2Scales(table, 'rf1', wells, at) })
  const y = new Float64Array(part.size), line = { arrival_Pa: 4.6e6 }, choke = { travel: 0.4 }
  part.steady.startGuess('rf1', y); part.setState(y); part.evaluate(0, y)
  const truth = { read: (id: string) => (id === `pressure.${lineId}.arrival` ? line.arrival_Pa : id === 'travel.OP01.S.20HV5001' ? choke.travel : id === `pressure.${lineId}` ? 5e6 : part.values.read(id)) }
  part.steady.observe!(truth, [{ valveTag: 'OP01.S.20HV5001', itemId: lineId, travel: () => choke.travel, move: h => { choke.travel = h } }])
  part.steady.started([], [])
  if (arming !== undefined) part.steady.arm!(arming, truth)
  let k = 0
  const go = (scans = 1) => { for (let i = 0; i < scans; i++) { k++; stroke(part, 'hub-inlet', y); part.scan(k * scan, () => {}) } }
  const seen = (tag: string) => { const t = part.truth(); return t.valves!.find(v => v.tag === tag) ?? t.drives!.find(d => d.tag === tag) }
  const send = (tag: string, command: WriteCommand) => { const r = part.write(tag, command); return r.ok ? 'ok' : r.reasonId }
  return { part, line, choke, go, pause: () => saved(part, k), resume: (bytes: Uint8Array) => { k = put(part, y, bytes) }, seen, send, loop: (tag: string) => part.truth().loops.find(l => l.loopTag === tag)! }
}
export const open = { kind: 'valve', position: 'open' } as const, close = { kind: 'valve', position: 'closed' } as const
export const silviaArming: SafetyArming = { nodes: ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1'], failures: [], received: [], commands: [{ causeId: 'PSD-manual-silvia-cr', at_s: 0.5 }] }

export const press = { kind: 'press' } as const, reset = { kind: 'reset' } as const
