// RC-01 inside a World Run through the scripted operator client agrees exactly with the headless run (short run).
import { describe, expect, test } from 'bun:test'
import { describeCase } from './case-gate.ts'
import rf1Case from '../kernel/case/rf1-case.json'
import { runRc01InLeitbild, scriptedOperatorClientId } from './run-case-leitbild.ts'

describeCase('run-case-leitbild', () => {
  test('RC-01 read through world.petroleum.stream-flows as the operator equals the headless run', async () => {
    const result = await runRc01InLeitbild(rf1Case, 10)
    expect(result.client).toEqual<object>({ actorId: `actor:human:${scriptedOperatorClientId}`, role: 'operator', clientId: scriptedOperatorClientId })
    expect(String(result.simulationTime)).toBe('2026-12-09T00:00:10.000Z')
    expect(result.differences.keys.map(key => [key.key, key.status])).toEqual([
      ['rc01MassClosureError_fraction', 'measured'],
      ['rc01EnergyClosureError_fraction', 'absent/absent'],
      ['rc01MassRateError_fraction', 'measured'],
      ['rc01PressureError_Pa', 'absent/absent'],
      ['rc01TemperatureError_K', 'absent/absent'],
    ])
    for (const key of result.differences.keys) expect(key).toMatchObject({ agree: true })
    expect(result.differences.diagnosticsAgree).toBe(true)
    expect(result.pass).toBe(true)
  })
})
