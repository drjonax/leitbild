// The block values the logic of the skeleton reads (IC), gathered once at the platform's field-life point, which
// the caller takes from the port feed (one point source).
import { one } from '../../blocks/reader.ts'
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import type { AlarmRecord } from './alarms.ts'
import type { PressureLoop } from './pressure-holds.ts'

export interface LogicInputs {
  readonly pressureLoops: ReadonlyArray<PressureLoop>
  readonly startSetPoint: (loopTag: string) => number
  readonly alarm: (alarmId: string) => AlarmRecord
  readonly stackValue: (volumeId: string, key: string) => number
}

/** The control-node scan period, the grid of every logic scan (D-08). */
export const controlNodeScanPeriodAtPin = (): number => op01Icss.get('controlNodeScanPeriod_s')

export const logicInputsAt = (fieldLifePoint: string): LogicInputs => {
  const equipment: ReadonlyArray<{ readonly tag: string; readonly fieldLifePoint: string; readonly setPoint_si?: number | undefined }> = op01HotReference.get('equipment')
  const loops: ReadonlyArray<PressureLoop> = op01LoopsSeparation.get('loops')
  const alarms: ReadonlyArray<AlarmRecord> = op01Alarms.get('alarms')
  const stacks: ReadonlyArray<{ readonly volumeId: string }> = op01DesignBasis.get('pressureStacks')
  return {
    pressureLoops: loops,
    startSetPoint: loopTag => {
      const value = one(equipment, item => item.tag === loopTag && item.fieldLifePoint === fieldLifePoint, `hot-reference element ${loopTag} at ${fieldLifePoint}`).setPoint_si
      if (value === undefined) throw new Error(`unsupported: ${loopTag} has no hot-reference set point at ${fieldLifePoint}`)
      return value
    },
    alarm: alarmId => one(alarms, record => record.alarmId === alarmId, `alarm ${alarmId}`),
    stackValue: (volumeId, key) => {
      const stack: Readonly<Record<string, unknown>> = one(stacks, item => item.volumeId === volumeId, `pressure stack ${volumeId}`)
      const value = stack[key]
      if (typeof value !== 'number') throw new Error(`unsupported: op01-design-basis#pressureStacks[volumeId=${volumeId}].${key} is absent or not a number`)
      return value
    },
  }
}
