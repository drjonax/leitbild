// Small plants for the solver's edges (testing only; the owner's step 2 of 29 Dec 2026): one or two volumes and a short
// line on the real S2 tables, the real solver and the pack's own functions, so that a run takes seconds. The fluid, the
// valves, the slug catcher's shell and the pipe's section come from the blocks; volumes, line length, limits, back
// pressures and the script of events are TEST VALUES, no plant values.
//   source: a rigid volume fed at a rate the script sets, with a vent;  line: createLineF2, 13XV0010 and 20HV5001 with it;
//   hub: 20VA005's shell with its three loops, on/off valves at the inlet and the outlets, and a blowdown valve.
import { lineClosureInputs } from '../blocks/line-closure-inputs.ts'
import { op01CMultiphasePipeline } from '../blocks/op01-c-multiphase-pipeline.ts'
import { op01LoopsHubInlet } from '../blocks/op01-loops-hub-inlet.ts'
import { op01Rf1S2 } from '../blocks/op01-rf1-s2.ts'
import { op01SHubInlet } from '../blocks/op01-s-hub-inlet.ts'
import { op01SiteSeabed } from '../blocks/op01-site-seabed.ts'
import { one } from '../blocks/reader.ts'
import { f2SettingsByName, rc47Settings } from '../kernel/case/rc47.ts'
import { chokeTravelDerivative } from '../kernel/equipment/choke.ts'
import type { LineParameters } from '../kernel/equipment/line.ts'
import { onOffClosed, onOffCommand, onOffValveOf, type OnOffState } from '../kernel/equipment/on-off-valve.ts'
import { slugCatcherGeometry, slugCatcherLevels } from '../kernel/equipment/slug-catcher.ts'
import { directionOnlyLabel, directionOnlySetting, directionOnlyUpdate, gasLinkFlow, heldDropLiquid, heldDropLiquidFlow, type DirectionOnlyState, type GasLink } from '../kernel/equipment/valve.ts'
import { compartmentVolume } from '../kernel/equipment/vessel.ts'
import { f2InventoryDerivative, f2StateLayout, type F2InventoryView, type InventoryFlow } from '../kernel/inventory/f2-types.ts'
import { drawLayer, drawPhase, f2InventoryStart, f2InventoryView } from '../kernel/inventory/inventory-f2.ts'
import { evaluateAlarm, type AlarmPoint } from '../kernel/logic/alarms.ts'
import { applyWrite, loopRow, scanController, startController, valveDemands, type ControllerState } from '../kernel/logic/controllers.ts'
import type { Indication, VariableId } from '../kernel/measurement/measurement.ts'
import { createConnectedField, type ConnectedField } from '../kernel/network/field.ts'
import type { F2Integrator } from '../kernel/network/integrator-f2.ts'
import { createLineF2 } from '../kernel/network/subsystem-f2-line.ts'
import { referenceValue, silviaFeedAt } from '../kernel/network/subsystem-f2-silvia-held.ts'
import { molarMassesAtPin } from '../kernel/properties/molar-mass.ts'
import { components, f2Idle, f2Scales, faceOf, fieldStream, heatCapacityFlow, massOf, molesOf, openingRoot, portStateOf, travelStops, travelValve, unsupportedPort, type F2Context, type F2Platform, type F2Steady } from '../kernel/network/subsystem-f2.ts'
import { stateAtPT, type FlashState } from '../kernel/properties/uv.ts'
import { inVolume } from '../kernel/properties/validity.ts'
import { loadPropertyTableS2 } from '../kernel/properties/table-s2/adapter.ts'

/** Test values (SI). */
export const testValues = {
  sourceVolume_m3: 20, // xbuild:literal test value
  seabedLength_m: 750, // xbuild:literal test value: three cells of the full model's 250 m
  gasBackPressure_Pa: 4.0e6, // xbuild:literal test value: behind 20PV5001
  ventBackPressure_Pa: 2.0e6, // xbuild:literal test value: behind the source's vent
  flarePressure_Pa: 2.0e5, // xbuild:literal test value: behind the blowdown valve
  liquidDrop_Pa: 2.0e6, // xbuild:literal test value: held over the liquid outlet valves
  dryGasTemperature_K: 300, // xbuild:literal test value
  dryGasMethane: 0.95, // xbuild:literal test value: the rest is ethane
  flash: { tolerance: 1e-14, maxIterations: 60 }, // xbuild:literal numerical: rc47.ts's flash settings
  start: { maxIterations: 100, preIntegration_s: 60 }, // xbuild:literal numerical: the start's Newton cap and short integration
} as const

export type FeedKind = 'well' | 'dry' | 'condensate'
export type EventKind = 'command' | 'valve' | 'alarm' | 'trip'
export interface PlantEvent { readonly t_s: number; readonly kind: EventKind; readonly what: string }
/** A limit on a truth value, read at every scan; `trip` acts at the scan that finds it. */
export interface TestLimit { readonly id: string; readonly variableId: string; readonly direction: 'high' | 'low'; readonly limit: number; readonly trip?: ((plant: SmallPlant) => void) | undefined }

export interface SmallPlantOptions {
  readonly line: boolean
  readonly seabedCells: number
  readonly riserCells: number
  /** The Newton limit as a multiple of RC-47's. */
  readonly newtonFactor: number
  /** TRIAL: the UV and PS solves' limit as a multiple of RC-47's; they polish to round-off inside it either way. */
  readonly flashFactor?: number | undefined
  /** The width of the line's end links, Pa (`F2Context`). */
  readonly donorBlend_Pa?: number | undefined
  /** Goes on with a warning at an edge (validity.ts, `warnedReasons`) in place of a stop. */
  readonly warn?: boolean | undefined
  readonly limits: ReadonlyArray<TestLimit>
  readonly integrator: (newton: { readonly tolerance: number; readonly strict?: number | undefined; readonly maxIterations: number; readonly contractionLimit: number }) => F2Integrator
}

export interface SmallPlant {
  readonly field: ConnectedField
  /** Feed: share of rf1's rate, of the wellstream, the test's dry gas or its flashed-off liquid (`condensate`). */
  readonly feed: (share: number, kind?: FeedKind) => void
  /** Travel of the source's vent (a 20PV5001 to the vent pressure). */
  readonly vent: (travel: number) => void
  /** Travel of the hub's blowdown valve (a 20PV5001 to the flare pressure). */
  readonly blowdown: (travel: number) => void
  /** De-energises an on/off valve of the hub; it closes at its stroke rate. */
  readonly close: (tag: OnOffTag) => void
  /** Opens it again. The pack's element can't open yet, so the valve is fully open at the command. */
  readonly open: (tag: OnOffTag) => void
  /** Demand on 20HV5001. */
  readonly inletChoke: (demand: number) => void
  /** `output`: the controller's output from then on; its present one otherwise. */
  readonly manual: (loopTag: string, output?: number) => void
  readonly auto: (loopTag: string) => void
  readonly events: ReadonlyArray<PlantEvent>
  readonly note: (kind: EventKind, what: string) => void
  /** Flows and heats over the plant's edge at the last evaluation, positive inwards. */
  readonly edge: () => { readonly mol_per_s: Float64Array; readonly W: number }
  /** Component moles and internal energy in the plant at y, and what heats it by 1 K. */
  readonly contents: (y: Float64Array) => { readonly mol: Float64Array; readonly J: number }
  readonly heatCapacity_J_per_K: () => number
  readonly read: () => Readonly<Record<string, number>>
}

const [slug, manifold, lineItem] = ['OP01.S.20VA005', 'OP01.CG.production-manifold', 'test-line'] as const
export const hubValves = { inlet: 'OP01.S.20XV5003', oil: 'OP01.S.20XV5001', water: 'OP01.S.20XV5002', gas: 'OP01.S.20XV5007' } as const
export type OnOffTag = typeof hubValves[keyof typeof hubValves]
export const hubLoops = ['OP01.S.20PIC5001', 'OP01.S.20LIC5001', 'OP01.S.20LIC5002'] as const
const gasLink = (linkId: string, check: boolean): GasLink => ({ linkId, elements: check ? ['OP01.S.20PV5001', 'OP01.S.20NRV5001'] : ['OP01.S.20PV5001'], downstream: 'f0-held', ...(check ? { check: { valveTag: 'OP01.S.20NRV5001', label: directionOnlyLabel, setting: directionOnlySetting } } : {}) })
const range = (start: number, length: number) => Array.from({ length }, (_, i) => start + i)

/** The gas an outlet with the 20PV5001 law draws from a volume; nothing where the volume has no higher pressure. */
const gasDraw = (link: GasLink, travel: number, at: { state: FlashState; volumeId: string }, table: F2Context['table'], down_Pa: number, check?: DirectionOnlyState): InventoryFlow => {
  const none = { component_mol_per_s: new Float64Array(components().length), enthalpy_W: 0 }
  if (travel === 0 || at.state.pressure_Pa <= down_Pa) return none
  return inVolume(at.volumeId, () => {
    const gas = at.state.phases.find(p => p.phase === 'gas')
    if (gas === undefined) return drawPhase(at.state, 'gas', 1) // none to draw: stops (E-7), or warns and gives nothing
    const kg = gasLinkFlow(link, travel, { state: at.state, face: faceOf(table, at.volumeId) }, down_Pa, check)
    return kg === 0 ? none : drawPhase(at.state, 'gas', kg / gas.molarMass_kg_per_mol)
  })
}

/** What every test platform leaves out: no law records, no saved states, no operator writes. */
const plain = (over: Pick<F2Steady, 'startGuess' | 'rowOwner' | 'scale' | 'blocks' | 'ends' | 'phaseState' | 'keep' | 'endStops'> & Partial<F2Steady>): F2Steady => ({
  openings: [], openingResidual: () => {}, openingReads: [], openingGuess: () => new Float64Array(0), applyOpenings: () => {}, balance: () => ({ flows: [], heats: [] }),
  started: () => {}, setSteady: () => {}, lawRecords: () => [], donorSides: () => new Int8Array(0), gammaStates: () => [], ...over,
})
const phasesOf = (v: F2InventoryView | undefined): ReturnType<F2Steady['phaseState']> => (v === undefined ? [] : [{ volumeId: v.volumeId, phases: v.state.phases.map(p => p.phase), gasVolumeFraction: v.state.gasVolumeFraction, dry: !v.state.held.phases.some(p => p.phase === 'aqueous'), lineCell: false, temperature_K: v.state.temperature_K }])

export const buildSmallPlant = (options: SmallPlantOptions): SmallPlant => {
  const table = loadPropertyTableS2(), pointId = 'rf1', names = components(), nc = names.length, T = testValues
  const { newton, start } = rc47Settings(f2SettingsByName.fine), tolerance = newton.tolerance * options.newtonFactor
  const flash = { ...T.flash, tolerance: T.flash.tolerance * (options.flashFactor ?? 1) }
  const wellstream = fieldStream('cg-manifold-outlet', pointId), face5 = faceOf(table, slug), faceM = faceOf(table, manifold)
  const well = molesOf(wellstream.massFlow_kg_per_s, wellstream.moleFraction_mol_per_mol)
  const dry = molesOf(wellstream.massFlow_kg_per_s, names.map(name => (name === 'methane' ? T.dryGasMethane : name === 'ethane' ? 1 - T.dryGasMethane : 0)))
  // The wellstream comes at the wellhead's enthalpy, as over the chokes; the line's own start takes it so.
  const wellhead = fieldStream('cg-wellhead', pointId)
  const { split } = stateAtPT(face5, well, T.gasBackPressure_Pa, T.dryGasTemperature_K, false), oil = split.moles[split.phases.indexOf('oil')]!, oilMoles = oil.reduce((a, b) => a + b, 0)
  const condensate = molesOf(wellstream.massFlow_kg_per_s, Array.from(oil, n => n / oilMoles))
  const feeds = {
    condensate: { component_mol_per_s: condensate, enthalpy_W: stateAtPT(face5, condensate, T.gasBackPressure_Pa, T.dryGasTemperature_K, false).H_J },
    well: { component_mol_per_s: well, enthalpy_W: stateAtPT(faceOf(table, 'OP01.CG.tree-to-choke'), well, wellhead.pressure_Pa, wellhead.temperature_K, false).H_J },
    dry: { component_mol_per_s: dry, enthalpy_W: stateAtPT(faceM, dry, wellstream.pressure_Pa, T.dryGasTemperature_K, false).H_J },
  }
  // The full field's row scales: the Newton limit is a share of them, so it is the same amount here as in the cases. (On the
  // plant's own feed as the scale the limit falls below the rounding of the vessel's internal energy, and no step ends.)
  const context: F2Context = { table, pointId, flash, scales: f2Scales(table, pointId, op01Rf1S2.get('carlGustafInstance').parameters.producers_count, silviaFeedAt({ streamId: 'wells-inlet', fieldLifePoint: op01Rf1S2.get('silviaInstance').operatingPoint.fieldLifePoint }, pointId, table)), donorBlend_Pa: options.donorBlend_Pa }
  const { scales } = context
  let share = 1, kind: FeedKind = 'well', ventTravel = 0, blowTravel = 0, now_s = 0
  const feedFlow = (): InventoryFlow => ({ component_mol_per_s: feeds[kind].component_mol_per_s.map(v => share * v), enthalpy_W: share * feeds[kind].enthalpy_W })
  const events: PlantEvent[] = []
  const note = (k: EventKind, what: string) => { events.push({ t_s: now_s, kind: k, what }) }
  const inventoryScale = (size: number, travels: ReadonlyArray<{ strokeTime_s: number }>) => Float64Array.from({ length: size }, (_, i) => (i < nc ? scales.inflow_mol_per_s : i === nc ? scales.heatCapacity_W_per_K : 1 / travels[i - nc - 1]!.strokeTime_s))

  /** No operator in the small plants: their events are given in the test. */
  const noWrite = (plantId: string) => ({ ok: false as const, reasonId: 'unknown-target' as const, message: `${plantId}: no operator write in a small plant` })

  // ---- the source ----
  const source = (() => {
    const layout = f2StateLayout([{ volumeId: manifold, kind: 'manifold', nc, volume_m3: T.sourceVolume_m3 }], [], []), inv = layout.inventories[0]!
    const vent = gasLink('test-vent', false)
    let y: Float64Array = new Float64Array(layout.size), view: F2InventoryView | undefined, guess = { pressure_Pa: NaN, temperature_K: NaN }, edge: InventoryFlow[] = []
    const evaluate = (yy: Float64Array) => { y = yy; view = f2InventoryView(inv, yy, faceM, guess, flash); guess = { pressure_Pa: view.state.pressure_Pa, temperature_K: view.state.temperature_K } }
    const startAt = (s: { pressure_Pa: number; temperature_K: number }, yy: Float64Array) => { f2InventoryStart(inv, faceM, { ...s, feed_mol_per_mol: wellstream.moleFraction_mol_per_mol }, yy); guess = { ...s } }
    const platform: F2Platform = {
      plantId: 'test-source', process: 'none', ports: [{ portId: 'out', kind: 'multiphase', usedInS1: false }], size: layout.size, ...f2Idle('test-source'), write: () => noWrite('test-source'),
      state: () => Float64Array.from(y), setState: yy => { y = Float64Array.from(yy) }, evaluate: (_, yy) => evaluate(yy), derivative: () => {}, scan: () => {},
      values: { read: id => (id === `pressure.${manifold}` && view !== undefined ? view.state.pressure_Pa : unsupportedPort('test-source', id)) },
      truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }),
      portVolume: portId => portStateOf('test-source', portId, view!),
      portDerivative: (_, yy, inflows, dy) => { if (yy !== y) evaluate(yy); edge = [feedFlow(), gasDraw(vent, ventTravel, view!, table, T.ventBackPressure_Pa)]; f2InventoryDerivative(inv, [...edge, inflows.get('out')!], dy) },
      steady: plain({
        inventories: [inv], startGuess: (_, yy) => startAt(wellstream, yy), startAtPort: (_, s, yy) => startAt(s, yy), rowOwner: r => `${manifold}.${r < nc ? `N[${r}]` : 'U'}`, scale: () => inventoryScale(layout.size, []),
        blocks: [[0, nc + 1, 0, nc + 1]], ends: { out: [[0, nc + 1]] }, phaseState: () => phasesOf(view), endStops: () => [],
        keep: () => { const s = { y: Float64Array.from(y), view, guess, edge }; return () => { ({ y, view, guess, edge } = s) } },
      }),
    }
    return { platform, edge: () => edge, state: () => view!.state }
  })()

  // ---- the hub: 20VA005 ----
  const hub = (() => {
    const g5 = slugCatcherGeometry(slug), loops = hubLoops.map(loopRow), tags = loops.map(l => l.legs[0]!.valveTag)
    const rows = op01SHubInlet.get('valves') as ReadonlyArray<Readonly<Record<string, unknown>>>
    const travels = tags.map(tag => travelValve(tag, one(rows, r => r.tag === tag || `OP01.S.${String(r.tag)}` === tag, tag)))
    const setPoints = loops.map(l => referenceValue(String(one(op01LoopsHubInlet.get('loops') as ReadonlyArray<Readonly<Record<string, unknown>>>, r => r.loopTag === l.loopTag, l.loopTag).setPointRef)))
    const layout = f2StateLayout([{ volumeId: slug, kind: 'vessel', nc, volume_m3: compartmentVolume(g5, 'shell', g5.internalDiameter_m).volume_m3 }], [], tags.map(valveTag => ({ valveTag, positioner: false })))
    const inv = layout.inventories[0]!, at = layout.valves.map(v => v.offset), outlet = gasLink('20PV5001-link', true), relief = gasLink('test-blowdown', false)
    const elements = new Map(Object.values(hubValves).map(tag => [tag as OnOffTag, { valve: onOffValveOf(tag), state: { travelAtCommand: 1, command: 'open', at_s: 0 } as OnOffState, shut: false }]))
    let y: Float64Array = new Float64Array(layout.size), view: F2InventoryView | undefined, guess = { pressure_Pa: NaN, temperature_K: NaN }, edge: InventoryFlow[] = []
    let outputs = new Float64Array(tags.length), controllers: ControllerState[] | undefined
    let check: DirectionOnlyState = { open: true, switches: 0, reverseBlocked: false }
    const evaluate = (yy: Float64Array) => {
      y = yy
      view = f2InventoryView(inv, yy, face5, guess, flash, liquids => { const l = slugCatcherLevels(g5, liquids); return { level: l.level_m, interfaceLevel: l.interfaceLevel_m } })
      guess = { pressure_Pa: view.state.pressure_Pa, temperature_K: view.state.temperature_K }
    }
    const read = (id: string): number => (id === `pressure.${slug}` ? view!.state.pressure_Pa : id === `level.${slug}` ? view!.levels_m!.level : id === `interfaceLevel.${slug}` ? view!.levels_m!.interfaceLevel : unsupportedPort('test-hub', id))
    const indication = (id: VariableId): Indication => ({ tag: id, variableId: id, value: read(id), sampled_s: now_s })
    const liquid = (tag: string, phase: 'oil' | 'aqueous', h: number): InventoryFlow => drawLayer(view!, phase, h, density => heldDropLiquidFlow(heldDropLiquid(tag, T.liquidDrop_Pa), h, density))
    const none = (): InventoryFlow => ({ component_mol_per_s: new Float64Array(nc), enthalpy_W: 0 })
    const valueOf = (limit: TestLimit) => (limit.variableId.endsWith(slug) ? read(limit.variableId) : source.platform.values.read(limit.variableId))
    const shut = (tag: OnOffTag) => elements.get(tag)!.shut
    const draws = (yy: Float64Array): InventoryFlow[] => [
      shut(hubValves.gas) ? none() : gasDraw(outlet, yy[at[0]!]!, view!, table, T.gasBackPressure_Pa, check),
      shut(hubValves.oil) ? none() : liquid(tags[1]!, 'oil', yy[at[1]!]!), shut(hubValves.water) ? none() : liquid(tags[2]!, 'aqueous', yy[at[2]!]!),
      gasDraw(relief, blowTravel, view!, table, T.flarePressure_Pa),
    ]
    const platform: F2Platform = {
      plantId: 'test-hub', process: 'none', ports: [{ portId: 'in', kind: 'multiphase', usedInS1: false }], size: layout.size, ...f2Idle('test-hub'), write: () => noWrite('test-hub'),
      state: () => Float64Array.from(y), setState: yy => { y = Float64Array.from(yy) }, evaluate: (_, yy) => evaluate(yy), derivative: () => {}, values: { read },
      scan: t_s => {
        now_s = t_s
        for (const [tag, e] of elements) if (!e.shut && e.state.command === 'closed' && onOffClosed(e.valve, e.state, t_s)) { e.shut = true; note('valve', `${tag} shut`) }
        controllers?.forEach((c, k) => { scanController(loops[k]!, c, indication(loops[k]!.variableId), field.scanPeriod_s); outputs[k] = c.output })
        for (const p of points) {
          const change = evaluateAlarm(p.point, valueOf(p.limit), t_s)
          if (change === undefined) continue
          note(change.active && p.limit.trip !== undefined ? 'trip' : 'alarm', `${p.limit.id} ${change.active ? 'on' : 'off'}`)
          if (change.active) p.limit.trip?.(plant)
        }
      },
      truth: () => ({ pressures_Pa: {}, values: [], loops: [], alarms: [] }),
      portVolume: portId => ({ ...portStateOf('test-hub', portId, view!), portValve: { valveTag: hubValves.inlet, open: !shut(hubValves.inlet) } }),
      portDerivative: (_, yy, inflows, dy) => {
        if (yy !== y) evaluate(yy)
        const out = draws(yy)
        edge = options.line ? out : [feedFlow(), ...out]
        f2InventoryDerivative(inv, options.line ? [inflows.get('in')!, ...edge] : edge, dy)
        travels.forEach((v, k) => { dy[at[k]!] = chokeTravelDerivative(v, valveDemands(loops[k]!, outputs[k]!)[0]!.demand_fraction, yy[at[k]!]!) })
      },
      steady: plain({
        inventories: [inv], openings: loops.map((l, k) => ({ valveTag: tags[k]!, target: { kind: 'loop', loopTag: l.loopTag } })),
        openingResidual: r => { loops.forEach((l, k) => { r[k] = (read(l.variableId) - setPoints[k]!) / (l.setPointRangeHigh_si - l.setPointRangeLow_si) }) }, openingReads: loops.map(() => range(0, nc + 1)),
        openingGuess: () => Float64Array.from(controllers?.map(c => c.output) ?? outputs), applyOpenings: u => { outputs = Float64Array.from(u) },
        startGuess: (point, yy) => {
          const s = fieldStream('20VA005-gas', point), shell = (h: number) => compartmentVolume(g5, 'shell', h).volume_m3
          f2InventoryStart(inv, face5, { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K, feed_mol_per_mol: wellstream.moleFraction_mol_per_mol, liquids: { aqueous_m3: shell(setPoints[2]!), oil_m3: shell(setPoints[1]!) - shell(setPoints[2]!) } }, yy)
          guess = { pressure_Pa: s.pressure_Pa, temperature_K: s.temperature_K }
          evaluate(yy)
          // Each outlet at the opening that passes its hot-reference stream; the start's solve moves it.
          at.forEach((o, k) => { yy[o] = outputs[k] = openingRoot(h => { yy[o] = h; return -massOf(draws(yy)[k]!) - fieldStream(['20VA005-gas', '20VA005-condensate', '20VA005-aqueous'][k]!, point).massFlow_kg_per_s }, tags[k]!) })
        },
        rowOwner: r => (r <= nc ? `${slug}.${r < nc ? `N[${r}]` : 'U'}` : `${tags[at.indexOf(r)]}.h`), scale: () => inventoryScale(layout.size, travels),
        blocks: [[0, nc + 1, 0, layout.size], ...at.map(o => [o, o + 1, o, o + 1] as const)], ends: { in: [[0, nc + 1]] }, phaseState: () => phasesOf(view), endStops: yy => travelStops(tags, at, yy),
        started: () => { evaluate(y); controllers = loops.map((l, k) => startController(l, setPoints[k]!, outputs[k]!, indication(l.variableId))) },
        distances: () => points.map(({ limit }) => ({ ...limit, value: valueOf(limit) })),
        discrete: () => ({ state: String(events.length), moving: [...elements.values()].some(e => e.state.command === 'closed' && !e.shut) }),
        accepted: () => { check = directionOnlyUpdate(outlet.check!, check, view!.state.pressure_Pa, T.gasBackPressure_Pa) },
        keep: () => { const s = { y: Float64Array.from(y), view, guess, edge, outputs: Float64Array.from(outputs), check }; return () => { ({ y, view, guess, edge, outputs, check } = s) } },
      }),
    }
    const loopAt = (tag: string) => { const k = loops.findIndex(l => l.loopTag === tag); return { loop: loops[k]!, state: controllers![k]! } }
    return { platform, edge: () => edge, state: () => view!.state, read, elements, mode: (tag: string, mode: 'manual' | 'auto', output?: number) => { const { loop, state } = loopAt(tag); applyWrite(loop, state, { kind: 'mode', mode }, indication(loop.variableId)); if (output !== undefined) state.output = output }, travels: () => at.map(o => y[o]!) }
  })()

  // ---- the line ----
  const depth = (end: 'carl-gustaf' | 'silvia') => one(op01CMultiphasePipeline.get('rf1Profile') as ReadonlyArray<{ readonly z_m: number; readonly label: string }>, v => v.label === `${end}-riser-base`, end).z_m
  const top = (end: 'carl-gustaf' | 'silvia') => one(op01CMultiphasePipeline.get('rf1Profile') as ReadonlyArray<{ readonly z_m: number; readonly label: string }>, v => v.label === `${end}-riser-top`, end).z_m
  const parameters: LineParameters = {
    itemId: op01CMultiphasePipeline.get('pressureVolumeId'), routeLength_m: T.seabedLength_m, innerDiameter_m: op01CMultiphasePipeline.get('rf1InnerDiameter_m'), wallRoughness_m: op01CMultiphasePipeline.get('rf1WallRoughness_m'),
    overallHeatTransferCoefficient_W_per_m2_K: op01CMultiphasePipeline.get('rf1OverallHeatTransferCoefficient_W_per_m2_K'), seaTemperature_K: op01SiteSeabed.get('seabedTemperatureOperating_K'),
    fromEndWaterDepth_m: -depth('carl-gustaf'), toEndWaterDepth_m: -depth('carl-gustaf'), // a level seabed: over 750 m the real rise would be no seabed slope
    risers: [{ end: 'from', riserType: 'rigid-jacket', topsidesElevation_m: top('carl-gustaf') }, { end: 'to', riserType: 'rigid-jacket', topsidesElevation_m: top('silvia') }],
    spoolLength_m: { from: lineClosureInputs.topsidesSpool_m.carlGustaf, to: lineClosureInputs.topsidesSpool_m.silvia },
  }
  const line = options.line ? createLineF2({
    itemId: lineItem, from: { plantId: 'test-source', portId: 'out' }, to: { plantId: 'test-hub', portId: 'in' }, line: parameters,
    cells: { spoolCarlGustaf: 1, riserCarlGustaf: options.riserCells, seabed: options.seabedCells, riserSilvia: options.riserCells, spoolSilvia: 1 }, volumes: { from: manifold, to: slug }, segments: { from: 'cg-topsides', line: 'interfield-line', to: 'hub-inlet-train' },
  }, context) : undefined

  const points = options.limits.map(limit => ({ limit, point: { alarmId: limit.id, tag: limit.id, volumeId: slug, variableId: limit.variableId as VariableId, direction: limit.direction, limit: limit.limit, priority: 'test', active: false, since_s: undefined } satisfies AlarmPoint as AlarmPoint }))
  const field: ConnectedField = createConnectedField(line === undefined ? [hub.platform] : [source.platform, hub.platform], line === undefined ? [] : [line], {
    integrator: options.integrator({ ...newton, tolerance, ...(options.newtonFactor > 1 ? { strict: newton.tolerance } : {}) }), properties: { tableId: table.id, tableSha256: table.sha256, kset: 'table-per-state' }, pointId, goOnWithWarnings: options.warn === true, start: { ...start, tolerance, ...T.start },
  })
  const states = () => [...(line === undefined ? [] : [source.state()]), hub.state()]
  const M = molarMassesAtPin(), linkMass = (k: 0 | 1) => massOf(line!.steady.balance().flows[k]!.flow) // the end links', as the last derivative has them
  const lineMass = () => { const y = line!.state(); return line!.steady.inventories!.reduce((s, inv) => s + M.reduce((m, Mi, i) => m + Mi * y[inv.offset + i]!, 0), 0) }
  const plant: SmallPlant = {
    field, events, note,
    feed: (s, of = 'well') => { share = s; kind = of; note('command', `feed ${s}${of === 'well' ? '' : of === 'dry' ? ' (dry gas)' : ' (condensate)'}`) },
    vent: travel => { ventTravel = travel; note('command', `vent ${travel}`) },
    blowdown: travel => { blowTravel = travel; note('command', `blowdown valve ${travel}`) },
    close: tag => { const e = hub.elements.get(tag)!; if (e.state.command === 'closed') return; e.state = onOffCommand(e.valve, e.state, 'de-energise', now_s); note('command', `close ${tag}`) },
    open: tag => { const e = hub.elements.get(tag)!; e.state = { travelAtCommand: 1, command: 'open', at_s: now_s }; e.shut = false; note('command', `open ${tag}`) },
    inletChoke: demand => { line!.steady.applyOpenings(Float64Array.of(demand)); note('command', `20HV5001 demand ${demand}`) },
    manual: (tag, output) => { hub.mode(tag, 'manual', output); note('command', `${tag} manual${output === undefined ? '' : ` at ${output}`}`) },
    auto: tag => { hub.mode(tag, 'auto'); note('command', `${tag} auto`) },
    edge: () => {
      const flows = [...(line === undefined ? [] : source.edge()), ...hub.edge()], mol = new Float64Array(nc)
      for (const f of flows) for (let i = 0; i < nc; i++) mol[i]! += f.component_mol_per_s[i]!
      return { mol_per_s: mol, W: flows.reduce((s, f) => s + f.enthalpy_W, 0) + (line?.steady.balance().heats ?? []).reduce((s, h) => s + h.W, 0) }
    },
    contents: y => {
      const mol = new Float64Array(nc)
      let J = 0
      for (const s of field.system.substances ?? []) { for (let i = 0; i < nc; i++) mol[i]! += y[s.at + i]!; J += y[s.at + nc]! }
      return { mol, J }
    },
    heatCapacity_J_per_K: () => states().reduce((s, state, k) => s + heatCapacityFlow(k === 0 && line !== undefined ? faceM : face5, state, state.phases.reduce((m, p) => m + p.moles * p.molarMass_kg_per_mol, 0)), 0),
    read: () => {
      const v = hub.state(), truth = line?.truth(), cells = truth?.cells ?? []
      return {
        ...(line === undefined ? {} : { sourcePressure_bar: source.state().pressure_Pa / 1e5, sourceGas: source.state().gasVolumeFraction, lineInPressure_bar: cells[0]!.pressure_Pa / 1e5, lineOutPressure_bar: cells.at(-1)!.pressure_Pa / 1e5, lineLiquidMax: Math.max(...cells.map(c => 1 - c.gasVolumeFraction)), lineLiquidMin: Math.min(...cells.map(c => 1 - c.gasVolumeFraction)), flowIn_kg_per_s: linkMass(0), flowOut_kg_per_s: linkMass(1), firstFace_kg_per_s: truth!.faces[0]!.massFlow_kg_per_s, lastFace_kg_per_s: truth!.faces.at(-1)!.massFlow_kg_per_s, lineMass_kg: lineMass() }), // xbuild:literal Pa per bar
        hubPressure_bar: v.pressure_Pa / 1e5, hubTemperature_K: v.temperature_K, hubLevel_m: hub.read(`level.${slug}`), hubInterface_m: hub.read(`interfaceLevel.${slug}`), // xbuild:literal Pa per bar
      }
    },
  }
  return plant
}
