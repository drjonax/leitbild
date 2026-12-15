// Boundary test of the RC-47 loop rows and their measured variables: each row binds by its setPointRef (20VA005 at F2,
// 20VA002 as OP01.S.20VA002), keeps its block gains, and the CA law scans 20PIC5001 by hand (direct acting:
// I += Kc Δt/Ti e, u = Kc e + I). Truth is a test double sampled at the scan.
import { describe, expect, test } from 'bun:test'
import { createMeasurement } from '../measurement/measurement.ts'
import { loopRow, rc47LoopTags, scanController, startController, valveDemands } from './controllers.ts'

const loops = rc47LoopTags.map(loopRow)
describe('RC-47 loop rows', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['measured variables', () => loops.map(l => l.variableId), ['pressure.OP01.S.20VA005', 'level.OP01.S.20VA005', 'interfaceLevel.OP01.S.20VA005', 'oilBayLevel.OP01.S.20VA002', 'interfaceLevel.OP01.S.20VA002']],
    ['manipulated valves', () => loops.map(l => l.legs.map(g => g.valveTag).join()), ['OP01.S.20PV5001', 'OP01.S.20LV5001', 'OP01.S.20LV5002', '20LV2001', '20LV2002']],
    ['20PIC5001 gains from op01-loops-hub-inlet', () => [loops[0]!.proportionalGain_si, loops[0]!.integralTime_s, loops[0]!.action], [4.52e-6, 36.7, 'direct']],
    ['20LIC2002 gains from op01-loops-separation', () => [loops[4]!.proportionalGain_si, loops[4]!.integralTime_s], [15.9, 297]],
    ['an unknown loop is refused', () => { try { return loopRow('OP01.S.20XIC9999') } catch (e) { return (e as Error).message } }, 'unsupported: 0 loop rows for OP01.S.20XIC9999'],
  ]
  test.each(cases)('%s', (_, run, expected) => expect(run()).toEqual(expected))
})

test('20PIC5001: sampled at the scan, one CA step by hand, demand to 20PV5001', () => {
  const pic = loops[0]!
  const truth = new Map<string, number>([['pressure.OP01.S.20VA005', 4.43e6]])
  const measurement = createMeasurement([{ tag: pic.controlledVariableTag, variableId: pic.variableId }])
  measurement.sample(0, { read: id => truth.get(id)! })
  const state = startController(pic, 4.43e6, 0.5, measurement.read(pic.controlledVariableTag))
  truth.set('pressure.OP01.S.20VA005', 4.431e6)
  measurement.sample(0.1, { read: id => truth.get(id)! })
  scanController(pic, state, measurement.read(pic.controlledVariableTag), 0.1)
  const integral = 0.5 + 4.52e-6 * 0.1 / 36.7 * 1000
  expect(state.output).toBeCloseTo(4.52e-6 * 1000 + integral, 12)
  expect(valveDemands(pic, state.output)[0]!.demand_fraction).toBeCloseTo(state.output, 12)
})
