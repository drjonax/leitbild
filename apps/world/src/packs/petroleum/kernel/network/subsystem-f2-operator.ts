// The operator's side of an F2 platform (shared by Silvia and Carl-Gustaf): what the operator sends waits in one queue
// and acts at the next scan, as at F1 (never mid-step), after the platform's measurement has sampled and before its
// logic runs; the platform's alarms are scanned after that logic. With nothing sent, a scan here changes nothing the
// process reads.
import type { AlarmList, AlarmReads, SavedAlarms } from '../logic/alarm-list.ts'
import type { AlarmTransition } from '../logic/alarms.ts'
import type { PetroleumRefusalId, WriteResult } from './subsystem.ts'

type Emit = (transition: AlarmTransition) => void
type Queued = { readonly alarmId: string; readonly commandId?: string | undefined }
export interface SavedOperator { readonly queued: ReadonlyArray<Queued>; readonly alarms: SavedAlarms }
export interface OperatorSide {
  readonly acknowledge: (alarmId: string, commandId?: string) => WriteResult
  /** The queue taken at the scan `t_s`. */
  readonly take: (t_s: number, emit: Emit) => void
  /** The alarms at the scan `t_s`, after the platform's logic. */
  readonly scan: (t_s: number, reads: AlarmReads, emit: Emit) => void
  readonly saveState: () => SavedOperator
  readonly loadState: (saved: SavedOperator) => void
}

const refuse = (reasonId: PetroleumRefusalId, message: string): WriteResult => ({ ok: false, reasonId, message })

// spec: model/operating-equations.md#logic-scans-and-the-discrete-control-law
// spec: control/alarm-philosophy.md#alarm-states-acknowledgement-and-presentation
export const createOperatorSide = (alarms: AlarmList): OperatorSide => {
  const queued: Queued[] = []
  return {
    // AS-2; a second acknowledgement before the scan is refused, as at F1.
    acknowledge: (alarmId, commandId) => {
      const no = alarms.refusal(alarmId)
      if (no !== undefined) return refuse(no.reasonId, no.message)
      if (queued.some(item => item.alarmId === alarmId)) return refuse('not-unacknowledged', `${alarmId}: its acknowledgement is already queued`)
      queued.push({ alarmId, commandId })
      return { ok: true }
    },
    take: (t_s, emit) => {
      for (const item of queued.splice(0)) { const done = alarms.acknowledge(item.alarmId, t_s, item.commandId); if (done !== undefined) emit(done) }
    },
    scan: (t_s, reads, emit) => { for (const transition of alarms.scan(t_s, reads, new Map())) emit(transition) },
    saveState: () => ({ queued: [...queued], alarms: alarms.saveState() }),
    loadState: s => { queued.splice(0, queued.length, ...s.queued); alarms.loadState(s.alarms) },
  }
}
