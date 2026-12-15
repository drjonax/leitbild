// Boundary test of kernel/logic/levels: the Silvia and Carl-Gustaf hierarchies at the pin (PSD activates every unit's
// USD on Silvia; Carl-Gustaf has no USD; never upwards), the expected end states read from the reference blocks (the
// heater, listed once per C&E effect, counted once) and the shared end-state comparison against RC-53's items.
import { describe, expect, test } from 'bun:test'
import { op01ShutdownLevels } from '../../blocks/op01-shutdown-levels.ts'
import { op01ShutdownLevelsCg } from '../../blocks/op01-shutdown-levels-cg.ts'
import { endStateErrors, expectedEndState, levelHierarchy, type ExpectedEndState, type FinalElementRecord, type LatchRecord, type LevelRow } from './levels.ts'

const silvia = levelHierarchy('silvia', op01ShutdownLevels.get('levels') as unknown as ReadonlyArray<LevelRow>)
const cg = levelHierarchy('carl-gustaf', op01ShutdownLevelsCg.get('levels') as unknown as ReadonlyArray<LevelRow>)
const usd = ['23KA001', '23KA002', '23KA003', '27KA001', '20VA002', '20VA003', '20PA001'].map(unit => `OP01.S.LB.USD-${unit}`)

describe('levelHierarchy', () => {
  const cases: ReadonlyArray<readonly [string, typeof silvia, string, ReadonlyArray<string>]> = [
    ['Silvia PSD activates every USD', silvia, 'OP01.S.LB.PSD', usd],
    ['Silvia USD activates nothing', silvia, 'OP01.S.LB.USD-20VA002', []],
    ['Silvia ESD activates PSD and every USD', silvia, 'OP01.S.LB.ESD', ['OP01.S.LB.PSD', ...usd]],
    ['Carl-Gustaf PSD activates nothing (no USD)', cg, 'OP01.CG.LB.PSD', []],
    ['Carl-Gustaf ESD activates PSD', cg, 'OP01.CG.LB.ESD', ['OP01.CG.LB.PSD']],
  ]
  test.each(cases)('%s', (_, hierarchy, lbTag, activated) => expect([...hierarchy.activates(lbTag)].sort()).toEqual([...activated].sort()))
  test('levelOf, and an LB of another template refused', () => {
    expect(silvia.levelOf('OP01.S.LB.USD-23KA001')).toBe('USD')
    expect(cg.levelOf('OP01.CG.LB.APS')).toBe('APS')
    expect(() => cg.levelOf('OP01.S.LB.PSD')).toThrow('unsupported')
  })
  test('an include the template lacks is refused', () => {
    expect(() => levelHierarchy('carl-gustaf', [{ levelId: 'PSD', includes: ['USD'], lbTags: [] }])).toThrow('unsupported')
  })
})

describe('expectedEndState', () => {
  test('RC-53 from #rc53 blowbyChecks (the heater listed twice, once per C&E effect)', () => {
    const rc53 = expectedEndState('RC-53')
    expect(rc53).toMatchObject({ sbMustLatch: ['OP01.S.SB.20VA005-LALL', 'OP01.S.SB.DT-20HA5001'], lbMustLatch: [], lbMustNotLatch: ['OP01.S.LB.PSD', 'OP01.S.LB.USD-20VA002'], mustNotAct: ['OP01.S.20XV5002', 'OP01.S.20XV5003'], firstOutCauseIds: { 'OP01.S.SB.20VA005-LALL': { causeId: '20VA005-LALL' } } })
    expect(rc53.finalElements.filter(item => item.tag === 'OP01.S.20HA5001').length).toBe(2)
  })
  test('RC-14 from #rc14 with #rc05: S2 and S1 elements, CG either/or, USDs activated by PSD, ES SBs must not latch', () => {
    const rc14 = expectedEndState('RC-14')
    for (const tag of ['OP01.CG.13XV0002-P04', '20XV1003', '20PA001A']) expect(rc14.finalElements.map(item => item.tag)).toContain(tag)
    expect(rc14.mustNotAct).toContain('OP01.S.20XV5004')
    expect(rc14.mustNotAct).toContain('20XV2004')
    expect(rc14.lbMustNotLatch).toContain('OP01.S.SB.ES-20XV5003')
    expect(rc14.firstOutCauseIds['OP01.S.LB.USD-20VA002']).toMatchObject({ causeId: 'PSD-manual-silvia-cr', activatedByLbTag: 'OP01.S.LB.PSD' })
  })
})

describe('endStateErrors (RC-53 items, op01-rc-reference-outputs-s2#rc53 blowbyChecks)', () => {
  const expected: ExpectedEndState = expectedEndState('RC-53')
  const sb = (tag: string, firstOut: string[]): LatchRecord => ({ tag, kind: 'SB', latched: true, at_s: 1, firstOut })
  const met = {
    latches: [sb('OP01.S.SB.20VA005-LALL', ['20VA005-LALL']), sb('OP01.S.SB.DT-20HA5001', ['20HA5001-inlet-valve-closed'])],
    elements: [
      { tag: 'OP01.S.20XV5001', action: 'close', commanded_s: 1.1, element: 'on-off', closed_s: 4.1 },
      { tag: 'OP01.S.20HA5001', action: 'trip', commanded_s: 4.3, element: 'heater' },
    ] as FinalElementRecord[],
  }
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<LatchRecord>, ReadonlyArray<FinalElementRecord>, ReadonlyArray<string>]> = [
    ['all met', met.latches, met.elements, []],
    ['valve commanded, not closed', met.latches, [{ ...met.elements[0]!, closed_s: undefined }, met.elements[1]!], ['finalElement']],
    ['heater not tripped: one item, not two (per tag and end action)', met.latches, [met.elements[0]!], ['finalElement']],
    ['SB missing', met.latches.slice(0, 1), met.elements, ['sbMustLatch']],
    ['PSD latched', [...met.latches, { tag: 'OP01.S.LB.PSD', kind: 'LB', latched: true, at_s: 2, firstOut: ['x'] }], met.elements, ['lbMustNotLatch']],
    ['20XV5003 acted', met.latches, [...met.elements, { tag: 'OP01.S.20XV5003', action: 'close', commanded_s: 2, element: 'on-off' }], ['mustNotAct']],
    ['wrong first-out', [sb('OP01.S.SB.20VA005-LALL', ['20VA005-LALL', '20VA005-interface-LALL']), met.latches[1]!], met.elements, ['firstOut']],
  ]
  test.each(cases)('%s', (_, latches, elements, items) => expect(endStateErrors(latches, elements, expected).map(error => error.item)).toEqual([...items] as never))
  test('an SB in lbMustNotLatch (RC-14 ES SBs) counts when latched; a USD not activated by PSD fails its first-out', () => {
    const rc14: ExpectedEndState = { ...expected, finalElements: [], sbMustLatch: [], lbMustNotLatch: ['OP01.S.SB.ES-20XV5003'], mustNotAct: [], firstOutCauseIds: { 'OP01.S.LB.USD-20VA002': { causeId: 'PSD-manual-silvia-cr', activatedByLbTag: 'OP01.S.LB.PSD' } } }
    const usd: LatchRecord = { tag: 'OP01.S.LB.USD-20VA002', kind: 'LB', latched: true, at_s: 0.1, firstOut: ['PSD-manual-silvia-cr'] }
    expect(endStateErrors([sb('OP01.S.SB.ES-20XV5003', ['x']), { ...usd, activatedBy: 'OP01.S.LB.PSD' }], [], rc14).map(e => e.item)).toEqual(['lbMustNotLatch'])
    expect(endStateErrors([usd], [], rc14).map(e => e.item)).toEqual(['firstOut'])
  })
  test('an either/or first-out (RC-14 Carl-Gustaf) is met by either cause', () => {
    const either: ExpectedEndState = { ...expected, finalElements: [], sbMustLatch: [], lbMustNotLatch: [], mustNotAct: [], firstOutCauseIds: { 'OP01.CG.LB.PSD': { causeId: ['cg-line-PAHH', 'cg-manifold-PAHH'] } } }
    expect(endStateErrors([{ tag: 'OP01.CG.LB.PSD', kind: 'LB', latched: true, at_s: 3, firstOut: ['cg-manifold-PAHH'] }], [], either)).toEqual([])
  })
})
