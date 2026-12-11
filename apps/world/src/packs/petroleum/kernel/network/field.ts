// The field (NUM; owner decision 1, owner Q3): platform subnetworks plus connection edges compiled into one system
// under one integrator, with one field time. In S1 no port is crossed (Silvia's own-entry port is fed by the boundary
// stream), so the edge list is empty; S2 adds the interfield line as edges and inventories, not a new mechanism.
import type { AlarmTransition } from '../logic/alarms.ts'
import { ValidityEvent, type ValidityReasonId } from '../properties/validity.ts'
import type { AdvanceReport, Integrator, IntegratorState, KernelSystem } from './integrator.ts'
import type { PlatformSubsystem, SubsystemCheckpoint, SubsystemTruth } from './subsystem.ts'

export interface PortConnection {
  readonly from: { readonly plantId: string; readonly portId: string }
  readonly to: { readonly plantId: string; readonly portId: string }
}
/** The property table and K model a field evaluates with (SE-27); a checkpoint restores only under the same. */
export interface FieldProperties { readonly tableId: string; readonly tableSha256: string; readonly kset: 'table-per-state' }
export interface FieldCheckpoint {
  readonly kind: 'petroleum.field-checkpoint'
  readonly version: 2
  readonly fidelity: 'F0' | 'F1'
  readonly time_s: number
  readonly properties: FieldProperties
  readonly integrator: IntegratorState
  readonly subsystems: Readonly<Record<string, SubsystemCheckpoint>>
}
/** An alarm transition of a platform at a scan instant, or a validity event that stopped the field at `t_s`, the
 * instant whose evaluation raised it (IC-13); `plantId` names the platform whose evaluation raised it. */
export type FieldEvent =
  | { readonly kind: 'alarm'; readonly plantId: string; readonly transition: AlarmTransition }
  | { readonly kind: 'validity'; readonly t_s: number; readonly reasonId: ValidityReasonId; readonly message: string; readonly volumeId?: string; readonly plantId?: string }
export interface Field {
  readonly subsystems: ReadonlyArray<PlatformSubsystem>
  readonly fidelity: 'F0' | 'F1'
  readonly scanPeriod_s: number
  readonly properties: FieldProperties
  readonly time_s: () => number
  /** On a validity event the field stays at its last completed scan (state and time), publishes the event and
   * throws it; every later advance throws it again until a new field is built from a checkpoint. */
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
  options: { readonly integrator: Integrator; readonly properties: FieldProperties; readonly start?: FieldCheckpoint | undefined },
): Field => {
  const { integrator, properties, start } = options
  const hasPort = (end: PortConnection['from']) => subnetworks.some(item => item.plantId === end.plantId && item.ports.some(port => port.portId === end.portId))
  for (const edge of edges) if (!hasPort(edge.from) || !hasPort(edge.to)) throw new Error(`edge ${edge.from.plantId}/${edge.from.portId} → ${edge.to.plantId}/${edge.to.portId} names a port no subnetwork has`)
  if (edges.length > 0) throw new Error('unsupported in S1: no connection item crosses a template port')
  if (start !== undefined) {
    if (start.fidelity !== integrator.fidelity) throw new Error(`unsupported: a ${start.fidelity} checkpoint cannot start a ${integrator.fidelity} field`)
    const saved = (start as { properties?: FieldProperties }).properties // a v1 checkpoint has none
    const names = (of?: FieldProperties) => `property table ${of?.tableId} (${of?.tableSha256}, K ${of?.kset})`
    if (names(saved) !== names(properties)) throw new Error(`unsupported: the checkpoint was written under ${names(saved)}, not this field's ${names(properties)}`)
    integrator.restore(start.integrator)
    const plants = Object.keys(start.subsystems).sort().join(', ')
    if (plants !== subnetworks.map(part => part.plantId).sort().join(', ')) throw new Error(`unsupported: the checkpoint holds platforms ${plants || 'none'}, not this field's`)
  }
  let time_s = start?.time_s ?? 0
  // The last completed scan (time and differential state), the instant being evaluated, and the event that stopped the field.
  let completed: { t_s: number; y: Float64Array } = { t_s: time_s, y: new Float64Array(0) }
  let at: { t_s: number; plantId?: string } = { t_s: time_s }
  let stopped: ValidityEvent | undefined
  const handlers = new Set<(event: FieldEvent) => void>()
  const publish = (event: FieldEvent) => { for (const handler of handlers) handler(event) }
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
    evaluate: (t_s, y) => slices(subnetworks, y).forEach((slice, j) => {
      at = { t_s, plantId: subnetworks[j]!.plantId }
      subnetworks[j]!.evaluate(t_s, slice)
    }),
    scan: t_s => {
      for (const part of subnetworks) part.scan(t_s, transition => publish({ kind: 'alarm', plantId: part.plantId, transition }))
      completed = { t_s, y: system.state() }
    },
  }
  const get = (plantId: string) => {
    const found = subnetworks.find(item => item.plantId === plantId)
    if (found === undefined) throw new Error(`no platform ${plantId} in this field`)
    return found
  }
  return {
    subsystems: subnetworks, fidelity: integrator.fidelity, scanPeriod_s: integrator.scanPeriod_s, get, properties,
    time_s: () => time_s,
    advance: to_s => {
      if (stopped !== undefined) throw stopped
      completed = { t_s: time_s, y: system.state() }
      try {
        const report = integrator.advance(system, time_s, to_s)
        time_s = Math.max(time_s, to_s)
        return report
      } catch (error) {
        if (!(error instanceof ValidityEvent)) throw error
        system.setState(completed.y)
        time_s = completed.t_s
        stopped = error
        const { reasonId, message, volumeId } = error
        publish({ kind: 'validity', t_s: at.t_s, reasonId, message, ...(at.plantId === undefined ? {} : { plantId: at.plantId }), ...(volumeId === undefined ? {} : { volumeId }) })
        throw error
      }
    },
    truth: plantId => ({ time_s, ...get(plantId).truth() }),
    checkpoint: () => ({
      kind: 'petroleum.field-checkpoint', version: 2, fidelity: integrator.fidelity, time_s, properties,
      integrator: integrator.checkpoint(),
      subsystems: Object.fromEntries(subnetworks.map(part => [part.plantId, part.checkpoint()])),
    }),
    subscribe: handler => {
      handlers.add(handler)
      return () => { handlers.delete(handler) }
    },
  }
}
