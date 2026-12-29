// Trial runs of the separation as joined parts, on Silvia alone at one of her own life points (no line, no slug catcher):
// a driver for the platform's scans, a table of events, and the mass balance. Never "passed": a trial.
import { loadPropertyTableS2 } from '../kernel/properties/table-s2/adapter.ts'
import type { AlarmTransition } from '../kernel/logic/alarms.ts'
import { f2AlarmRecords } from '../kernel/logic/alarm-list.ts'
import { healthyArming } from '../kernel/logic/safety-node.ts'
import type { SeparationChoice } from '../kernel/network/silvia/separation.ts'
import type { PhaseValues } from '../kernel/network/silvia/part.ts'
import { createSilviaParts } from '../kernel/network/subsystem-f2-silvia-parts.ts'

/** Silvia alone, armed, at t = 0. `run(to_s)` scans to an instant; `each` sees every scan. */
export const silviaAlone = (fieldLifePoint: string, separation: SeparationChoice = { mpSeparator: 'simple' }, surge?: (t_s: number) => PhaseValues) => {
  const platform = createSilviaParts({ plantId: 'silvia', ports: [], fieldLifePoint, separation, alarms: f2AlarmRecords('silvia', true).filter(record => !/\.20[A-Z]+5\d/.test(record.tag ?? '')) /* not the hub inlet's */, surge }, { table: loadPropertyTableS2() })
  platform.steady.started([], [])
  platform.steady.arm!({ ...healthyArming(), nodes: healthyArming().nodes.filter(id => id.startsWith('OP01.S.')) }, platform.values)
  const alarms: AlarmTransition[] = [], warnings: Array<{ t_s: number; reasonId: string; volumeId?: string | undefined; subject?: string | undefined }> = [], period_s = 0.1 // xbuild:literal the scan period
  let k = 0
  const mass0 = platform.separation.parts.mass_kg()
  return {
    platform, alarms, warnings, time_s: () => k * period_s,
    /** Of the mass that is in the vessels at the start. */
    massError: () => { const parts = platform.separation.parts, held = Object.values(parts.save()).flat().filter(v => /Mass\.(OP01\.S\.)?20VA/.test(v.variableId)).reduce((sum, v) => sum + Number(v.value), 0); return Math.abs(parts.mass_kg() - mass0) / held },
    run: (to_s: number, each?: (t_s: number) => void) => {
      while (k < Math.round(to_s / period_s)) {
        const t_s = ++k * period_s
        platform.scan(t_s, transition => alarms.push(transition))
        for (const w of platform.steady.warnings!()) if (!warnings.some(o => o.reasonId === w.reasonId && o.volumeId === w.volumeId && o.subject === w.subject)) warnings.push({ t_s, reasonId: w.reasonId, volumeId: w.volumeId, subject: w.subject })
        each?.(t_s)
      }
    },
  }
}
