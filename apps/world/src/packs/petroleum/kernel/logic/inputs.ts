// The block values the logic of the skeleton reads (IC), gathered once at the platform's field-life point, which
// the caller takes from the port feed (one point source).
import { one } from '../../blocks/reader.ts'
import { op01Alarms } from '../../blocks/op01-alarms.ts'
import { op01DesignBasis } from '../../blocks/op01-design-basis.ts'
import { op01HotReference } from '../../blocks/op01-hot-reference.ts'
import { op01Icss } from '../../blocks/op01-icss.ts'
import { op01LoopsSeparation } from '../../blocks/op01-loops-separation.ts'
import { op01SHpSeparator } from '../../blocks/op01-s-hp-separator.ts'
import type { AlarmRecord } from './alarms.ts'
import type { PressureLoop } from './pressure-holds.ts'

export interface LogicInputs {
  readonly pressureLoops: ReadonlyArray<PressureLoop>
  readonly startSetPoint: (loopTag: string) => number
  readonly alarm: (alarmId: string) => AlarmRecord
  readonly stackValue: (volumeId: string, key: string) => number
  /** F1: the MA level alarms (LAH, LAL) whose limit is a key of the vessel block `fence`, in op01-alarms order. */
  readonly levelAlarms: (fence: string) => ReadonlyArray<AlarmRecord>
  /** F1: the CA loop elements whose set point is a key of the vessel block `fence`, in op01-loops-separation order. */
  readonly levelLoops: (fence: string) => ReadonlyArray<Readonly<Record<string, unknown>>>
  /** F1: the hot reference's `controllerOutput_fraction` of a loop at the point (bumpless start). */
  readonly controllerOutput: (loopTag: string) => number
  /** F1: the value a limit key names: `<vessel fence>#<key>` or `op01-design-basis#pressureStacks[volumeId=<id>].<key>`. */
  readonly limitValue: (reference: string) => number
}

/** The vessel blocks whose keys F1-RC03 resolves (op01-s-hp-separator only; other vessels in unit 5). */
const vesselBlocks: Readonly<Record<string, { readonly has: (key: never) => boolean; readonly get: (key: never) => unknown }>> = { 'op01-s-hp-separator': op01SHpSeparator }
const stackKey = /^op01-design-basis#pressureStacks\[volumeId=([^\]]+)\]\.([A-Za-z]+_Pa)$/
const vesselKey = /^([\w-]+)#([A-Za-z]+_m)$/

/** The control-node scan period, the grid of every logic scan (D-08). */
export const controlNodeScanPeriodAtPin = (): number => op01Icss.get('controlNodeScanPeriod_s')

/** The process-control node's scan order (op01-icss#logicNodes, kind process-control): the F1 subsystem's scan. */
export const processControlScanOrderAtPin = (): ReadonlyArray<string> => one(op01Icss.get('logicNodes') as ReadonlyArray<{ readonly kind: string; readonly scanOrder?: ReadonlyArray<string> }>, node => node.kind === 'process-control', 'op01-icss process-control node').scanOrder ?? []

export const logicInputsAt = (fieldLifePoint: string): LogicInputs => {
  const equipment: ReadonlyArray<{ readonly tag: string; readonly fieldLifePoint: string; readonly setPoint_si?: number | undefined }> = op01HotReference.get('equipment')
  const loops: ReadonlyArray<PressureLoop> = op01LoopsSeparation.get('loops')
  const alarms: ReadonlyArray<AlarmRecord> = op01Alarms.get('alarms')
  const stacks: ReadonlyArray<{ readonly volumeId: string }> = op01DesignBasis.get('pressureStacks')
  const element = (tag: string) => one(equipment, item => item.tag === tag && item.fieldLifePoint === fieldLifePoint, `hot-reference element ${tag} at ${fieldLifePoint}`) as Readonly<Record<string, unknown>>
  const stackValue = (volumeId: string, key: string): number => {
    const stack: Readonly<Record<string, unknown>> = one(stacks, item => item.volumeId === volumeId, `pressure stack ${volumeId}`)
    const value = stack[key]
    if (typeof value !== 'number') throw new Error(`unsupported: op01-design-basis#pressureStacks[volumeId=${volumeId}].${key} is absent or not a number`)
    return value
  }
  const onVessel = (fence: string, reference: string | undefined) => reference !== undefined && reference.startsWith(`${fence}#`)
  return {
    pressureLoops: loops,
    startSetPoint: loopTag => {
      const value = one(equipment, item => item.tag === loopTag && item.fieldLifePoint === fieldLifePoint, `hot-reference element ${loopTag} at ${fieldLifePoint}`).setPoint_si
      if (value === undefined) throw new Error(`unsupported: ${loopTag} has no hot-reference set point at ${fieldLifePoint}`)
      return value
    },
    alarm: alarmId => one(alarms, record => record.alarmId === alarmId, `alarm ${alarmId}`),
    stackValue,
    levelAlarms: fence => alarms.filter(record => (record.condition === 'LAH' || record.condition === 'LAL') && onVessel(fence, record.limit)),
    levelLoops: fence => (loops as unknown as ReadonlyArray<Readonly<Record<string, unknown>>>).filter(loop => loop.template === 'CA' && onVessel(fence, loop.setPointRef as string | undefined)),
    controllerOutput: loopTag => {
      const value = element(loopTag).controllerOutput_fraction
      if (typeof value !== 'number') throw new Error(`unsupported: ${loopTag} has no hot-reference controllerOutput_fraction at ${fieldLifePoint}`)
      return value
    },
    limitValue: reference => {
      const stack = stackKey.exec(reference)
      if (stack !== null) return stackValue(stack[1]!, stack[2]!)
      const [, fence = '', key = ''] = vesselKey.exec(reference) ?? []
      const block = vesselBlocks[fence]
      if (block === undefined) throw new Error(`unsupported: limit ${reference} is not a pressure stack or a vessel block built at F1-RC03`)
      const value = block.get(key as never)
      if (typeof value !== 'number') throw new Error(`unsupported: ${reference} is not a number`)
      return value
    },
  }
}
