// A separator in its simplest form: one gas volume and the liquids under it. The state is the mass of each phase (gas,
// oil in front of the weir, water, oil in the oil bay). What flows in is split by a fixed table, the temperature is held,
// each phase has one density and the gas one compressibility, so pressure follows from the gas mass and the room the
// liquids leave, and the levels from the liquid masses. An outlet whose layer runs empty takes what lies above it, at
// last gas alone: the blow-by into the next vessel. A gas outlet takes liquid once the gas space is gone.
// With a `blowdown` its gas also empties through the hole of its blowdown valve (blowdown.ts), and from the moment that
// valve lets gas out the temperatures of the gas and of the steel around it are calculated; until then they are held.
import { compartmentLevel, compartmentVolume, vesselLevels, type ShellGeometry, type VesselGeometry } from '../../equipment/vessel.ts'
import { inVolume, warnOrStop } from '../../properties/validity.ts'
import { holeFlow, savedOr, temperatureRates, type Blowdown } from './blowdown.ts'
import { notCalculated, phases, savedNumber, savedValues, type Nozzle, type Nozzles, type PhaseValues, type SilviaPart, type Stream, type StreamConnection } from './part.ts'
import type { Read } from './flow-laws.ts'
import type { Split, VesselState } from './reference.ts'

/** Numerical: a layer ends over the last hundredth of its compartment, and the gas space over that of the vessel, so that
 * an outlet goes from liquid to gas over about a second and not within a step. */
const ending_fraction = 0.01 // xbuild:literal numerical
/** Numerical: the least gas space, so that the pressure stays a number in a vessel full of liquid. */
const leastGasSpace_fraction = 1e-4 // xbuild:literal numerical

export type Draw = 'gas' | 'oil' | 'water'
/** A connection of the vessel and where its nozzle sits. `flow`: kg/s, where this part sets it (its valve is inside). */
export interface VesselNozzle { readonly connection: StreamConnection; readonly at: Draw | 'inlet'; readonly flow?: ((from: Nozzle, to: Nozzle, read: Read) => number) | undefined; readonly reads?: ReadonlyArray<string> | undefined
  /** How the oil of an inlet stream splits here; absent, it stays oil. */
  readonly split?: Split | undefined }
export interface VesselSpec { readonly partId: string; readonly volumeId: string; readonly shell: VesselGeometry | ShellGeometry; readonly state: VesselState; readonly nozzles: ReadonlyArray<VesselNozzle>; readonly blowdown?: Blowdown | undefined }

const hasWeir = (shell: VesselGeometry | ShellGeometry): shell is VesselGeometry => 'weirHeight_m' in shell
/** Mass fractions and density of a draw by its volume shares. */
const mixture = (share: PhaseValues, density: PhaseValues): Pick<Nozzle, 'draw' | 'density_kg_per_m3'> => {
  const kg = { gas: share.gas * density.gas, oil: share.oil * density.oil, water: share.water * density.water }, all = kg.gas + kg.oil + kg.water
  return { draw: { gas: kg.gas / all, oil: kg.oil / all, water: kg.water / all }, density_kg_per_m3: all }
}
const ending = (volume_m3: number, of_m3: number): number => Math.min(Math.max(volume_m3, 0) / (ending_fraction * of_m3), 1)
/** A stream of `kg_per_s` as `nozzle` gives it. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const streamOf = (nozzle: Nozzle, kg_per_s: number): Stream => ({ flow_kg_per_s: { gas: nozzle.draw.gas * kg_per_s, oil: nozzle.draw.oil * kg_per_s, water: nozzle.draw.water * kg_per_s }, temperature_K: nozzle.temperature_K, moleFraction_mol_per_mol: nozzle.moleFraction_mol_per_mol })

/** Phase masses in a vessel, kg: gas, oil in front of the weir, water, oil in the bay. */
export type LayerMasses = readonly [gas: number, frontOil: number, water: number, bay: number]
/** What the masses mean at the liquids' densities: gas density, levels, the flow over the weir, and what each outlet would take. */
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
// spec: model/operating-equations.md#oe-07-weir-overflow-and-the-oil-bay-partition
export const layersOf = (volumeId: string, shell: VesselGeometry | ShellGeometry) => {
  const weir = hasWeir(shell) ? shell : undefined
  const full = (c: 'separation' | 'oilBay' | 'shell') => compartmentVolume(shell, c, shell.internalDiameter_m).volume_m3
  const front_m3 = weir === undefined ? full('shell') : full('separation'), bay_m3 = weir === undefined ? 0 : full('oilBay')
  const boot_m3 = weir?.boot === undefined ? 0 : Math.PI * weir.boot.internalDiameter_m ** 2 / 4 * weir.boot.height_m // xbuild:literal circle area
  const all_m3 = front_m3 + bay_m3 + boot_m3, water_m3 = boot_m3 > 0 ? boot_m3 : front_m3
  return ([gas_kg, frontOil_kg, water_kg, bay_kg]: LayerMasses, density: Omit<PhaseValues, 'gas'>) => inVolume(volumeId, () => {
    const [frontOil, water, bay] = [frontOil_kg / density.oil, water_kg / density.water, bay_kg / density.oil]
    const room = all_m3 - frontOil - water - bay
    if (room < ending_fraction * all_m3) warnOrStop('gas-space-lost', 'gas', `gas space ${room} m3 of ${all_m3} m3`)
    const gasDensity = gas_kg / Math.max(room, leastGasSpace_fraction * all_m3), densities = { ...density, gas: gasDensity }
    const levels = weir === undefined ? { level_m: compartmentLevel(shell, 'shell', frontOil + water), interfaceLevel_m: Number.NaN, oilBayLevel_m: Number.NaN, weirFlow_m3_per_s: 0, waterInBay_m3: 0 }
      : vesselLevels(weir, { separationOil_m3: frontOil, separationAqueous_m3: water, oilBay_m3: bay })
    const { waterInBay_m3: overWeir } = levels, frontWater = water - overWeir
    const shares = (at: Draw): PhaseValues => {
      if (at === 'gas') { const g = ending(room, all_m3), o = ending(frontOil, front_m3); return { gas: g, oil: (1 - g) * o, water: (1 - g) * (1 - o) } }
      if (at === 'water') { const w = ending(frontWater, water_m3), o = ending(frontOil, front_m3); return { water: w, oil: (1 - w) * o, gas: (1 - w) * (1 - o) } }
      const [oil, under, of] = weir === undefined ? [frontOil, water, front_m3] : [bay, overWeir, bay_m3], l = ending(oil + under, of), o = oil + under > 0 ? oil / (oil + under) : 1
      return { gas: 1 - l, oil: l * o, water: l * (1 - o) }
    }
    const over = levels.weirFlow_m3_per_s * density.oil, source = over > 0 ? ending(frontOil, front_m3) : over < 0 ? ending(bay, bay_m3) : 0
    return {
      gasDensity_kg_per_m3: gasDensity, levels, weir_kg_per_s: over * source,
      nozzle: (at: Draw): Pick<Nozzle, 'draw' | 'density_kg_per_m3'> => mixture(shares(at), densities),
    }
  })
}

/** The masses of the steady state: the levels' liquids, and gas in the rest at its pressure. */
// spec: model/hot-reference.md#vessel-contents-at-the-start
export const steadyMasses = ({ shell, state: { density_kg_per_m3: density, levels } }: VesselSpec): Float64Array => {
  const at = (c: 'separation' | 'oilBay' | 'shell', h: number) => compartmentVolume(shell, c, h).volume_m3, D = shell.internalDiameter_m
  if (!hasWeir(shell)) { const oil = at('shell', levels.liquidLevel_m!); return Float64Array.of((at('shell', D) - oil) * density.gas, oil * density.oil, 0, 0) }
  const area = shell.boot === undefined ? 0 : Math.PI * shell.boot.internalDiameter_m ** 2 / 4, height = shell.boot?.height_m ?? 0, h = levels.interfaceLevel_m! // xbuild:literal circle area
  const inShell = shell.boot === undefined || h > 0 ? at('separation', h) : 0, water = area * (shell.boot === undefined ? 0 : height + Math.min(h, 0)) + inShell
  const oil = at('separation', levels.liquidLevel_m!) - inShell, bay = at('oilBay', levels.oilBayLevel_m!)
  return Float64Array.of((at('separation', D) + at('oilBay', D) + area * height - oil - bay - water) * density.gas, oil * density.oil, water * density.water, bay * density.oil)
}

// spec: systems/separation/train-overview.md#topology-and-interfaces
// spec: model/operating-equations.md#oe-05-level-and-volume-of-a-horizontal-vessel
export const simpleVessel = (spec: VesselSpec): SilviaPart => {
  const { partId, volumeId, state, blowdown } = spec, { temperature_K } = state
  const nozzles: ReadonlyArray<VesselNozzle> = blowdown === undefined ? spec.nozzles : [...spec.nozzles, { connection: blowdown.connection, at: 'gas', reads: [`travel.${blowdown.valveTag}`], flow: (own, _, read) => read(`travel.${blowdown.valveTag}`) * holeFlow(blowdown.hole, own.pressure_Pa, own.density_kg_per_m3, blowdown.gas.gamma) }]
  const weir = hasWeir(spec.shell), layers = layersOf(volumeId, spec.shell), { density_kg_per_m3: density } = state
  const heatAt = 4 // xbuild:literal the place in the state of the gas's temperature, then the wall's
  const gas_K = (at: Float64Array) => (blowdown === undefined ? temperature_K : at[heatAt]!)
  const view = (at: Float64Array) => { const v = layers([at[0]!, at[1]!, at[2]!, at[3]!], density); return { ...v, pressure_Pa: state.pressure_Pa * v.gasDensity_kg_per_m3 / density.gas * (gas_K(at) / temperature_K) } } // xbuild:literal the oil bay's place in the state
  let passed = 0, y = blowdown === undefined ? steadyMasses(spec) : Float64Array.of(...steadyMasses(spec), temperature_K, temperature_K), seen: { readonly y: Float64Array; readonly view: ReturnType<typeof view> } | undefined
  const own = (at: Float64Array) => (seen !== undefined && seen.y.every((v, i) => v === at[i]) ? seen : (seen = { y: Float64Array.from(at), view: view(at) })).view
  const masses = ['gasMass', 'oilMass', 'waterMass', ...(weir ? ['oilBayMass'] : [])].map(kind => `${kind}.${volumeId}`)
  const heat = [`temperature.${volumeId}`, `wallTemperature.${volumeId}`] as const, flowTag = `flow.${blowdown?.valveTag}`
  const tags = {
    reads: nozzles.flatMap(n => n.reads ?? []),
    gives: [...masses, `pressure.${volumeId}`, `level.${volumeId}`, ...(weir ? [`interfaceLevel.${volumeId}`, `oilBayLevel.${volumeId}`] : []), ...(blowdown === undefined ? [] : [...heat, flowTag])],
    notCalculated: blowdown === undefined ? heat : [],
  }
  const value = (at: Float64Array, tag: string): number => {
    if (blowdown !== undefined) { if (tag === flowTag) return passed; const k = heat.findIndex(t => t === tag); if (k >= 0) return at[heatAt + k]! }
    const k = masses.indexOf(tag), kind = tag.slice(0, tag.indexOf('.')), v = k < 0 ? own(at) : undefined
    return v === undefined ? at[k]! : kind === 'pressure' ? v.pressure_Pa : v.levels[`${kind as 'level' | 'interfaceLevel' | 'oilBayLevel'}_m`]
  }
  return {
    partId, connections: nozzles.map(n => n.connection), tags, massTags: masses, size: y.length, state: () => y, setState: next => { y = Float64Array.from(next) },
    nozzles: at => { const v = own(at), { pressure_Pa } = v; return Object.fromEntries(nozzles.map(n => [n.connection.id, { pressure_Pa, temperature_K: gas_K(at), moleFraction_mol_per_mol: notCalculated, ...v.nozzle(n.at === 'inlet' ? 'gas' : n.at) }])) },
    streams: (ends: Nozzles, read) => Object.fromEntries(nozzles.flatMap(({ connection: { id }, flow }) => (flow === undefined ? [] : [[id, streamOf(ends[`${id}.from`]!, flow(ends[`${id}.from`]!, ends[`${id}.to`]!, read))]]))),
    derivative: (streams, dy, at_y) => {
      dy.fill(0)
      let gasIn = 0
      for (const { connection: { id }, at, split } of nozzles) {
        const { gas, oil, water } = streams[id]!.flow_kg_per_s
        if (at === 'inlet') { gasIn += gas + oil * (split?.gas ?? 0); dy[0]! += gas + oil * (split?.gas ?? 0); dy[1]! += oil * (split?.oil ?? 1); dy[2]! += water + oil * (split?.water ?? 0) }
        else { dy[0]! -= gas; dy[at === 'oil' && weir ? 3 : 1]! -= oil; dy[2]! -= water } // xbuild:literal the oil bay's place in the state
      }
      if (blowdown !== undefined) {
        passed = totalOf(streams[blowdown.connection.id]!.flow_kg_per_s)
        const at = { gas_kg: at_y[0]!, density_kg_per_m3: own(at_y).gasDensity_kg_per_m3, gas_K: at_y[heatAt]!, wall_K: at_y[heatAt + 1]! }
        if (passed > 0 || at.gas_K !== temperature_K || at.wall_K !== temperature_K) dy.set(temperatureRates(blowdown.gas, blowdown.wall, at, { in_kg_per_s: gasIn, in_K: temperature_K, out_kg_per_s: gasIn - dy[0]!, room_m3_per_s: -(dy[1]! + dy[3]!) / density.oil - dy[2]! / density.water }), heatAt) // xbuild:literal the oil bay's place in the state
      }
      const { weir_kg_per_s } = own(at_y)
      dy[1]! -= weir_kg_per_s; dy[3]! += weir_kg_per_s // xbuild:literal the oil bay's place in the state
    },
    value, save: () => savedValues(tags, tag => value(y, tag)), load: saved => {
      y = Float64Array.from({ length: y.length }, (_, k) => (masses[k] !== undefined ? savedNumber(saved, masses[k]!) : k >= heatAt ? savedOr(saved, heat[k - heatAt]!, temperature_K) : 0))
      passed = blowdown === undefined ? 0 : savedOr(saved, flowTag, 0)
    },
  }
}
/** Every phase's flow summed. */
// spec: templates/parameters-and-ports.md#what-crossing-a-port-means
export const totalOf = (flow: PhaseValues): number => phases.reduce((sum, phase) => sum + flow[phase], 0)
