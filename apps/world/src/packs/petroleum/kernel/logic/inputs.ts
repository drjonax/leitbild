// The block values the logic of the skeleton reads (IC), gathered once.
import { one } from '../../blocks/reader.ts'
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01ReferenceConfigurations } from '../../blocks/op01-reference-configurations.ts'
import type { AlarmRecord } from './alarms.ts'
import type { PressureLoop } from './pressure-holds.ts'

export interface LogicInputs {
  readonly controlNodeScanPeriod_s: number
  readonly pressureLoops: ReadonlyArray<PressureLoop>
  readonly startSetPoint: (loopTag: string) => number
  readonly alarm: (alarmId: string) => AlarmRecord
  readonly stackValue: (volumeId: string, key: string) => number
}

export const logicInputsAtPin = (): LogicInputs => {
  const point = op01ReferenceConfigurations.get('s1FieldLifePoint')
  const equipment = op01HotReference.get('equipment') as ReadonlyArray<{ tag: string; fieldLifePoint: string; setPoint_si?: number }>
  return {
    controlNodeScanPeriod_s: op01Icss.get('controlNodeScanPeriod_s'),
    pressureLoops: op01LoopsSeparation.get('loops') as ReadonlyArray<PressureLoop>,
    startSetPoint: loopTag => {
      const value = one(equipment, item => item.tag === loopTag && item.fieldLifePoint === point, `hot-reference element ${loopTag} at ${point}`).setPoint_si
      if (value === undefined) throw new Error(`unsupported: ${loopTag} has no hot-reference set point at ${point}`)
      return value
    },
    alarm: alarmId => one(op01Alarms.get('alarms') as ReadonlyArray<AlarmRecord>, record => record.alarmId === alarmId, `alarm ${alarmId}`),
    stackValue: (volumeId, key) => {
      const stack = one(op01DesignBasis.get('pressureStacks') as ReadonlyArray<Record<string, unknown>>, item => item.volumeId === volumeId, `pressure stack ${volumeId}`)
      const value = stack[key]
      if (typeof value !== 'number') throw new Error(`unsupported: op01-design-basis#pressureStacks[volumeId=${volumeId}].${key} is not a number`)
      return value
    },
  }
}
