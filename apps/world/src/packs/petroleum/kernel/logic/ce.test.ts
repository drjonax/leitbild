// Boundary test of kernel/logic/ce: the rows of each S2 node at the pin, the S2 binding rule (every row bound or
// not evaluated with its reason), the Q-LOGIC warning on the HIPPS row, trip directions, and the compile's refusals.
import { describe, expect, test } from 'bun:test'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { ceRowsOf, compileNode, rowTripped, s2BindingOf, type LogicNodeId, type RowInputs } from './ce.ts'

const nodes: ReadonlyArray<LogicNodeId> = ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1']
const compiled = new Map(nodes.flatMap(id => compileNode(id, ceRowsOf(id), s2BindingOf).rows.map(row => [row.row.causeId, row] as const)))
const stack = (volumeId: string) => (op01DesignBasisS2.get('pressureStacksS2') as ReadonlyArray<Record<string, unknown>>).find(item => item.volumeId === volumeId)!

describe('ceRowsOf', () => {
  test('matrix order: op01-ce, then op01-ce-s2, then op01-ce-cross; process-control rows are on no safety node', () => {
    const silvia = ceRowsOf('OP01.S.NODE.PSD-1').map(row => row.causeId)
    expect(silvia.indexOf('PSD-manual-silvia-cr')).toBeLessThan(silvia.indexOf('20VA005-LALL'))
    expect(silvia).not.toContain('23KA001-surge-detected')
    expect(ceRowsOf('OP01.CG.NODE.PSD-1').map(row => row.causeId).at(-1)).toBe('rf1-multiphase-pipeline-hub-PSD')
  })
})

describe('s2BindingOf over every row of the four nodes', () => {
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string | null]> = [
    ['20VA005-LALL', { kind: 'indication', tag: 'OP01.S.20LT5004', condition: 'LALL', limit_si: op01SHubInlet.get('levelTripLow_m') }, null],
    ['20VA005-interface-LALL', { kind: 'indication', tag: 'OP01.S.20LT5005', limit_si: op01SHubInlet.get('interfaceLevelTripLow_m') }, null],
    ['20VA005-HIPPS', { kind: 'indication', tag: 'OP01.S.20PT5004', label: 'MooN on one indication (no channel faults)' }, 'Q-LOGIC (D2-06)'],
    ['cg-line-PAHH', { kind: 'indication', tag: 'OP01.CG.13PT0011', limit_si: stack('OP01.C.rf1-multiphase-pipeline').tripHighPressure_Pa }, null],
    ['cg-manifold-PAHH', { kind: 'indication', tag: 'OP01.CG.13PT0009', limit_si: stack('OP01.CG.production-manifold').tripHighPressure_Pa }, null],
    ['20VA001-PAHH', { kind: 'not-evaluated', label: 'F0 initiator not evaluated (Q2)' }, null],
    ['27VG001-PAHH', { kind: 'not-evaluated', label: 'F0 initiator not evaluated (Q2)' }, null],
    ['23KA001-overspeed', { kind: 'not-evaluated', label: 'equipment-fault initiator not modelled (Q2)' }, null],
    ['20HA5001-element-TSHH', { kind: 'not-evaluated', label: 'heater element TSHH not evaluated (REL plan-rc53)' }, null],
    ['20HA5001-inlet-valve-closed', { kind: 'status', terminal: 'OP01.S.20XV5001.BCL' }, null],
    ['lb-PSD-hub-inlet', { kind: 'level', lbTag: 'OP01.S.LB.PSD' }, null],
    ['rf1-multiphase-pipeline-hub-PSD', { kind: 'received', lbTag: 'OP01.S.LB.PSD', failureId: 'hub-to-cg-shutdown-signal-failed' }, null],
    ['PSD-manual-silvia-cr', { kind: 'pushbutton', tag: 'OP01.S.HS.PSD-manual-silvia-cr' }, null],
  ]
  test.each(cases)('%s', (causeId, binding, warning) => {
    const row = compiled.get(causeId)!
    expect(row.binding).toMatchObject(binding)
    expect<string | null>(row.warning ?? null).toBe(warning)
  })
  test('no row is dropped: every row of each node compiles', () => {
    for (const id of nodes) expect(compileNode(id, ceRowsOf(id), s2BindingOf).rows.length).toBe(ceRowsOf(id).length)
  })
})

describe('rowTripped', () => {
  const inputs = (value: number): RowInputs => ({ indication: () => value, pushbutton: () => true, previousStatus: () => true, levelLatched: () => true })
  const low = op01SHubInlet.get('levelTripLow_m')
  const high = stack('OP01.C.rf1-multiphase-pipeline').tripHighPressure_Pa as number
  const cases: ReadonlyArray<readonly [string, number, boolean]> = [
    ['20VA005-LALL', low, true], ['20VA005-LALL', low + 1e-6, false],
    ['cg-line-PAHH', high, true], ['cg-line-PAHH', high - 1, false],
    ['20VA001-PAHH', Number.POSITIVE_INFINITY, false], ['rf1-multiphase-pipeline-hub-PSD', 0, false],
    ['PSD-manual-silvia-cr', 0, true], ['20HA5001-inlet-valve-closed', 0, true], ['lb-PSD-hub-inlet', 0, true],
  ]
  test.each(cases)('%s at %p → %p', (causeId, value, tripped) => expect(rowTripped(compiled.get(causeId)!, inputs(value))).toBe(tripped))
})

describe('compileNode refusals', () => {
  const row = ceRowsOf('OP01.S.NODE.PSD-1').find(item => item.causeId === '20VA005-LALL')!
  test('a row on another node', () => expect(() => compileNode('OP01.CG.NODE.PSD-1', [row], s2BindingOf)).toThrow('unsupported'))
  test('an effect template the S2 levels do not use', () => {
    expect(() => compileNode('OP01.S.NODE.PSD-1', [{ ...row, effects: [{ ...row.effects[0]!, scdTemplate: 'XB' }] }], s2BindingOf)).toThrow('unsupported')
  })
  test('a transmitter row without a trip condition', () => expect(() => s2BindingOf({ ...row, condition: undefined })).toThrow('unsupported'))
})
