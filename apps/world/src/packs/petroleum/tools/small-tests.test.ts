// The small tests' runner on its shortest test, and the seeded fault that accepts the dropped-phase count (CDR, Run
// validity): a run with one phase left out of one volume's balance on purpose reads 1, the same run without it 0.
import { afterEach, describe, expect, test } from 'bun:test'
import { f2SettingsByName, rc47Settings } from '../kernel/case/rc47.ts'
import { slugCatcherGeometry } from '../kernel/equipment/slug-catcher.ts'
import { compartmentVolume } from '../kernel/equipment/vessel.ts'
import { createBdf2Integrator } from '../kernel/network/integrator-f2.ts'
import { components, faceOf } from '../kernel/network/subsystem-f2.ts'
import { loadPropertyTableS2 } from '../kernel/properties/table-s2/adapter.ts'
import { seedDroppedPhase, solveUV } from '../kernel/properties/uv.ts'
import { buildSmallPlant, hubValves } from './small-plants.ts'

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
