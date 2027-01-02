// The scripted client on a made-up tank: a set level rises, an alarm comes, the script answers after its delay.
import { describe, expect, test } from 'bun:test'
import { createField, type FieldProperties } from '../network/field.ts'
import { createScanRk4Integrator } from '../network/integrator-f1.ts'
import { createIdleSubsystem, type PlatformSubsystem, type WriteCommand } from '../network/subsystem.ts'
import { endStateErrors, runScript, type ScriptStep } from './script.ts'

const properties = { tableId: 'none', tableSha256: 'none', kset: 'table-per-state' } as FieldProperties
/** A level rising 1 per second until its valve is told to close; alarm at 5, the valve travels in 2 s. */
const plant = (): PlatformSubsystem => {
  let level = 0, travel = 1, order: 'open' | 'closed' = 'open'
  const queued: WriteCommand[] = []
  return {
    ...createIdleSubsystem('T', []), size: 1, state: () => Float64Array.of(level), setState: y => { level = y[0]! }, derivative: (_t, _y, dy) => { dy[0] = 1 },
    scan: () => {
      for (const c of queued.splice(0)) if (c.kind === 'valve') order = c.position
      travel = Math.min(1, Math.max(0, travel + (order === 'open' ? 0.05 : -0.05)))
      if (travel < 1e-9) travel = 0
    },
    write: (target, command) => { if (target !== 'V1') return { ok: false, reasonId: 'unknown-target', message: target }; queued.push(command); return { ok: true } },
    truth: () => ({ pressures_Pa: {}, values: [], loops: [], valves: [{ tag: 'V1', travel_fraction: travel }], alarms: level >= 5 - 1e-9 ? [{ alarmId: 'high', tag: 'L1', variableId: 'level.T', volumeId: 'T', unit: 'm', direction: 'high', active: true, limit: 5, priority: 'high' }] : [] }),
  }
}
const field = () => createField([plant()], [], { integrator: createScanRk4Integrator({ scanPeriod_s: 0.1, substeps: 1, boundarySteps: [] }), properties })
const close = { write: 'V1', command: { kind: 'valve', position: 'closed' } } as const
const afterAlarm: ScriptStep = { plantId: 'T', when: { after: { alarmId: 'high' }, delay_s: 3 }, act: close }

describe('the scripted client', () => {
  test('acts a fixed delay after the alarm, and the plant answers from the next scan', () => {
    const f = field(), start = f.get('T').truth()
    const [record, reopened] = runScript(f, [afterAlarm, { plantId: 'T', when: { after: { valveTag: 'V1', at: 'closed' }, delay_s: 1 }, act: { ...close, command: { kind: 'valve', position: 'open' } } }], 10.5)
    expect(record!.eventAt_s).toBeCloseTo(5, 6)
    expect(record!.taken_s).toBeCloseTo(8, 6)
    expect(record!.result).toEqual({ ok: true })
    expect(reopened!.eventAt_s).toBeCloseTo(10, 6)
    expect(reopened!.taken_s).toBeUndefined()
    expect(endStateErrors([{ tag: 'V1', endAction: 'close' }], start, f.get('T').truth())).toEqual([])
    expect(endStateErrors([{ tag: 'V1', endAction: 'unchanged' }, { tag: 'V2', endAction: 'open' }], start, f.get('T').truth())).toEqual([{ tag: 'V1', expected: 'open', found: 'closed' }, { tag: 'V2', expected: 'open', found: 'not in this model' }])
  })
  test('a command at a time, and a refused one kept with its reason', () => {
    const [a, b] = runScript(field(), [{ plantId: 'T', when: { at_s: 2 }, act: close }, { plantId: 'T', when: { at_s: 1 }, act: { ...close, write: 'V9' } }], 4)
    expect(a!.taken_s).toBeCloseTo(2, 6)
    expect(b!.result).toMatchObject({ ok: false, reasonId: 'unknown-target' })
  })
  test('refuses a time that is past, and a delay shorter than a scan', () => {
    const f = field()
    f.advance(3)
    expect(() => runScript(f, [{ plantId: 'T', when: { at_s: 2 }, act: close }], 4)).toThrow('before')
    expect(() => runScript(f, [{ ...afterAlarm, when: { after: { alarmId: 'high' }, delay_s: 0 } }], 4)).toThrow('less than a scan')
  })
})
