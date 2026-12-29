// Boundary test of the PRC F2 pieces: OE-06 boot of 20VA002 (h_I = −(H_b − V^a/A_b); the hot reference's −0.2 m),
// the slug catcher's shell with both heads (full volume πD²L/4 + πD³/12, half full at h = R: OE-05 and the hub page's
// checks), E-6/E-7, and HX-6 (rf1 duty 303 642 W from the field hot reference; trip → 0).
import { describe, expect, test } from 'bun:test'
import { heaterOf, heaterOutlet } from './heater.ts'
import { slugCatcherGeometry, slugCatcherLevels } from './slug-catcher.ts'
import { bootInterface, compartmentVolume, vesselGeometry, vesselLevels } from './vessel.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':').slice(0, 2).join(':') } }
const mp = vesselGeometry('OP01.S.20VA002')
const sc = slugCatcherGeometry('OP01.S.20VA005')
const Ab = Math.PI * 0.4 ** 2 / 4
const full = Math.PI * 3.5 ** 2 * 11.2 / 4 + Math.PI * 3.5 ** 3 / 12
const inlet = { component_mol_per_s: Float64Array.of(1, 2), enthalpy_W: -5e5 }

describe('PRC F2', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['20VA002 boot from op01-s-mp-separator', () => mp.boot, { internalDiameter_m: 0.4, height_m: 0.55 }],
    ['boot: h_I = −(H_b − V^a/A_b)', () => bootInterface(mp, mp.boot!, 0.04).interfaceLevel_m, -(0.55 - 0.04 / Ab)],
    ['boot: the hot reference interface −0.2 m', () => vesselLevels(mp, { separationAqueous_m3: 0.35 * Ab, separationOil_m3: 10, oilBay_m3: 3 }).interfaceLevel_m, -0.2],
    ['boot: past the boot (E-4) the interface lies on the shell bottom, over V^a − A_b H_b', () => bootInterface(mp, mp.boot!, Ab * 0.55 + compartmentVolume(mp, 'separation', 0.3).volume_m3).interfaceLevel_m, 0.3],
    ['boot: the level is continuous at E-4', () => bootInterface(mp, mp.boot!, Ab * 0.55).interfaceLevel_m, 0],
    ['boot: an absent aqueous layer reads the boot bottom (E-14)', () => bootInterface(mp, mp.boot!, 0).interfaceLevel_m, -0.55],
    ['20VA001 has no boot', () => vesselGeometry('20VA001').boot, undefined],
    ['shell full volume πD²L/4 + πD³/12', () => compartmentVolume(sc, 'shell', 3.5).volume_m3, full],
    ['shell half full at h = R', () => compartmentVolume(sc, 'shell', 1.75).volume_m3, full / 2],
    ['slug catcher levels invert OE-05', () => slugCatcherLevels(sc, { aqueous_m3: compartmentVolume(sc, 'shell', 0.35).volume_m3, oil_m3: compartmentVolume(sc, 'shell', 0.9).volume_m3 - compartmentVolume(sc, 'shell', 0.35).volume_m3 }).level_m, 0.9],
    ['E-14: an absent aqueous layer reads the shell bottom', () => slugCatcherLevels(sc, { aqueous_m3: 0, oil_m3: 5 }).interfaceLevel_m, 0],
    ['E-7: no gas space', () => outcome(() => slugCatcherLevels(sc, { aqueous_m3: 1, oil_m3: full })), 'validity: gas-space-lost'],
    ['HX-6 duty at rf1', () => heaterOf('OP01.S.20HA5001', 'rf1').duty_W, 303642],
    ['HX-6 adds its duty to the inlet enthalpy flow', () => heaterOutlet(heaterOf('OP01.S.20HA5001', 'rf1'), inlet).flow.enthalpy_W, -5e5 + 303642],
    ['HX-6 at a tag without a duty is refused', () => outcome(() => heaterOf('OP01.S.20VA005', 'rf1')), 'unsupported: op01-field-hot-reference#fieldEquipment[tag=OP01.S.20VA005].duty_W at rf1 (absent or not a number at the pin) is built in a CR on the page'],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 9) : expect(run()).toEqual(expected))
})
