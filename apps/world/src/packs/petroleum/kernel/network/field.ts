// The field (NUM; owner decision 1, owner Q3): platform subnetworks plus connection edges compiled into one system
// under one integrator, with one field time. In S1 no port is crossed (Silvia's own-entry port is fed by the boundary
// stream), so the edge list is empty; S2 adds the interfield line as edges and inventories, not a new mechanism.
import type { AlarmTransition } from '../logic/alarms.ts'
import type { AdvanceReport, Integrator, IntegratorState, KernelSystem } from './integrator.ts'
import type { PlatformSubsystem, SubsystemCheckpoint, SubsystemTruth } from './subsystem.ts'

export interface PortConnection {
  readonly from: { readonly plantId: string; readonly portId: string }
  readonly to: { readonly plantId: string; readonly portId: string }
}

export interface FieldCheckpoint {
  readonly kind: 'petroleum.field-checkpoint'
  readonly version: 1
  readonly fidelity: 'F0' | 'F1'
  readonly time_s: number
  readonly integrator: IntegratorState
  readonly subsystems: Readonly<Record<string, SubsystemCheckpoint>>
}

/** A field event: an alarm transition of a platform at a scan instant. */
export interface FieldEvent {
  readonly plantId: string
  readonly transition: AlarmTransition
}

export interface Field {
  readonly subsystems: ReadonlyArray<PlatformSubsystem>
  readonly fidelity: 'F0' | 'F1'
  readonly scanPeriod_s: number
  readonly time_s: () => number
  readonly advance: (to_s: number) => AdvanceReport
  readonly get: (plantId: string) => PlatformSubsystem
  readonly truth: (plantId: string) => SubsystemTruth & { readonly time_s: number }
  readonly checkpoint: () => FieldCheckpoint
  /** Every event goes to every subscriber at its scan; nothing is drained. Returns the unsubscribe. */
  readonly subscribe: (handler: (event: FieldEvent) => void) => () => void
}

/** The subnetworks' differential states laid end to end, in subnetwork order. */
const slices = (parts: ReadonlyArray<PlatformSubsystem>, y: Float64Array) => {
  let at = 0
  return parts.map(part => y.subarray(at, (at += part.size)))
}

// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createField = (
  subnetworks: ReadonlyArray<PlatformSubsystem>,
  edges: ReadonlyArray<PortConnection>,
  options: { readonly integrator: Integrator; readonly start?: FieldCheckpoint | undefined },
): Field => {
  const { integrator, start } = options
  const hasPort = (end: PortConnection['from']) => subnetworks.some(item => item.plantId === end.plantId && item.ports.some(port => port.portId === end.portId))
  for (const edge of edges) if (!hasPort(edge.from) || !hasPort(edge.to)) throw new Error(`edge ${edge.from.plantId}/${edge.from.portId} → ${edge.to.plantId}/${edge.to.portId} names a port no subnetwork has`)
  if (edges.length > 0) throw new Error('unsupported in S1: no connection item crosses a template port')
  if (start !== undefined) {
    if (start.fidelity !== integrator.fidelity) throw new Error(`unsupported: a ${start.fidelity} checkpoint cannot start a ${integrator.fidelity} field`)
    integrator.restore(start.integrator)
    const saved = Object.keys(start.subsystems).sort().join(', ')
    if (saved !== subnetworks.map(part => part.plantId).sort().join(', ')) throw new Error(`unsupported: the checkpoint holds platforms ${saved || 'none'}, not this field's`)
  }
  let time_s = start?.time_s ?? 0
  const handlers = new Set<(event: FieldEvent) => void>()
  const size = subnetworks.reduce((sum, part) => sum + part.size, 0)
  const system: KernelSystem = {
    size,
    state: () => {
      const y = new Float64Array(size)
      slices(subnetworks, y).forEach((slice, j) => slice.set(subnetworks[j]!.state()))
      return y
    },
    setState: y => slices(subnetworks, y).forEach((slice, j) => subnetworks[j]!.setState(slice)),
    derivative: (t_s, y, dy) => {
      const dys = slices(subnetworks, dy)
      slices(subnetworks, y).forEach((slice, j) => subnetworks[j]!.derivative(t_s, slice, dys[j]!))
    },
    evaluate: (t_s, y) => slices(subnetworks, y).forEach((slice, j) => subnetworks[j]!.evaluate(t_s, slice)),
    scan: t_s => {
      for (const part of subnetworks) part.scan(t_s, transition => { for (const handler of handlers) handler({ plantId: part.plantId, transition }) })
    },
  }
  const get = (plantId: string) => {
    const found = subnetworks.find(item => item.plantId === plantId)
    if (found === undefined) throw new Error(`no platform ${plantId} in this field`)
    return found
  }
  return {
    subsystems: subnetworks, fidelity: integrator.fidelity, scanPeriod_s: integrator.scanPeriod_s, get,
    time_s: () => time_s,
    advance: to_s => {
      const report = integrator.advance(system, time_s, to_s)
      time_s = Math.max(time_s, to_s)
      return report
    },
    truth: plantId => ({ time_s, ...get(plantId).truth() }),
    checkpoint: () => ({
      kind: 'petroleum.field-checkpoint', version: 1, fidelity: integrator.fidelity, time_s,
      integrator: integrator.checkpoint(),
      subsystems: Object.fromEntries(subnetworks.map(part => [part.plantId, part.checkpoint()])),
    }),
    subscribe: handler => {
      handlers.add(handler)
      return () => { handlers.delete(handler) }
    },
  }
}
