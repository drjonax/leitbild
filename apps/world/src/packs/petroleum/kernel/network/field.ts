// The field: one subsystem per platform instance, coupled only through template ports (NUM, owner decision 1).
// In S1 no port is crossed (every port usedInS1: false; Silvia's own-entry port is fed by the boundary stream),
// so the coupling step has no connection to exchange; S2 adds the interfield line here.
import type { AdvanceReport } from './integrator.ts'
import type { PlatformSubsystem } from './subsystem.ts'

export interface PortConnection {
  readonly from: { readonly plantId: string; readonly portId: string }
  readonly to: { readonly plantId: string; readonly portId: string }
}

export interface Field {
  readonly subsystems: ReadonlyArray<PlatformSubsystem>
  readonly advance: (to_s: number) => AdvanceReport
  readonly get: (plantId: string) => PlatformSubsystem
}

// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const createField = (subsystems: ReadonlyArray<PlatformSubsystem>, connections: ReadonlyArray<PortConnection>): Field => {
  if (connections.length > 0) throw new Error('unsupported in S1: no connection item crosses a template port')
  return {
    subsystems,
    get: plantId => {
      const found = subsystems.find(item => item.plantId === plantId)
      if (found === undefined) throw new Error(`no platform ${plantId} in this field`)
      return found
    },
    advance: to_s => subsystems.map(item => item.advance(to_s)).reduce((sum, report) => ({
      steps: sum.steps + report.steps, restarts: sum.restarts + report.restarts, scans: sum.scans + report.scans,
    }), { steps: 0, restarts: 0, scans: 0 }),
  }
}
