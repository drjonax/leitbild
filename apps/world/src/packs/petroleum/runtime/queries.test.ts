// The platform-state query admits every kernel process kind, the connected field's F2 kinds included (repin-1), and
// refuses one the kernel does not list. The field is a test double holding one platform with no values.
import { describe, expect, test } from 'bun:test'
import type { Field } from '../kernel/network/field.ts'
import type { PlatformProcess } from '../kernel/network/subsystem.ts'
import { platformProcesses } from '../scenario/model.ts'
import { platformState, platformStateCapability } from './queries.ts'

const fieldOf = (process: string) => ({
  truth: () => ({ time_s: 0, pressures_Pa: {}, values: [], loops: [], alarms: [] }),
  get: () => ({ process }),
}) as unknown as Field
const time = { toKernel: () => 0, toRun: () => new Date(0).toISOString() } as never

describe('platform state: process kinds', () => {
  const kinds: PlatformProcess[] = ['s1-train', 'none', 'cg-wells-f2', 'silvia-hub-f2']
  test.each(kinds)('%s is admitted', (process: PlatformProcess) => {
    expect([...platformProcesses]).toContain(process)
    expect((platformStateCapability.output.parse(platformState(fieldOf(process), 'p', time)) as { process: string }).process).toBe(process)
  })
  test('a kind the kernel does not list is refused', () => {
    expect(() => platformStateCapability.output.parse(platformState(fieldOf('f2-anything'), 'p', time))).toThrow()
  })
})
