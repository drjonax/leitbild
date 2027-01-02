// The scripted client of a case: it does what the operator, the instructor or the case does, at a time or a fixed delay
// after something is seen (an alarm, a latched shutdown, a valve at its end). It writes through the same port as every
// other client, so a refused command is refused here too, and is kept in the log with its reason.
import type { ConnectedField, Field } from '../network/field.ts'
import type { FaultCommand, PlatformSubsystem, SubsystemTruth, WriteCommand, WriteResult } from '../network/subsystem.ts'

/** What a step can wait for on its platform. */
export type ScriptEvent =
  | { readonly alarmId: string }
  | { readonly shutdownTag: string }
  | { readonly valveTag: string; readonly at: 'open' | 'closed' }
export type ScriptAction =
  | { readonly write: string; readonly command: WriteCommand }
  | { readonly fault: FaultCommand }
  | { readonly acknowledge: string }
export interface ScriptStep {
  readonly plantId: string
  /** The time, or the first time the event is seen plus a delay of at least one scan. */
  readonly when: { readonly at_s: number } | { readonly after: ScriptEvent; readonly delay_s: number }
  readonly act: ScriptAction
}
/** `result`: the platform's answer; `eventAt_s`: when the step's event was seen. A step not taken has neither. */
export interface ScriptRecord { readonly step: ScriptStep; readonly taken_s?: number; readonly eventAt_s?: number; readonly result?: WriteResult }

const seen = (event: ScriptEvent, truth: SubsystemTruth): boolean => {
  if ('alarmId' in event) return truth.alarms.some(a => a.alarmId === event.alarmId && a.active)
  if ('shutdownTag' in event) return (truth.shutdowns ?? []).some(s => s.tag === event.shutdownTag)
  const valve = (truth.valves ?? []).find(v => v.tag === event.valveTag)
  if (valve === undefined) throw new Error(`unsupported: the script waits for ${event.valveTag}, which the platform doesn't have`)
  return event.at === 'open' ? valve.travel_fraction >= 1 : valve.travel_fraction <= 0
}
const act = (plant: PlatformSubsystem, action: ScriptAction): WriteResult => {
  if ('write' in action) return plant.write(action.write, action.command)
  if ('fault' in action) return plant.fault === undefined ? { ok: false, reasonId: 'not-built', message: `${plant.plantId} takes no faults` } : plant.fault(action.fault)
  return plant.acknowledge === undefined ? { ok: false, reasonId: 'not-built', message: `${plant.plantId} takes no acknowledgements` } : plant.acknowledge(action.acknowledge)
}

/** Runs the field to `until_s` with the script. A command is written at the scan it is due and works from the next one,
 * as every write does. Between due times the field takes the steps it would take without a script. */
// spec: model/reference-cases.md#how-every-case-runs
export const runScript = (field: Field | ConnectedField, steps: ReadonlyArray<ScriptStep>, until_s: number, observe?: (t_s: number) => void): ReadonlyArray<ScriptRecord> => {
  const scan_s = field.scanPeriod_s
  const onGrid = (t_s: number) => Math.round(t_s / scan_s) * scan_s
  const states = steps.map(step => {
    const { when } = step
    if ('at_s' in when ? !(when.at_s >= field.time_s()) : !(when.delay_s >= scan_s)) throw new Error(`unsupported: a script step ${'at_s' in when ? `at ${when.at_s} s, before the field's time` : `${when.delay_s} s after its event, less than a scan`}`)
    return { step, due_s: 'at_s' in when ? onGrid(when.at_s) : undefined as number | undefined, eventAt_s: undefined as number | undefined, taken_s: undefined as number | undefined, result: undefined as WriteResult | undefined }
  })
  const look = (t_s: number) => {
    observe?.(t_s)
    for (const s of states) if ('after' in s.step.when && s.eventAt_s === undefined && seen(s.step.when.after, field.get(s.step.plantId).truth())) { s.eventAt_s = t_s; s.due_s = onGrid(t_s + s.step.when.delay_s) }
  }
  const unwatch = 'watch' in field ? field.watch({ scan: look }) : undefined
  // With no observer of its scans the field is looked at after every one of them.
  const reach = () => (unwatch === undefined ? scan_s : Math.min(Infinity, ...states.flatMap(s => ('after' in s.step.when && s.eventAt_s === undefined ? [s.step.when.delay_s] : []))))
  try {
    look(field.time_s())
    for (;;) {
      const now = field.time_s()
      for (const s of states) if (s.taken_s === undefined && s.due_s !== undefined && s.due_s <= now + scan_s / 2) { s.taken_s = now; s.result = act(field.get(s.step.plantId), s.step.act) }
      if (now >= until_s - scan_s / 2) break
      field.advance(onGrid(Math.min(until_s, now + reach(), ...states.flatMap(s => (s.taken_s === undefined && s.due_s !== undefined ? [s.due_s] : [])))))
      if (unwatch === undefined) look(field.time_s())
    }
  } finally { unwatch?.() }
  return states.map(s => ({ step: s.step, ...(s.taken_s === undefined ? {} : { taken_s: s.taken_s }), ...(s.eventAt_s === undefined ? {} : { eventAt_s: s.eventAt_s }), ...(s.result === undefined ? {} : { result: s.result }) }))
}

/** A final element that didn't end as the reference says. */
export interface EndStateError { readonly tag: string; readonly expected: string; readonly found: string }
/** The end states of a platform's valves and drives against the reference's words (`close`, `open`, `stop`, `trip`,
 * `unchanged`); an element the platform doesn't have counts as an error. */
// spec: model/reference-cases.md#how-every-case-runs
export const endStateErrors = (expected: ReadonlyArray<{ readonly tag: string; readonly endAction: string }>, start: SubsystemTruth, end: SubsystemTruth): ReadonlyArray<EndStateError> => {
  const stateOf = (truth: SubsystemTruth, tag: string): string | undefined => {
    const valve = truth.valves?.find(v => v.tag === tag), drive = truth.drives?.find(d => d.tag === tag)
    if (valve !== undefined) return valve.travel_fraction <= 0 ? 'closed' : valve.travel_fraction >= 1 ? 'open' : 'between'
    return drive === undefined ? undefined : drive.running ? 'running' : 'stopped'
  }
  const words: Readonly<Record<string, string>> = { close: 'closed', open: 'open', stop: 'stopped', trip: 'stopped' }
  return expected.flatMap(({ tag, endAction }) => {
    const wanted = endAction === 'unchanged' ? stateOf(start, tag) : words[endAction]
    if (endAction !== 'unchanged' && wanted === undefined) throw new Error(`unsupported: end action ${endAction} of ${tag}`)
    const found = stateOf(end, tag)
    return wanted !== undefined && found === wanted ? [] : [{ tag, expected: wanted ?? endAction, found: found ?? 'not in this model' }]
  })
}
