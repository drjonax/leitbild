// The simple blowdown against the page's own figures: each section alone, shut in at t = 0 with its hole fully open, at
// Silvia's plateau, as the receipts behind op01-s-relief-blowdown#segmentResults ran it. Prints a table; a trial, never "passed".
// Usage (from apps/world): bun run src/packs/petroleum/tools/blowdown-run.ts [--until <s>] [--opening <s>] [--from set] [--curves <json>]
//   `--opening`: the hole opens in a straight line over that time. `--from set`: from the relief setting of the section's own stack, as the holes are chosen. `--curves`: each section's pressure by time, to a file.
import { writeFileSync } from 'node:fs'
import { op01SReliefBlowdown } from '../blocks/op01-s-relief-blowdown.ts'
import { op01SReliefS5 } from '../blocks/op01-s-relief-s5.ts'
import { op01SEsdSegments } from '../blocks/op01-s-esd-segments.ts'
import { op01SEsdSegmentsS5 } from '../blocks/op01-s-esd-segments-s5.ts'
import { joinParts } from '../kernel/network/silvia/part.ts'
import { separationReference } from '../kernel/network/silvia/reference.ts'
import { separationParts } from '../kernel/network/silvia/separation.ts'
import { referenceValue } from '../kernel/network/subsystem-f2-silvia-held.ts'
import { loadPropertyTableS2 } from '../kernel/properties/table-s2/adapter.ts'

export interface SectionRun { readonly valveTag: string; readonly volumeId: string; readonly start_Pa: number; readonly peak_kg_per_s: number; readonly toTarget_s: number | undefined; readonly leastGas_K: number | undefined; readonly leastWall_K: number | undefined; readonly curve: ReadonlyArray<readonly [t_s: number, pressure_Pa: number]>; readonly massError: number }
/** Every section emptied side by side for `until_s`: each stands alone, since every other valve is shut and the back pressure is held. */
// spec: systems/relief-and-flare/relief-and-blowdown.md#verification-cases
export const emptySections = (until_s: number, opening_s = 0, fromSetting = false, step_s = 0.1): ReadonlyArray<SectionRun> => { // xbuild:literal the scan period
  const table = loadPropertyTableS2(), reference = separationReference({ fieldLifePoint: 'plateau' }, table), none = { gas: 0, oil: 0, water: 0 }
  const { parts, sections } = separationParts(reference, { mpSeparator: 'simple', blowdown: 'simple' }, table, { wells: () => none, hub: () => none, demand_fraction: 1 })
  let t_s = 0
  const joined = joinParts(parts, { has: () => true, read: id => (sections.some(s => id === `travel.${s.valveTag}`) ? (opening_s === 0 ? 1 : Math.min(t_s / opening_s, 1)) : 0) })
  if (fromSetting) {
    const rows = [...op01SEsdSegments.get('segments'), ...op01SEsdSegmentsS5.get('segments')].flatMap(s => ('blowdownSections' in s ? s.blowdownSections : []) as ReadonlyArray<{ readonly blowdownValveTag: string; readonly pressureVolumeIds: ReadonlyArray<string> }>)
    const up = new Map(sections.map(s => [`gasMass.${s.volumeId}`, referenceValue(`op01-design-basis#pressureStacks[volumeId=${rows.find(r => r.blowdownValveTag === s.valveTag)!.pressureVolumeIds[0]}].psvSetPressure_Pa`) / joined.read(`pressure.${s.volumeId}`)]))
    joined.load(Object.fromEntries(Object.entries(joined.save()).map(([id, saved]) => [id, saved.map(v => (up.has(v.variableId) ? { ...v, value: Number(v.value) * up.get(v.variableId)! } : v))])), () => {})
  }
  const target_Pa = op01SReliefBlowdown.get('blowdownTargetPressure_Pa'), start_kg = joined.mass_kg(), n = joined.size
  const seen = sections.map(s => ({ ...s, start_Pa: joined.read(`pressure.${s.volumeId}`), peak: 0, reached: undefined as number | undefined, gas_K: Infinity, wall_K: Infinity, curve: [[0, joined.read(`pressure.${s.volumeId}`)]] as Array<[number, number]> }))
  const slope = (y: Float64Array) => { const dy = new Float64Array(n); joined.derivative(y, dy); return dy }
  for (let k = 1; k <= Math.round(until_s / step_s); k++) {
    const y = joined.state(), at = (d: Float64Array, h: number) => y.map((v, i) => v + h * d[i]!), k1 = slope(y)
    for (const s of seen) s.peak = Math.max(s.peak, joined.read(`flow.${s.valveTag}`))
    const k2 = slope(at(k1, step_s / 2)), k3 = slope(at(k2, step_s / 2)), k4 = slope(at(k3, step_s)) // xbuild:literal RK4
    joined.setState(y.map((v, i) => v + step_s / 6 * (k1[i]! + 2 * (k2[i]! + k3[i]!) + k4[i]!))) // xbuild:literal RK4
    t_s = k * step_s
    for (const s of seen) {
      const p = joined.read(`pressure.${s.volumeId}`)
      if (p <= target_Pa) s.reached ??= s.start_Pa <= target_Pa ? 0 : t_s
      if (joined.has(`temperature.${s.volumeId}`)) { s.gas_K = Math.min(s.gas_K, joined.read(`temperature.${s.volumeId}`)); s.wall_K = Math.min(s.wall_K, joined.read(`wallTemperature.${s.volumeId}`)) }
      if (k % 10 === 0) s.curve.push([t_s, p]) // xbuild:literal a point a second
    }
  }
  const massError = Math.abs(joined.mass_kg() - start_kg) / start_kg, known = (T: number) => (Number.isFinite(T) ? T : undefined)
  return seen.map(({ valveTag, volumeId, start_Pa, peak, reached, gas_K, wall_K, curve }) => ({ valveTag, volumeId, start_Pa, peak_kg_per_s: peak, toTarget_s: reached, leastGas_K: known(gas_K), leastWall_K: known(wall_K), curve, massError }))
}

if (import.meta.main) {
  const arg = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1] }
  const runs = emptySections(Number(arg('until') ?? op01SReliefBlowdown.get('blowdownTargetTime_s')), Number(arg('opening') ?? 0), arg('from') === 'set')
  type Row = { readonly valveTag: string; readonly timeToTargetPressure_s: number; readonly peakReleaseRate_kg_per_s: number }
  const holes = op01SReliefBlowdown.get('blowdownOrifices'), page = [...op01SReliefBlowdown.get('segmentResults').map(r => ({ ...r, valveTag: holes.find(o => o.sectionId === r.sectionId)!.valveTag })), ...op01SReliefS5.get('inletBlowdown')] as unknown as ReadonlyArray<Row>
  const off = (a: number, b: number) => (b === 0 ? '' : `${((a / b - 1) * 100).toFixed(1)} %`) // xbuild:literal per cent
  console.log('valve | volume | start kPa | to 690 kPa g, s: here, page, diff | peak kg/s: here, page, diff | coldest gas, wall K')
  for (const r of runs) {
    const at = page.find(p => p.valveTag === r.valveTag)!
    console.log([r.valveTag, r.volumeId, (r.start_Pa / 1000).toFixed(0), `${r.toTarget_s?.toFixed(1) ?? 'not reached'}, ${at.timeToTargetPressure_s}, ${r.toTarget_s === undefined ? '' : off(r.toTarget_s, at.timeToTargetPressure_s)}`, `${r.peak_kg_per_s.toFixed(4)}, ${at.peakReleaseRate_kg_per_s}, ${off(r.peak_kg_per_s, at.peakReleaseRate_kg_per_s)}`, `${r.leastGas_K?.toFixed(1) ?? 'not calculated'}, ${r.leastWall_K?.toFixed(1) ?? 'not calculated'}`].join(' | ')) // xbuild:literal report digits
  }
  console.log(`mass error ${runs[0]!.massError.toExponential(1)}`)
  if (arg('curves') !== undefined) writeFileSync(arg('curves')!, JSON.stringify(Object.fromEntries(runs.map(r => [r.valveTag, r.curve]))))
}
