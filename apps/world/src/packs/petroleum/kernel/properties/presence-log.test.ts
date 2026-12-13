// The D2-39/D2-48 state log at its boundary: the near-boundary rule (β within a factor 10 of a D-8 threshold, read from
// op01-property-method: absent 1e-6, present 5e-3), the class-change thinning it overrides, the window-boundary sample,
// and the refusal of a non-finite state (SR-00).
import { describe, expect, test } from 'bun:test'
import { createStateLog, nearPresenceBoundary, type LoggedState } from './presence-log.ts'

const state = (T: number, beta: number): LoggedState => ({ volumeId: 'V', familyId: 'f', pressure_Pa: 1e6, temperature_K: T, moleFraction_mol_per_mol: [0.5, 0.5], split: [{ phase: 'gas', beta: 1 - beta }, { phase: 'oil', beta }] })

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
