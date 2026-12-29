// The detailed medium-pressure separator as a part: the substances and the inner energy it holds, split by the property
// table at every evaluation, in place of a fixed split at a held temperature. It takes the simple one's place and gives
// the same tags, and the temperature besides. The simple neighbours calculate neither composition nor heat, so a stream
// comes in with the substances its phase has in the steady state, and with their heat at this vessel's steady state.
import { compartmentVolume, type VesselGeometry } from '../../equipment/vessel.ts'
import { drawPhase, f2InventoryView } from '../../inventory/inventory-f2.ts'
import { f2InventoryDerivative, f2StateLayout, type InventoryFlow } from '../../inventory/f2-types.ts'
import type { PropertyTableS2 } from '../../properties/table-s2/adapter.ts'
import { stateAtPT } from '../../properties/uv.ts'
import { faceOf, molesOf } from '../subsystem-f2.ts'
import { notCalculated, phases, savedNumber, savedValues, type Nozzle, type PhaseValues, type Phase, type SavedValue, type SilviaPart } from './part.ts'
import { streamAt, type SeparationReference } from './reference.ts'
import { layersOf, steadyMasses, streamOf, type VesselSpec } from './simple-vessel.ts'

const flash = { tolerance: 1e-12, maxIterations: 50 } // xbuild:literal numerical: the flash's settings, near rounding
/** The rows whose substances the streams into and the phases inside this vessel have. */
const made: Readonly<Record<string, PhaseValues<string>>> = {
  'hp-oil': { gas: '20VA001-gas', oil: '20VA001-oil', water: '20VA001-water' }, 'hub-condensate': { gas: '20HA5001-outlet', oil: '20HA5001-outlet', water: '20HA5001-outlet' },
  'mp-return': { gas: '27VG001-liquid', oil: '27VG001-liquid', water: '27VG001-liquid' }, own: { gas: '20VA002-gas', oil: '20VA002-oil', water: '20VA002-water' },
}
const tablePhase = { gas: 'gas', oil: 'oil', water: 'aqueous' } as const

// spec: model/operating-equations.md#oe-01-component-balance-per-phase-and-per-volume
// spec: model/operating-equations.md#oe-02-energy-balance-per-volume
export const detailedMp = (spec: VesselSpec, reference: SeparationReference, table: PropertyTableS2): SilviaPart => {
  const { partId, volumeId, nozzles, state: { pressure_Pa, temperature_K } } = spec, shell = spec.shell as VesselGeometry, boot = shell.boot!, layers = layersOf(volumeId, shell), face = faceOf(table, volumeId)
  const full = (c: 'separation' | 'oilBay') => compartmentVolume(shell, c, shell.internalDiameter_m).volume_m3
  /** One kilogram of a phase as it comes: moles, and their heat at this vessel's steady state. */
  const kilogram = (id: string, phase: Phase): InventoryFlow | undefined => {
    const z = streamAt(made[id]![phase], reference.point)?.moleFraction_mol_per_mol
    if (z === undefined) return undefined
    const n = molesOf(1, z)
    return { component_mol_per_s: n, enthalpy_W: stateAtPT(face, n, pressure_Pa, temperature_K, false).H_J }
  }
  const comes = new Map(nozzles.filter(n => n.at === 'inlet').map(n => [n.connection.id, Object.fromEntries(phases.map(phase => [phase, kilogram(n.connection.id, phase)])) as PhaseValues<InventoryFlow | undefined>]))
  const holds = Object.fromEntries(phases.map(phase => [phase, kilogram('own', phase)!])) as PhaseValues<InventoryFlow>, nc = holds.oil.component_mol_per_s.length
  const layout = f2StateLayout([{ volumeId, kind: 'weir-vessel', nc, volume_m3: full('separation') + full('oilBay') + Math.PI * boot.internalDiameter_m ** 2 / 4 * boot.height_m }], [], []), inventory = layout.inventories[0]! // xbuild:literal circle area
  /** The state that holds these masses at the steady temperature, the phases made of the steady state's substances. */
  const filled = (gas: number, oil: number, water: number, bay: number): Float64Array => {
    const N = Float64Array.from({ length: nc }, (_, i) => gas * holds.gas.component_mol_per_s[i]! + (oil + bay) * holds.oil.component_mol_per_s[i]! + water * holds.water.component_mol_per_s[i]!)
    // The temperature is the steady one; the pressure is the one at which they fill the vessel.
    let p = pressure_Pa, at = stateAtPT(face, N, p, temperature_K, false)
    for (let k = 0; k < flash.maxIterations && Math.abs(at.V_m3 / inventory.volume_m3 - 1) > flash.tolerance; k++) {
      const dp = p * 1e-6, slope = (stateAtPT(face, N, p + dp, temperature_K, false).V_m3 - at.V_m3) / dp // xbuild:literal numerical: forward difference
      p -= (at.V_m3 - inventory.volume_m3) / slope; at = stateAtPT(face, N, p, temperature_K, false)
    }
    const oilPhase = at.phases.find(x => x.phase === 'oil')
    return Float64Array.of(...N, at.H_J - p * inventory.volume_m3, oilPhase === undefined ? 0 : Math.min(bay / oilPhase.molarMass_kg_per_mol, oilPhase.moles))
  }
  const start = steadyMasses(spec)
  let y = filled(start[0]!, start[1]!, start[2]!, start[3]!), seen: { readonly y: Float64Array; readonly view: ReturnType<typeof view> } | undefined, guess = { pressure_Pa, temperature_K } // xbuild:literal the oil bay's place in the state
  const view = (at: Float64Array) => {
    const { state } = f2InventoryView(inventory, at, face, guess, flash, () => ({ level: 0, interfaceLevel: 0, oilBayLevel: 0 })), of = (phase: Phase) => state.phases.find(p => p.phase === tablePhase[phase])
    const mass = (phase: Phase) => { const p = of(phase); return p === undefined ? 0 : p.moles * p.molarMass_kg_per_mol }, oil = of('oil'), bay = oil === undefined ? 0 : Math.min(Math.max(at[nc + 1]!, 0), oil.moles) * oil.molarMass_kg_per_mol
    guess = { pressure_Pa: state.pressure_Pa, temperature_K: state.temperature_K }
    const kg = [mass('gas'), mass('oil') - bay, mass('water'), bay] as const
    return { state, kg, ...layers(kg, { oil: oil?.massDensity_kg_per_m3 ?? spec.state.density_kg_per_m3.oil, water: of('water')?.massDensity_kg_per_m3 ?? spec.state.density_kg_per_m3.water }) }
  }
  const own = (at: Float64Array) => (seen !== undefined && seen.y.every((v, i) => v === at[i]) ? seen : (seen = { y: Float64Array.from(at), view: view(at) })).view
  const masses = ['gasMass', 'oilMass', 'waterMass', 'oilBayMass'].map(kind => `${kind}.${volumeId}`)
  const tags = { reads: nozzles.flatMap(n => n.reads ?? []), gives: [...masses, `pressure.${volumeId}`, `level.${volumeId}`, `interfaceLevel.${volumeId}`, `oilBayLevel.${volumeId}`, `temperature.${volumeId}`], notCalculated: [`wallTemperature.${volumeId}`] }
  const value = (at: Float64Array, tag: string): number => {
    const v = own(at), k = masses.indexOf(tag), kind = tag.slice(0, tag.indexOf('.'))
    return k >= 0 ? v.kg[k]! : kind === 'pressure' ? v.state.pressure_Pa : kind === 'temperature' ? v.state.temperature_K : v.levels[`${kind as 'level' | 'interfaceLevel' | 'oilBayLevel'}_m`]
  }
  return {
    partId, connections: nozzles.map(n => n.connection), tags, massTags: masses, size: y.length, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: at => { const v = own(at); return Object.fromEntries(nozzles.map((n): [string, Nozzle] => [n.connection.id, { pressure_Pa: v.state.pressure_Pa, temperature_K: v.state.temperature_K, moleFraction_mol_per_mol: notCalculated, ...v.nozzle(n.at === 'inlet' ? 'gas' : n.at) }])) },
    streams: (ends, read) => Object.fromEntries(nozzles.flatMap(({ connection: { id }, flow }) => (flow === undefined ? [] : [[id, streamOf(ends[`${id}.from`]!, flow(ends[`${id}.from`]!, ends[`${id}.to`]!, read))]]))),
    derivative: (streams, dy, at_y) => {
      const v = own(at_y), flows: InventoryFlow[] = [], oil = v.state.phases.find(p => p.phase === 'oil')
      let bay_kg_per_s = v.weir_kg_per_s
      for (const { connection: { id }, at } of nozzles) for (const phase of phases) {
        const kg_per_s = streams[id]!.flow_kg_per_s[phase]
        if (kg_per_s === 0) continue
        if (at === 'inlet') {
          const one = comes.get(id)![phase]
          if (one === undefined) throw new Error(`unsupported: ${phase} comes in by ${id}, whose substances the steady state doesn't give`)
          flows.push({ component_mol_per_s: one.component_mol_per_s.map(n => n * kg_per_s), enthalpy_W: one.enthalpy_W * kg_per_s })
        } else {
          if (at === 'oil' && phase === 'oil') bay_kg_per_s -= kg_per_s
          const p = v.state.phases.find(x => x.phase === tablePhase[phase])
          if (p !== undefined) flows.push(drawPhase(v.state, tablePhase[phase], kg_per_s / p.molarMass_kg_per_mol))
        }
      }
      f2InventoryDerivative(inventory, flows, dy, oil === undefined ? 0 : bay_kg_per_s / oil.molarMass_kg_per_mol)
    },
    value, save: () => savedValues(tags, tag => value(y, tag)),
    load: (saved: ReadonlyArray<SavedValue>) => { y = filled(...(masses.map(tag => savedNumber(saved, tag)) as [number, number, number, number])); guess = { pressure_Pa, temperature_K } },
  }
}
