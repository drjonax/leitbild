// The whole connected field at rf1 with its operator's side (testing only): every alarm, trip and valve movement in order,
// the balance of each substance and of energy over the run, and every scan's readings, so that runs with other numerical
// settings can be compared. A long run goes in parts: `--save` writes the end, `--from` goes on there.
// Usage (from apps/world): bun run src/packs/petroleum/tools/field-run.ts --until <s> [--arming rc14|healthy]
//   [--settings <name or values>] [--from <file>] [--save <file>] [--out <json>] [--trace <csv>] [--act <t>:<tag>:<what>:<value>,…]
//   [--separation simple|detailed]: Silvia's separation as joined parts, with 20VA002 in that version; [--blowdown simple] beside it: the sections empty through their holes. `what`: set-point, stop, press (a button), surge (RC-03's),
//   or a fault (drift, frozen, stuck, no-signal).
import { readFileSync, writeFileSync } from 'node:fs'
import { cpuUsage } from 'node:process'
import { deserialize, serialize } from 'node:v8'
import { rc14Arming } from '../kernel/case/rc14.ts'
import { connectedFieldAt, useF2Settings } from '../kernel/case/rc47.ts'
import { f2AlarmIds } from '../kernel/logic/alarm-list.ts'
import { healthyArming } from '../kernel/logic/safety-node.ts'
import type { SavedField } from '../kernel/network/field.ts'
import { rc03SurgeOn } from './separation-run.ts'
import type { SilviaPartsPlatform } from '../kernel/network/subsystem-f2-silvia-parts.ts'
import { components, massOf } from '../kernel/network/subsystem-f2.ts'
import { molarMassesAtPin } from '../kernel/properties/molar-mass.ts'
import { ValidityEvent } from '../kernel/properties/validity.ts'
import { UnsupportedError } from '../kernel/unsupported.ts'
import { compileRc47, rc47ScenarioPath } from './run-case-rc47.ts'
import { f2SettingsOf } from './trial-settings.ts'

interface Entry { readonly t_s: number; readonly kind: 'alarm' | 'shutdown' | 'valve' | 'command'; readonly what: string }
interface Kept { readonly field: SavedField; readonly entries: Entry[]; readonly mol0: Float64Array; readonly J0: number; readonly mol: Float64Array; readonly J: number; readonly in_mol: Float64Array; readonly in_J: number; readonly ends: ReadonlyArray<readonly [string, string]>; readonly latched: ReadonlyArray<string>; readonly cpu_s: number; readonly lineIn?: number[]; readonly lineAt?: Array<{ readonly t_s: number; readonly in_kg_per_s: number; readonly out_kg_per_s: number }> }

const arg = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1] }
const cpu = () => { const { user, system } = cpuUsage(); return (user + system) / 1e6 } // xbuild:literal µs per s
const until_s = Number(arg('until')), settings = f2SettingsOf(arg('settings') ?? 'simplified')
if (!(until_s > 0)) throw new Error('--until <s> is required')
useF2Settings(settings)
const mpSeparator = arg('separation'), separation = mpSeparator === 'simple' || mpSeparator === 'detailed' ? { mpSeparator, ...(arg('blowdown') === 'simple' ? { blowdown: 'simple' } as const : {}) } as const : undefined
const input = await compileRc47(JSON.parse(readFileSync(rc47ScenarioPath, 'utf8')))
const { field } = connectedFieldAt({ ...input, alarmIds: f2AlarmIds(separation !== undefined), pointId: 'rf1' }, { connections: input.connections, mpPressureHeld: true, separation })
field.arm(arg('arming') === 'rc14' ? rc14Arming() : healthyArming())
const from = arg('from'), kept = from === undefined ? undefined : deserialize(readFileSync(from)) as Kept
if (kept !== undefined) field.loadState(kept.field)

const nc = components().length, M = molarMassesAtPin(), entries: Entry[] = kept?.entries ?? []
const contents = (y: Float64Array) => {
  const mol = new Float64Array(nc)
  let J = 0
  for (const s of field.system.substances ?? []) { for (let i = 0; i < nc; i++) mol[i]! += y[s.at + i]!; J += y[s.at + nc]! }
  return { mol, J }
}
const start = contents(field.system.state()), mol0 = kept?.mol0 ?? start.mol, J0 = kept?.J0 ?? start.J
let now = { mol: kept?.mol ?? new Float64Array(nc), J: kept?.J ?? 0 }, before = now, in_mol = kept?.in_mol ?? new Float64Array(nc), in_J = kept?.in_J ?? 0
let rate = { mol: new Float64Array(nc), J: 0 }, gross = { mol: new Float64Array(nc), J: 0 }, t = field.time_s(), t0 = t, inScan = 0
const pipeline = input.connections.find(c => c.connectionKind === 'multiphase-pipeline')!.itemId
const lineFlows = () => field.parts.find(p => p.id === pipeline)!.steady.balance().flows.map(f => massOf(f.flow)) // the end links', in and out, as the last derivative has them
const lineIn = kept?.lineIn ?? [0, 0], lineAt: Array<{ readonly t_s: number; readonly in_kg_per_s: number; readonly out_kg_per_s: number }> = kept?.lineAt ?? []
const ends = new Map(kept?.ends ?? []), latched = new Set(kept?.latched ?? []), traced: string[] = []
/** With the blowdown on: every ten seconds each open blowdown valve, what it empties, and that volume's pressure. */
const emptied: Array<{ readonly t_s: number; readonly of: ReadonlyArray<{ readonly valve: string; readonly volume: string; readonly pressure_Pa: number; readonly flow_kg_per_s: number; readonly temperatures_K: ReadonlyArray<unknown> }> }> = []
const note = (t_s: number, kind: Entry['kind'], what: string) => { entries.push({ t_s: Number(t_s.toFixed(1)), kind, what }) } // xbuild:literal the scan grid
field.subscribe(e => { if (e.kind === 'alarm') note(e.transition.at_s, 'alarm', `${e.transition.alarmId} ${e.transition.change}`) })
const look = (t_s: number) => {
  for (const part of field.subsystems) {
    const truth = part.truth()
    for (const s of truth.shutdowns ?? []) if (!latched.has(s.tag)) { latched.add(s.tag); note(t_s, 'shutdown', `${s.tag} latched, first ${s.firstOut.join(' ')}`) }
    for (const v of truth.valves ?? []) {
      const at = v.travel_fraction <= 0 ? 'shut' : v.travel_fraction >= 1 ? 'open' : 'between', was = ends.get(v.tag)
      if (was !== undefined && was !== at) note(t_s, 'valve', `${v.tag} ${at === 'between' ? `leaves ${was}` : at}`)
      ends.set(v.tag, at)
    }
  }
}
const cellPrefix = field.connection(pipeline).cells[0]!.cellId.replace(/[^.]*$/, '')
const lineMass = () => { const y = field.system.state(); return (field.system.substances ?? []).filter(v => v.volumeId.startsWith(cellPrefix)).reduce((s, v) => s + M.reduce((m, Mi, i) => m + Mi * y[v.at + i]!, 0), 0) }
const lineStart_kg = lineMass()
look(t)
// What crossed the edge, by the integrator's own formulas (BDF1 first in a scan or alone over a long step, then BDF2).
field.watch({
  accepted: t_s => {
    const h = t_s - t, last = now, all = field.parts.map(p => p.steady.crossing!()), next = new Float64Array(nc)
    rate = { mol: new Float64Array(nc), J: 0 }; gross = { mol: new Float64Array(nc), J: 0 }; t0 = t
    for (const { flows, heat_W } of all) {
      rate.J += heat_W; gross.J += Math.abs(heat_W)
      for (const f of flows) { rate.J += f.enthalpy_W; gross.J += Math.abs(f.enthalpy_W); for (let i = 0; i < nc; i++) { rate.mol[i]! += f.component_mol_per_s[i]!; gross.mol[i]! += Math.max(0, f.component_mol_per_s[i]!) } }
    }
    const step = (a: number, b: number, q: number) => (inScan === 0 ? a + h * q : (4 * a - b + 2 * h * q) / 3) // xbuild:literal BDF2
    for (let i = 0; i < nc; i++) next[i] = step(now.mol[i]!, before.mol[i]!, rate.mol[i]!)
    now = { mol: next, J: step(now.J, before.J, rate.J) }; before = last; t = t_s; inScan++
    in_mol = in_mol.map((v, i) => v + h * gross.mol[i]!); in_J += h * gross.J
  },
  scan: t_s => {
    inScan = 0; t = t_s
    look(t_s)
    const [into, out] = lineFlows() as [number, number]
    lineIn[0]! += field.scanPeriod_s * into; lineIn[1]! += field.scanPeriod_s * out
    if (Math.abs(t_s - Math.round(t_s)) < 1e-6) lineAt.push({ t_s: Math.round(t_s), in_kg_per_s: into, out_kg_per_s: out }) // xbuild:literal each second
    if (separation?.blowdown !== undefined && Math.abs(t_s / 10 - Math.round(t_s / 10)) < 1e-6) { // xbuild:literal every ten seconds
      const { values = [], valves = [], pressures_Pa } = field.subsystems.find(p => p.process === 'silvia-hub-f2')!.truth()
      const open = valves.filter(v => v.empties !== undefined)
      if (open.length > 0) emptied.push({ t_s: Math.round(t_s), of: open.map(v => ({ valve: v.tag, volume: v.empties!, pressure_Pa: pressures_Pa[v.empties!]!, flow_kg_per_s: v.flow_kg_per_s!, temperatures_K: values.filter(x => /^(wallT|t)emperature\./.test(x.variableId) && x.variableId.endsWith(`.${v.empties}`)).map(x => x.value) })) })
    }
    if (arg('trace') === undefined) return
    const s = field.subsystems.map(p => p.truth()), row: Record<string, number> = { t_s }
    for (const { pressures_Pa, loops, valves } of s) {
      for (const [k, v] of Object.entries(pressures_Pa)) row[k] = v
      for (const l of loops) row[`${l.loopTag}.output`] = l.output_fraction ?? Number.NaN
      for (const v of valves ?? []) row[v.tag] = v.travel_fraction
    }
    for (const p of field.subsystems) if (p.process === 'silvia-hub-f2') row['level'] = p.values.read('level.OP01.S.20VA005')
    row['13PT0011'] = field.connection(pipeline).cells[0]!.pressure_Pa
    if (traced.length === 0) traced.push(Object.keys(row).join())
    traced.push(Object.values(row).join())
  },
  cut: t_s => {
    const h = t_s - t0
    now = { mol: before.mol.map((v, i) => v + h * rate.mol[i]!), J: before.J + h * rate.J }
    in_mol = in_mol.map((v, i) => v - (t - t_s) * gross.mol[i]!); in_J -= (t - t_s) * gross.J
    t = t_s
  },
})

const acts = arg('act')?.split(',').map(a => a.split(':')) ?? [], from_s = field.time_s(), cpu0 = cpu()
const parts = (field.subsystems.find(p => p.process === 'silvia-hub-f2') as Partial<SilviaPartsPlatform>).separation?.parts
/** What stands in the vessels, and what all parts hold together: the received less the given counted, constant but for what the slug catcher hands over. */
const held = () => ({ vessels_kg: Object.values(parts!.save()).flat().filter(v => /Mass\.(OP01\.S\.)?20VA/.test(v.variableId)).reduce((s, v) => s + Number(v.value), 0), all_kg: parts!.mass_kg() }), held0 = parts === undefined ? undefined : held()
let stop: string | undefined
const reports: Array<ReturnType<typeof field.advance>> = []
for (const act of acts) {
  const [at, tag, what, value] = act as [string, string, string, string | undefined], part = field.subsystems.find(p => p.process === 'silvia-hub-f2')!
  while (field.time_s() < Number(at) - 1e-6) reports.push(field.advance(Math.min(Number(at), field.time_s() + 60))) // xbuild:literal tool: a report a minute
  if (what === 'surge') { const silvia = part as SilviaPartsPlatform; silvia.separation.surge(rc03SurgeOn(silvia.separation.reference, field.time_s()).at); note(field.time_s(), 'command', "RC-03's surge"); continue }
  const done = what === 'set-point' ? part.write(tag, { kind: 'set-point', value: Number(value) }) : what === 'stop' ? part.write(tag, { kind: 'drive', running: false }) : what === 'press' ? part.write(tag, { kind: 'press' }) : part.fault!({ tag, fault: what as 'drift', ...(value === undefined ? {} : { size: Number(value) }) })
  note(field.time_s(), 'command', `${tag} ${what} ${value ?? ''} ${done.ok ? 'taken' : done.message}`)
}
try { while (field.time_s() < until_s - 1e-6) reports.push(field.advance(Math.min(until_s, (Math.floor(field.time_s() / 60 + 1e-9) + 1) * 60))) } // xbuild:literal tool: a report a minute
catch (error) { if (!(error instanceof ValidityEvent || error instanceof UnsupportedError)) throw error; stop = `${field.time_s().toFixed(1)} s: ${error.message}` } // xbuild:literal digits shown
const cpu_s = cpu() - cpu0 + (kept?.cpu_s ?? 0), end = contents(field.system.state()), names = components()
const substances = names.map((name, i) => ({ name, content_mol: mol0[i]!, in_mol: in_mol[i]!, error_mol: end.mol[i]! - mol0[i]! - now.mol[i]! }))
const kg = (f: (i: number) => number) => names.reduce((s, _, i) => s + f(i) * M[i]!, 0)
const longSteps = reports.reduce((a, r) => { const l = (r as unknown as { diagnostics: { longSteps?: Record<string, number> } }).diagnostics.longSteps ?? {}; for (const [k, v] of Object.entries(l)) a[k] = (a[k] ?? 0) + v; return a }, {} as Record<string, number>)
const result = {
  settings, from_s, to_s: field.time_s(), stop, cpu_s, partCpu_s: cpu() - cpu0, longSteps, entries, ...(emptied.length === 0 ? {} : { emptied }), line: { mass_kg: lineMass(), start_kg: lineStart_kg, in_kg: lineIn[0], out_kg: lineIn[1], each: lineAt }, warnings: field.warnings(),
  balance: {
    content_kg: kg(i => mol0[i]!), end_kg: kg(i => end.mol[i]!), in_kg: kg(i => in_mol[i]!), net_kg: kg(i => now.mol[i]!), error_kg: kg(i => end.mol[i]! - mol0[i]! - now.mol[i]!),
    content_J: J0, end_J: end.J, gross_J: in_J, net_J: now.J, error_J: end.J - J0 - now.J, substances,
  },
}
if (arg('out') !== undefined) writeFileSync(arg('out')!, JSON.stringify(result, undefined, 1))
if (arg('trace') !== undefined) writeFileSync(arg('trace')!, `${traced.join('\n')}\n`)
if (arg('save') !== undefined) writeFileSync(arg('save')!, serialize({ field: field.saveState(), entries, mol0, J0, mol: now.mol, J: now.J, in_mol, in_J, ends: [...ends], latched: [...latched], cpu_s, lineIn, lineAt } satisfies Kept))
console.log(`${from_s} to ${field.time_s().toFixed(1)} s in ${(cpu() - cpu0).toFixed(1)} s${stop === undefined ? '' : `; STOPPED ${stop}`}; long steps ${JSON.stringify(longSteps)}`) // xbuild:literal digits shown
console.log(`mass error ${result.balance.error_kg.toExponential(2)} kg of ${result.balance.content_kg.toFixed(0)} kg; energy error ${result.balance.error_J.toExponential(2)} J`) // xbuild:literal digits shown
if (held0 !== undefined) { const end = held(); console.log(`the parts: mass error ${(Math.abs(end.all_kg - held0.all_kg) / held0.vessels_kg).toExponential(2)} of ${held0.vessels_kg.toFixed(0)} kg in the vessels; heat not measured (held temperatures)`) } // xbuild:literal digits shown
for (const w of field.warnings()) console.log(`${w.t_s.toFixed(1).padStart(8)} s  warning   ${w.reasonId} at ${w.place ?? w.volumeId}, ${w.subject}, to ${w.last_s.toFixed(1)} s: ${w.message}`) // xbuild:literal report width
for (const e of entries) console.log(`${e.t_s.toFixed(1).padStart(8)} s  ${e.kind.padEnd(8)}  ${e.what}`) // xbuild:literal report width
