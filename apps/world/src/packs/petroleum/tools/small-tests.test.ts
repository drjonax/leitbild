// The small tests' runner on its shortest test, and the seeded fault that accepts the dropped-phase count (CDR, Run
// validity): a run with one phase left out of one volume's balance on purpose reads 1, the same run without it 0.
import { afterEach, describe, expect, test } from 'bun:test'
import { rc47Settings } from '../kernel/case/rc47.ts'
import { createBdf2Integrator } from '../kernel/network/integrator-f2.ts'
import { seedDroppedPhase } from '../kernel/properties/uv.ts'
import { buildSmallPlant } from './small-plants.ts'

const vessel = () => buildSmallPlant({ line: false, seabedCells: 1, riserCells: 1, newtonFactor: 1, limits: [], integrator: newton => createBdf2Integrator({ scanPeriod_s: 0.1, stepsPerScan: 2, newton: { ...rc47Settings().newton, ...newton } }) })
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
