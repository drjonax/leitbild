// The D2-39/D2-48 state log at its boundary: the near-boundary rule (β within a factor 10 of a D-8 threshold, read from
// op01-property-method: absent 1e-6, present 5e-3), the class-change thinning it overrides, the window-boundary sample,
// the refusal of a non-finite state (SR-00), and D2-51 (Q-NEARCOST (a)): a timed evaluation's near-boundary states kept
// per volume per window as the first and the closest (|ln(β/threshold)|), at most two.
import { describe, expect, test } from 'bun:test'
import { createStateLog, nearPresenceBoundary, type LoggedState } from './presence-log.ts'

const state = (T: number, beta: number, volumeId = 'V'): LoggedState => ({ volumeId, familyId: 'f', pressure_Pa: 1e6, temperature_K: T, moleFraction_mol_per_mol: [0.5, 0.5], split: [{ phase: 'gas', beta: 1 - beta }, { phase: 'oil', beta }] })

describe('D2-48 state log', () => {
  test.each([[9e-7, false], [1e-6, true], [9.9e-6, true], [1.1e-5, false], [4.9e-4, false], [5e-4, true], [5e-3, true], [0.05, true], [0.051, false]])('β %p near a D-8 threshold: %p', (beta, near) => expect(nearPresenceBoundary(beta)).toBe(near))
  test('near-boundary states are all kept; away from a threshold only a class change and the latest evaluation', () => {
    const near = createStateLog(), far = createStateLog()
    for (let k = 0; k < 5; k++) { near.add([state(300 + k, 3e-6)]); far.add([state(300 + k, 0.3)]) }
    expect(near.states().map(s => s.temperature_K)).toEqual([300, 301, 302, 303, 304])
    expect(far.states().map(s => s.temperature_K)).toEqual([300, 304])
  })
  test('a window-boundary sample keeps the latest evaluation, marked with its instant', () => {
    const log = createStateLog()
    log.add([state(300, 0.3)]); log.add([state(301, 0.3)]); log.sample(60); log.add([state(302, 0.3)])
    expect(log.states().map(s => [s.temperature_K, s.sampledAt_s])).toEqual([[300, undefined], [301, 60], [302, undefined]])
  })
  test('SR-00: a non-finite logged state is a defect and raises', () => expect(() => createStateLog().add([state(300, Number.NaN)])).toThrow('non-finite'))
})

describe('D2-51 near-boundary sample (Q-NEARCOST)', () => {
  const kept = (log: ReturnType<typeof createStateLog>, volumeId = 'V') => log.states().filter(s => s.volumeId === volumeId && s.logged.includes('near-boundary sample (Q-NEARCOST)')).map(s => s.temperature_K)
  // β 3e-6, 2e-6, 4e-6, 1.5e-6: |ln(β/1e-6)| falls, rises, falls; the first state is also the volume's first class.
  const stream = [[300, 6e-6], [301, 3e-6], [302, 2e-6], [303, 4e-6], [304, 1.5e-6]] as const
  test('a stream in one window keeps at most two per volume: the first and the closest', () => {
    const log = createStateLog()
    stream.forEach(([T, b], k) => log.add([state(T, b)], k))
    expect(kept(log)).toEqual([300, 304])
    expect(log.states().map(s => s.temperature_K)).toEqual([300, 304])
  })
  test('a closer state replaces the previous closest', () => {
    const log = createStateLog()
    log.add([state(300, 0.3)], 0); log.add([state(301, 6e-6)], 1); log.add([state(302, 3e-6)], 2)
    expect(kept(log)).toEqual([301, 302])
    log.add([state(303, 2e-6)], 3)
    expect(kept(log)).toEqual([301, 303])
    log.add([state(304, 5e-6)], 4) // farther: held out, but the latest evaluation
    expect(log.states().map(s => [s.temperature_K, s.logged])).toEqual([[300, ['class-change']], [301, ['class-change', 'near-boundary sample (Q-NEARCOST)']], [303, ['near-boundary sample (Q-NEARCOST)']], [304, ['steady-end']]])
  })
  test('a state that is both a class change and near-boundary survives its replacement as closest', () => {
    const log = createStateLog()
    log.add([state(300, 3e-6)], 0); log.add([state(301, 2e-6)], 1) // first, then a closer one
    log.add([state(302, 8e-3)], 2) // oil present: a class change, near and closer (|ln 1.6|)
    log.add([state(303, 6e-3)], 3); log.add([state(304, 0.3)], 4) // closer again; then a far state, the latest
    expect(log.states().map(s => [s.temperature_K, s.logged])).toEqual([[300, ['class-change', 'near-boundary sample (Q-NEARCOST)']], [302, ['class-change']], [303, ['near-boundary sample (Q-NEARCOST)']], [304, ['steady-end']]])
  })
  test('two volumes are independent', () => {
    const log = createStateLog()
    stream.forEach(([T, b], k) => log.add([state(T, b, 'A'), state(T + 100, b * 1.1, 'B')], k))
    expect([kept(log, 'A'), kept(log, 'B')]).toEqual([[300, 304], [400, 404]])
  })
  test('a new window (the case\'s sample at its boundary) starts fresh; the old window\'s entries stay', () => {
    const log = createStateLog()
    log.add([state(300, 0.3)], 0); log.add([state(301, 3e-6)], 30); log.add([state(302, 2e-6)], 59)
    log.sample(60)
    log.add([state(303, 5e-6)], 61); log.add([state(304, 6e-6)], 62); log.add([state(305, 4e-6)], 63); log.add([state(306, 1.2e-6)], 64)
    expect(kept(log)).toEqual([301, 302, 303, 306])
    expect(log.states().find(s => s.temperature_K === 302)!.logged).toEqual(['window-sample', 'near-boundary sample (Q-NEARCOST)'])
  })
  test('a steady solve (no time) keeps every near-boundary state, as D2-48', () => {
    const log = createStateLog()
    stream.forEach(([T, b]) => log.add([state(T, b)]))
    expect(log.states().map(s => s.temperature_K)).toEqual([300, 301, 302, 303, 304])
    expect(log.states()[1]!.logged).toEqual(['near-boundary (D2-48)'])
  })
})
