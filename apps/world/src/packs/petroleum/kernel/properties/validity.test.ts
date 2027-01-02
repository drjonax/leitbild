// Warnings in place of stops (validity.ts) at their boundary: which reasons go on, what is kept back or said again, and
// what stops whatever the setting.
import { describe, expect, test } from 'bun:test'
import { op01FluidBasis } from '../../blocks/op01-fluid-basis.ts'
import { slugCatcherGeometry, slugCatcherLevels } from '../equipment/slug-catcher.ts'
import { compartmentVolume } from '../equipment/vessel.ts'
import { drawPhase } from '../inventory/inventory-f2.ts'
import { faceOf } from '../network/subsystem-f2.ts'
import { loadPropertyTableS2 } from './table-s2/adapter.ts'
import { stateAtPT, solveUV } from './uv.ts'
import { atValve, holdWarnings, inVolume, replayWarnings, ValidityEvent, warnOrStop, withWarnings } from './validity.ts'

const components = op01FluidBasis.get('components') as ReadonlyArray<string>, slug = 'OP01.S.20VA005'
const reasonOf = (run: () => unknown): string | undefined => { try { run() } catch (e) { return e instanceof ValidityEvent ? e.reasonId : String(e) } return undefined }

describe('an edge', () => {
  const edge = (value = -1) => () => warnOrStop('layer-lost', 'oil', 'test', value)
  test('stops without warnings and is given once with them, at its volume', () => {
    expect(reasonOf(edge())).toBe('layer-lost')
    expect(withWarnings(() => inVolume('V', () => { edge()(); edge()() })).warnings).toEqual([{ reasonId: 'layer-lost', volumeId: 'V', subject: 'oil', detail: 'test' }])
  })
  test('not a number stops the run whatever the setting', () => expect(reasonOf(() => withWarnings(edge(Number.NaN)))).toBe('layer-lost'))
  test('kept back, it is not given; met again, it is, and stops where edges stop', () => {
    const kept = withWarnings(() => holdWarnings(edge()))
    expect(kept.warnings).toEqual([])
    expect(withWarnings(() => replayWarnings(kept.value.warnings)).warnings).toHaveLength(1)
    expect(reasonOf(() => replayWarnings(kept.value.warnings))).toBe('layer-lost')
  })
  test('in two throats and in the volume they draw from: three edges', () => {
    const met = withWarnings(() => inVolume('V', () => { atValve('A', edge()); atValve('B', edge()); edge()() })).warnings
    expect(met.map(w => w.place)).toEqual(['A', 'B', undefined])
  })
})

describe('on the S2 table', () => {
  const face = faceOf(loadPropertyTableS2(), slug)
  const N = Float64Array.from(components, name => (name === 'methane' ? 90 : name === 'water' ? 10 : 0))
  const cold = () => stateAtPT(face, N, 3e6, 265, false)
  const uv = () => { const at = withWarnings(cold).value; return solveUV(face, N, at.H_J - at.pressure_Pa * at.V_m3, at.V_m3, { pressure_Pa: 3.1e6, temperature_K: 270 }, { tolerance: 1e-12, maxIterations: 60 }) }
  test('freezing water warns once; the same state found before with a warning still stops a stopping run', () => {
    expect(reasonOf(uv)).toBe('aqueous-freezing')
    for (const _ of [1, 2]) expect(withWarnings(uv).warnings.map(w => w.reasonId)).toEqual(['aqueous-freezing'])
    expect(reasonOf(uv)).toBe('aqueous-freezing')
  })
  test('a solve that passes cold states on its way to a warm one gives no warning', () => {
    const warm = stateAtPT(face, N, 3e6, 300, false)
    expect(withWarnings(() => solveUV(face, N, warm.H_J - warm.pressure_Pa * warm.V_m3, warm.V_m3, { pressure_Pa: 3e6, temperature_K: 262 }, { tolerance: 1e-12, maxIterations: 60 })).warnings).toEqual([])
  })
  test('outside the table stops with warnings on (E-8)', () => {
    for (const [p, T] of [[1e9, 300], [3e6, 2000], [3e6, 50]] as const) expect(reasonOf(() => withWarnings(() => stateAtPT(face, N, p, T, false)))).toBe('outside-table')
  })
  test('an outlet on a missing phase draws nothing and says so; one that runs empty gives what the layer has', () => {
    const s = stateAtPT(face, N, 3e6, 300, false), none = withWarnings(() => drawPhase(s, 'oil', 5))
    expect([none.value.component_mol_per_s.every(n => n === 0), none.value.enthalpy_W, none.value.drawnShare, none.warnings.map(w => w.reasonId)]).toEqual([true, 0, 0, ['layer-lost']])
    const water = s.phases.find(p => p.phase === 'aqueous')!.moles, last = withWarnings(() => drawPhase(s, 'aqueous', 4 * water))
    expect(-last.value.component_mol_per_s.reduce((a, b) => a + b, 0) / water).toBeCloseTo(1, 12)
    expect(last.value.drawnShare).toBeCloseTo(0.25, 12)
  })
})

describe('levels of a full vessel', () => {
  const g = slugCatcherGeometry(slug), full = compartmentVolume(g, 'shell', g.internalDiameter_m).volume_m3
  test('one with no gas space: stops, or warns and reads its top', () => {
    const at = () => slugCatcherLevels(g, { oil_m3: full, aqueous_m3: 0 })
    expect(reasonOf(at)).toBe('gas-space-lost')
    const { value, warnings } = withWarnings(at)
    expect([value.level_m, warnings.map(w => w.reasonId)]).toEqual([g.internalDiameter_m, ['gas-space-lost']])
  })
})
