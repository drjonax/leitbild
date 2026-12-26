// Boundary test of kernel/logic/ce: the rows of each S2 node at the pin, the S2 binding rule over a part's fidelity
// (every row bound or not evaluated with its reason; F0 only when the part's truth lacks the variable; the 20VA002 PAHH
// under held MP p labelled `MP p held (W2-23)`, D2-63), the Q-LOGIC warning on the HIPPS row, the effects the armed
// rows carry (KB, LSH), trip directions, and the compile's refusals.
import { describe, expect, test } from 'bun:test'
import { op01DesignBasisS2 } from '../../blocks/op01-design-basis-s2.ts'
import { op01SHubInlet } from '../../blocks/op01-s-hub-inlet.ts'
import { op01SMpSeparator } from '../../blocks/op01-s-mp-separator.ts'
import type { VariableId } from '../measurement/measurement.ts'
import { ceRowsOf, compileNode, conditionMet, rowTripped, s2BindingOf, type LogicNodeId, type PartFidelity, type RowInputs } from './ce.ts'

const nodes: ReadonlyArray<LogicNodeId> = ['OP01.S.NODE.PSD-1', 'OP01.S.NODE.HIPPS-1', 'OP01.S.NODE.ESD-1', 'OP01.CG.NODE.PSD-1', 'OP01.CG.NODE.ESD-1']
/** RC-53/RC-14 parts: Silvia F2 with 20VA005 and 20VA002 (MP p held, D2-40), the line and the CG manifold. */
const truth = ['pressure.OP01.S.20VA005', 'level.OP01.S.20VA005', 'interfaceLevel.OP01.S.20VA005', 'level.OP01.S.20VA002', 'interfaceLevel.OP01.S.20VA002', 'oilBayLevel.OP01.S.20VA002', 'pressure.OP01.C.rf1-multiphase-pipeline', 'pressure.OP01.CG.production-manifold']
const fidelity = (variables: ReadonlyArray<string>, mpPressureHeld = true): PartFidelity => ({ computes: (id: VariableId) => variables.includes(id), mpPressureHeld })
const compileAll = (f: PartFidelity) => new Map(nodes.flatMap(id => compileNode(id, ceRowsOf(id), s2BindingOf(f)).rows.map(row => [row.row.causeId, row] as const)))
const compiled = compileAll(fidelity(truth))
const stack = (volumeId: string) => (op01DesignBasisS2.get('pressureStacksS2') as ReadonlyArray<Record<string, unknown>>).find(item => item.volumeId === volumeId)!

describe('ceRowsOf', () => {
  test('matrix order: op01-ce, then op01-ce-s2, then op01-ce-cross; process-control rows are on no safety node', () => {
    const silvia = ceRowsOf('OP01.S.NODE.PSD-1').map(row => row.causeId)
    expect(silvia.indexOf('PSD-manual-silvia-cr')).toBeLessThan(silvia.indexOf('20VA005-LALL'))
    expect(silvia).not.toContain('23KA001-surge-detected')
    expect(ceRowsOf('OP01.CG.NODE.PSD-1').map(row => row.causeId).at(-1)).toBe('rf1-multiphase-pipeline-hub-PSD')
  })
})

describe('s2BindingOf over every row of the nodes (RC-53/RC-14 fidelity)', () => {
  const f0 = { kind: 'not-evaluated', label: 'F0 initiator not evaluated (Q2)' }
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string | null]> = [
    ['20VA005-LALL', { kind: 'indication', tag: 'OP01.S.20LT5004', variableId: 'level.OP01.S.20VA005', condition: 'LALL', limit_si: op01SHubInlet.get('levelTripLow_m') }, null],
    ['20VA005-interface-LALL', { kind: 'indication', tag: 'OP01.S.20LT5005', limit_si: op01SHubInlet.get('interfaceLevelTripLow_m') }, null],
    ['20VA005-HIPPS', { kind: 'indication', tag: 'OP01.S.20PT5004', label: 'MooN on one indication (no channel faults)' }, null],
    ['cg-line-PAHH', { kind: 'indication', tag: 'OP01.CG.13PT0011', limit_si: stack('OP01.C.rf1-multiphase-pipeline').tripHighPressure_Pa }, null],
    ['cg-manifold-PAHH', { kind: 'indication', tag: 'OP01.CG.13PT0009', limit_si: stack('OP01.CG.production-manifold').tripHighPressure_Pa }, null],
    ['20VA002-LAHH', { kind: 'indication', tag: '20LT2004', variableId: 'level.OP01.S.20VA002', condition: 'LAHH', limit_si: op01SMpSeparator.get('levelTripHigh_m') }, null],
    ['20VA002-LALL', { kind: 'indication', variableId: 'level.OP01.S.20VA002', limit_si: op01SMpSeparator.get('levelTripLow_m') }, null],
    ['20VA002-oil-bay-LALL', { kind: 'indication', variableId: 'oilBayLevel.OP01.S.20VA002' }, null],
    ['20VA002-interface-LALL', { kind: 'indication', variableId: 'interfaceLevel.OP01.S.20VA002' }, null],
    ['20VA002-PAHH', { kind: 'not-evaluated', label: 'MP p held (W2-23)', boundaryLimited: true }, null],
    ['20VA001-PAHH', f0, null], ['20VA001-LAHH', f0, null], ['27VG001-PAHH', f0, null], ['23KA001-discharge-TAHH', f0, null],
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
    for (const id of nodes) expect(compileNode(id, ceRowsOf(id), s2BindingOf(fidelity(truth))).rows.length).toBe(ceRowsOf(id).length)
  })
  test('F0 only when the truth lacks the variable: 20VA002 levels F0 on a part without them', () => {
    const without = compileAll(fidelity(truth.filter(id => !id.endsWith('OP01.S.20VA002'))))
    expect(without.get('20VA002-LAHH')!.binding).toMatchObject(f0)
    expect(without.get('20VA005-LALL')!.binding.kind).toBe('indication')
  })
  test('the 20VA002 PAHH with MP p live refuses (its binding waits on CR-43)', () => {
    expect(() => compileAll(fidelity(truth, false))).toThrow('CR-43')
  })
  test('the armed rows carry KB (lb-USD-23KA001, PSD-1) and LSH (lb-BD-fa-separation, ESD-1 as data)', () => {
    expect(compiled.get('lb-USD-23KA001')!.row.effects.map(e => e.scdTemplate)).toContain('KB')
    expect(compiled.get('lb-BD-fa-separation')!.row.effects.map(e => e.terminal)).toContain('LSH')
  })
})

describe('rowTripped and conditionMet', () => {
  const inputs = (value: number): RowInputs => ({ indication: () => value, pushbutton: () => true, previousStatus: () => true, levelLatched: () => true })
  const low = op01SHubInlet.get('levelTripLow_m')
  const high = stack('OP01.C.rf1-multiphase-pipeline').tripHighPressure_Pa as number
  const cases: ReadonlyArray<readonly [string, number, boolean]> = [
    ['20VA005-LALL', low, true], ['20VA005-LALL', low + 1e-6, false],
    ['cg-line-PAHH', high, true], ['cg-line-PAHH', high - 1, false],
    ['20VA001-PAHH', Number.POSITIVE_INFINITY, false], ['20VA002-PAHH', Number.POSITIVE_INFINITY, false], ['rf1-multiphase-pipeline-hub-PSD', 0, false],
    ['PSD-manual-silvia-cr', 0, true], ['20HA5001-inlet-valve-closed', 0, true], ['lb-PSD-hub-inlet', 0, true],
  ]
  test.each(cases)('%s at %p → %p', (causeId, value, tripped) => expect(rowTripped(compiled.get(causeId)!, inputs(value))).toBe(tripped))
  test('conditionMet: high at ≥, low at ≤', () => {
    expect([conditionMet('PAHH', 2, 2), conditionMet('PAHH', 1, 2), conditionMet('LALL', 2, 2), conditionMet('LALL', 3, 2)]).toEqual([true, false, true, false])
  })
})

describe('compileNode refusals', () => {
  const row = ceRowsOf('OP01.S.NODE.PSD-1').find(item => item.causeId === '20VA005-LALL')!
  const resolve = s2BindingOf(fidelity(truth))
  test('a row on another node', () => expect(() => compileNode('OP01.CG.NODE.PSD-1', [row], resolve)).toThrow('unsupported'))
  test('an effect template the armed rows do not use', () => {
    expect(() => compileNode('OP01.S.NODE.PSD-1', [{ ...row, effects: [{ ...row.effects[0]!, scdTemplate: 'XB' }] }], resolve)).toThrow('unsupported')
  })
  test('a transmitter row without a trip condition', () => expect(() => resolve({ ...row, condition: undefined })).toThrow('unsupported'))
})
