// The small tests' runner on its shortest test, and the seeded fault that accepts the dropped-phase count (CDR, Run
// validity): a run with one phase left out of one volume's balance on purpose reads 1, the same run without it 0.
import { afterEach, describe, expect, test } from 'bun:test'
import { f2SettingsByName, f2SettingsInUse, rc47Settings, settingsAt, useF2Settings } from '../kernel/case/rc47.ts'
import { slugCatcherGeometry } from '../kernel/equipment/slug-catcher.ts'
import { compartmentVolume } from '../kernel/equipment/vessel.ts'
import { createBdf2Integrator } from '../kernel/network/integrator-f2.ts'
import { components, faceOf } from '../kernel/network/subsystem-f2.ts'
import { loadPropertyTableS2 } from '../kernel/properties/table-s2/adapter.ts'
import { seedDroppedPhase, solveUV } from '../kernel/properties/uv.ts'
import { buildSmallPlant, hubLoops, hubValves, type SmallPlant, type TestLimit } from './small-plants.ts'
import { runSmallTest, type SmallTest } from './small-tests.ts'

const vessel = () => buildSmallPlant({ line: false, seabedCells: 1, riserCells: 1, newtonFactor: 1, limits: [], integrator: newton => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { ...rc47Settings(f2SettingsByName.fine).newton, ...newton } }) })
afterEach(() => { seedDroppedPhase() })

describe('phases dropped from the balance, counted on a slug catcher at the test feed', () => {
  test('none in a sound run', () => {
    const { field } = vessel()
    field.advance(1)
    expect(field.droppedPhases()).toEqual([])
  })
  test('one phase left out on purpose reads 1, over all its steps', () => {
    seedDroppedPhase({ volumeId: 'OP01.S.20VA005', phase: 'aqueous' })
    const { field } = vessel()
    field.advance(1)
    expect(field.droppedPhases()).toEqual(['OP01.S.20VA005 aqueous'])
  })
})

// Validity limits: a layer is lost (E-6) only where its outlet draws it; with the outlet shut it is absent (E-14), logged.
describe('the slug catcher without its water layer', () => {
  const slug = 'OP01.S.20VA005', nc = components().length
  /** The plant after the closing time, its water layer taken out: the moles and the energy of the aqueous phase. */
  const dry = (closeOutlet: boolean) => {
    const plant = vessel(), g = slugCatcherGeometry(slug)
    if (closeOutlet) plant.close(hubValves.water)
    plant.field.advance(6)
    plant.feed(0)
    const y = plant.field.system.state(), s = solveUV(faceOf(loadPropertyTableS2(), slug), y.slice(0, nc), y[nc]!, compartmentVolume(g, 'shell', g.internalDiameter_m).volume_m3, { pressure_Pa: 4.4e6, temperature_K: 280 }, { tolerance: 1e-12, maxIterations: 60 })
    const water = s.phases.find(p => p.phase === 'aqueous')!
    s.split.moles[s.split.phases.indexOf('aqueous')]!.forEach((n, i) => { y[i]! -= n })
    y[nc]! -= water.moles * (water.molarEnthalpy_J_per_mol - s.pressure_Pa * water.molarVolume_m3_per_mol)
    plant.field.system.setState(y)
    return plant
  }
  test('its outlet shut: absent, logged, the level at the bottom, and the run goes on', () => {
    const plant = dry(true)
    plant.field.advance(7)
    expect(plant.field.absentLayers()).toEqual([{ event: 'layer-absent', t_s: expect.any(Number), volumeId: slug, phase: 'aqueous', reason: 'zero volume at the closed stop' }])
    expect(plant.read().hubInterface_m).toBe(0)
  })
  test('its outlet open: the layer is lost and the run stops at the vessel', () => expect(() => dry(false).field.advance(7)).toThrow(`layer-lost at ${slug}`))
})

// The edges a run goes on over (validity.ts): the plant is driven into each one and out of it again. The balance is the
// solver's own, within 1e-7 of the mass, and the warning is there.
describe('the mass balance through the edges, with the simplified settings', () => {
  const simplified = { newton: 100, flash: 10, cells: 3, riserCells: 2, steps: 2, scan_s: 0.1, step_s: 5, blendDonor_Pa: 500, warn: true, maxCpu_s: 300 } as const
  const slug = 'OP01.S.20VA005', nc = components().length, g = slugCatcherGeometry(slug), D = g.internalDiameter_m, [, oilLoop, waterLoop] = hubLoops
  /** Leaves `share` of one layer in the slug catcher, with the energy that is its. */
  const drain = (phase: 'oil' | 'aqueous', share: number) => ({ field }: SmallPlant) => {
    const y = field.system.state(), s = solveUV(faceOf(loadPropertyTableS2(), slug), y.slice(0, nc), y[nc]!, compartmentVolume(g, 'shell', D).volume_m3, { pressure_Pa: 4.4e6, temperature_K: 286 }, { tolerance: 1e-12, maxIterations: 60 }), layer = s.phases.find(p => p.phase === phase)!
    s.split.moles[s.split.phases.indexOf(phase)]!.forEach((n, i) => { y[i]! -= n * (1 - share) })
    y[nc]! -= (1 - share) * layer.moles * (layer.molarEnthalpy_J_per_mol - s.pressure_Pa * layer.molarVolume_m3_per_mol)
    field.system.setState(y); field.system.evaluate(0, y)
  }
  const manual = (p: SmallPlant) => { for (const loop of hubLoops) p.manual(loop) }
  const near = (then: number): TestLimit => ({ id: 'nearly full', variableId: `level.${slug}`, direction: 'high', limit: D - 0.01, trip: p => p.feed(then, 'condensate') })
  const fill = { at_s: 2, act: (p: SmallPlant) => { manual(p); p.close(hubValves.oil); p.close(hubValves.water); p.feed(60, 'condensate') } }
  const empty = { at_s: 1200, act: (p: SmallPlant) => { p.feed(0); p.open(hubValves.oil); p.manual(oilLoop, 1) } }
  const cases: ReadonlyArray<readonly [string, string, Omit<SmallTest, 'what' | 'shows' | 'limits' | 'line'> & Partial<SmallTest>]> = [
    ['freezing water', 'aqueous-freezing', { script: [{ at_s: 2, act: p => { p.feed(0); manual(p); for (const v of [hubValves.oil, hubValves.water, hubValves.gas]) p.close(v); p.blowdown(0.6) } }], stretches: [{ kind: 'busy', to_s: 600 }] }],
    ['a full line cell', 'line-cell-liquid-full', { line: true, script: [{ at_s: 2, act: p => p.feed(12, 'condensate') }, { at_s: 430, act: p => p.feed(0) }], stretches: [{ kind: 'busy', to_s: 600 }] }],
    ['a full vessel, its gas outlet shut', 'gas-space-lost', { limits: [near(0)], script: [fill, { at_s: 1000, act: p => { p.close(hubValves.gas); p.feed(1, 'condensate') } }, empty], stretches: [{ kind: 'busy', to_s: 2400 }] }],
    ['an empty layer at an open outlet', 'layer-lost', { prepare: drain('aqueous', 1e-3), script: [{ at_s: 2, act: p => { manual(p); p.manual(waterLoop, 0.5) } }, { at_s: 300, act: p => p.manual(waterLoop, 0) }], stretches: [{ kind: 'busy', to_s: 600 }] }],
    ['no gas space at an open gas outlet', 'gas-space-lost', { limits: [near(0.5)], script: [fill, empty], stretches: [{ kind: 'busy', to_s: 2400 }] }],
  ]
  test.each(cases)('%s', (what, reason, given) => {
    const r = runSmallTest(what, simplified, { what, shows: reason, line: false, limits: [], ...given })
    console.log(`${what}: mass ${r.mass_fraction.toExponential(1)}, energy ${r.energy_K.toExponential(1)} K; ${r.warnings.map(w => `${w.reasonId} ${w.subject} ${w.t_s.toFixed(1)} to ${w.last_s.toFixed(1)} s`).join('; ')}${r.stop === undefined ? '' : `; ${r.stop.message}`}`)
    expect(r.stop).toBeUndefined()
    expect(r.mass_fraction).toBeLessThan(1e-7)
    const met = r.warnings.filter(w => w.reasonId === reason)
    expect(met.length).toBeGreaterThan(0)
    if (reason !== 'aqueous-freezing') expect(met.every(w => !w.standing)).toBe(true) // it came out of the edge again
  })
  test('the finer settings stop at the same edge', () => {
    const [what, reason, given] = cases[3]!
    expect(runSmallTest(what, { ...simplified, newton: 1, flash: 1, step_s: undefined, blendDonor_Pa: undefined, warn: false }, { what, shows: reason, line: false, limits: [], ...given }).stop?.reason).toBe(reason)
  })
})

describe('the settings by name', () => {
  afterEach(() => { useF2Settings('simplified') })
  test('simplified is the default, fine is the plan\'s, and RC-48 takes the whole line', () => {
    expect(f2SettingsInUse().name).toBe('simplified')
    const { warn, blend } = settingsAt('rf1')
    expect([warn, blend, settingsAt('RC-48').halfLine, settingsAt('RC-48').newton]).toEqual([1, 500, undefined, 100])
    expect(rc47Settings(settingsAt('RC-48')).cells).toEqual(rc47Settings(f2SettingsByName.fine).cells)
    useF2Settings('fine')
    expect([f2SettingsInUse().name, settingsAt('rf1'), settingsAt('RC-48')]).toEqual(['fine', {}, {}])
  })
})
