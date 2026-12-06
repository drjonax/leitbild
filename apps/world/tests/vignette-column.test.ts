import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SimulationRunId } from '../src/core/model/ids.ts'
import type { Observable, Observation } from '../src/core/observation/model.ts'
import type { SeriesPoint, VignetteSample, VignetteValue, VignetteView } from '../src/features/displays/compose/model.ts'
import { nameFloor, nameThatFits, partsThatFit, wholeWordsThatFit } from '../src/ui/embed/vignette/fit-words.ts'
import { qualifiedLabel } from '../src/features/displays/compose/declared.ts'
import { keptAfter, shownSeries, unkept } from '../src/ui/embed/vignette/kept-series.ts'
import { marginOf, slopePerMinute, tendencyOf } from '../src/ui/embed/vignette/margin.ts'
import { rateNow, rateText } from '../src/ui/embed/vignette/trend.ts'
import { SPARK_WINDOW_MS, sparkline } from '../src/ui/sparkline.ts'
import { keptRows, marginLines, ownLabel, spanBar, valueRows } from '../src/ui/embed/vignette/value-rows.ts'
import { createVignetteSession, keptSample, type VignetteSnapshot } from '../src/ui/embed/vignette/vignette-client.ts'
import { encodeSample } from '../src/features/displays/compose/wire.ts'
import { valueLook } from '../src/ui/embed/vignette/readout.ts'
import { recordingSeriesIdFor, type ObjectId } from '../src/core/model/index.ts'
import { compileProcessPlant, createPwrReferencePlantDefinition } from '../src/packs/process-plant/index.ts'
import { plantDeclaration } from '../src/packs/process-plant/observation/declarations.ts'
import { recordedPlantVariables } from '../src/packs/process-plant/recording.ts'
import { lineStateSignals } from '../src/packs/process-plant/observation/line-state.ts'

// The window's column (plan v5 W4.2, W8.5; owner finding 1; #47, #48): each
// lead row its short label, value and unit, its 10-min sparkline (the
// registered shape, D-C), its rate where the 30 s and 2 min slopes agree and,
// near or past a limit in force, a margin line. The sparkline geometry is
// OLD's composed-display-sparkline test re-expressed (plan §5.6) for the one
// geometry the vignette and the Plant's cards share.

const now = 1_000_000_000
const windowMs = SPARK_WINDOW_MS
const start = now - windowMs
const size = { width: 56, height: 20 }
const HOLD = 90_000
const every = (stepMs: number, from: number, to: number, value: (t: number) => number): ReadonlyArray<SeriesPoint> =>
  Array.from({ length: Math.floor((to - from) / stepMs) + 1 }, (_, index) => from + index * stepMs).map(t => ({ t, v: value(t) }))
/** The y of every vertex of a path. */
const ys = (path: string): ReadonlyArray<number> => [...path.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(match => Number(match[1]))

type Threshold = Observable['thresholds'][number]
// The pressurizer's pressure limits as the reference PWR declares them: an alarm with no condition, a trip at power only, a control set point.
const pressure: Array<Threshold> = [
  { id: 'trip-low', direction: 'low', value: 13.8, order: 2, effect: 'trip', priority: 'alarm', consequence: 'RX TRIP', when: 'Power operation' },
  { id: 'alarm-low', direction: 'low', value: 14.8, order: 1, effect: 'alarm', priority: 'warning', consequence: 'ALM' },
  { id: 'spray', direction: 'high', value: 15.65, order: 1, effect: 'control', priority: 'notice', consequence: 'CTL' },
  { id: 'alarm-high', direction: 'high', value: 16, order: 1, effect: 'alarm', priority: 'warning', consequence: 'ALM' },
]
const mpa = { unit: 'MPa', quantity: 'pressure' as const }

describe('the registered sparkline (OLD composed-display-sparkline, re-expressed)', () => {
  test('draws only what is recorded in the window: a gap stays a gap, older values neither draw nor scale', () => {
    const line = sparkline([
      // Its hold ends before the window opens.
      { t: start - 120_000, v: 20 },
      { t: start + 50_000, v: 15.6 },
      { t: start + 100_000, v: 15.6 },
      // Over three minutes with nothing recorded, then a value re-recorded each minute.
      ...every(60_000, start + 300_000, now - 60_000, () => 15.4),
      { t: now, v: 15.45 },
    ], now, windowMs, size, HOLD)!
    expect(line.range).toEqual({ min: 15.4, max: 15.6 })
    expect(line.path.match(/M/g)).toHaveLength(2)
    expect(line.broken).toBe(true)
    expect(line.path.startsWith(`M${((50_000 / windowMs) * (size.width - 4)).toFixed(1)} `)).toBe(true)
    expect(line.end?.x).toBe(size.width - 4)
  })

  test('a value held from before the window draws from its start; a line whose last value no longer holds has no end; nothing recorded, no line', () => {
    const held = sparkline([{ t: start - 60_000, v: 3400 }, { t: start + 60_000, v: 3400 }], now, windowMs, size, HOLD)!
    expect(held.path.startsWith('M0.0 ')).toBe(true)
    expect(held.end).toBeNull()
    expect(sparkline([], now, windowMs, size, HOLD)).toBeNull()
  })

  test('a steady value is a flat line in the middle, a small wobble stays small, a ramp fills the height', () => {
    const flat = sparkline(every(60_000, start, now, () => 15.5), now, windowMs, size, HOLD)!
    expect(new Set(ys(flat.path))).toEqual(new Set([size.height / 2]))
    expect([flat.path.match(/M/g)?.length, flat.broken]).toEqual([1, false])
    const wobble = ys(sparkline(every(1_000, now - 60_000, now, t => ((t / 1_000) % 2 === 0 ? 15.5 : 15.52)), now, windowMs, size, HOLD)!.path)
    expect(Math.max(...wobble) - Math.min(...wobble)).toBeLessThan(1)
    const ramp = sparkline(every(10_000, start, now, t => 3400 - (200 * (t - start)) / windowMs), now, windowMs, size, HOLD)!
    expect(ys(ramp.path)[0]).toBeLessThan(5)
    expect(ramp.end!.y).toBeGreaterThan(size.height - 5)
  })

  test('a reading gone silent (outside its validity) holds no further than when it went silent', () => {
    const line = sparkline(every(10_000, start, now - 120_000, () => 5), now, windowMs, size, HOLD, now - 110_000)!
    expect(line.end).toBeNull()
    expect(Math.max(...[...line.path.matchAll(/L([\d.]+) /g)].map(match => Number(match[1])))).toBeLessThan(((windowMs - 100_000) / windowMs) * (size.width - 4))
  })

  test('a scale over values whose share underflows still has height, and no reading is NaN', () => {
    const output = sparkline([{ t: now - 300_000, v: 1e-320 }, { t: now - 200_000, v: Number.NaN }, { t: now - 100_000, v: 5e-324 }], now, windowMs, size, HOLD)!
    expect(output.path).not.toContain('NaN')
    expect(output.end === null || Number.isFinite(output.end.y)).toBe(true)
  })
})

describe('rate and margin (#47, #48)', () => {
  // Falling 0.3 MPa/min for three minutes, recorded each second, as exception recording stores a moving value.
  const falling = every(1_000, now - 180_000, now, t => 15.4 - (0.3 * (t - (now - 180_000))) / 60_000)

  test('slopes read the record as held: a steady value recorded only by its 30 s heartbeat is steady, not unknown', () => {
    const steady = [{ t: now - 200_000, v: 15.5 }, { t: now - 170_000, v: 15.5 }, { t: now - 140_000, v: 15.5 }, { t: now - 110_000, v: 15.5 }, { t: now - 80_000, v: 15.5 }, { t: now - 50_000, v: 15.5 }, { t: now - 20_000, v: 15.5 }]
    expect(slopePerMinute(steady, now, 30_000, HOLD)).toBe(0)
    expect(slopePerMinute(steady, now, 120_000, HOLD)).toBe(0)
    // A record shorter than most of the window gives no slope.
    expect(slopePerMinute([{ t: now - 40_000, v: 1 }, { t: now, v: 2 }], now, 120_000, HOLD)).toBeNull()
    expect(slopePerMinute(falling, now, 30_000, HOLD)).toBeCloseTo(-0.3, 2)
  })

  test('a row states the trends\' rate (trend.ts rateNow): only where the 30 s and the 2 min changes agree, at the value\'s decimals', () => {
    const rate = (points: ReadonlyArray<SeriesPoint>) => tendencyOf(points, now, HOLD, 0.01).rate
    expect(rateText(rate(falling)!, 'MPa', 'pressure')).toBe('▼ 0.30/min')
    expect(rate(falling)).toBe(rateNow({ points: falling, holdMs: HOLD }, now, 0.01))
    // Just turned: 2 min falling, the last 30 s rising.
    const turned = [...every(1_000, now - 180_000, now - 30_000, t => 15.4 - (0.3 * (t - (now - 180_000))) / 60_000), ...every(1_000, now - 29_000, now, t => 14.65 + (0.2 * (t - (now - 30_000))) / 60_000)]
    expect(rate(turned)).toBeNull()
    // Too steady to read at its decimals.
    expect(rate(every(1_000, now - 180_000, now, () => 15.5))).toBeNull()
    // Two minutes not yet recorded (a Run 90 s old): no rate.
    expect(rate(every(1_000, now - 60_000, now, t => 15 - (t - now) / 60_000))).toBeNull()
  })

  test('the margin test: approaching a limit in force, how far, what it does, which way, and the time only where the trend is established', () => {
    // 15.46 MPa falling 0.3 MPa/min: 0.66 above LO 14.80 MPa · ALM, about 2 min off.
    const value = falling.at(-1)!.v + 0.96
    const shifted = falling.map(point => ({ t: point.t, v: point.v + 0.96 }))
    const margin = marginOf(value, pressure, undefined, tendencyOf(shifted, now, HOLD, 0.01), mpa)!
    expect(margin.text).toBe('0.66 above LO 14.80 MPa · ALM · falling · ≈2 min')
    expect(margin.past).toBe(false)
    // The trip at power only is not named: World reads no condition, so a limit with one is in force only where the Pack says it is past it.
    expect(margin.text).not.toContain('RX TRIP')
    // Slowing: the last 30 s fall at half the 2 min rate or less.
    const slowing = [...every(1_000, now - 180_000, now - 30_000, t => 16.9 - (0.6 * (t - (now - 180_000))) / 60_000), ...every(1_000, now - 29_000, now, t => 15.4 - (0.1 * (t - (now - 30_000))) / 60_000)]
    expect(marginOf(slowing.at(-1)!.v, pressure, undefined, tendencyOf(slowing, now, HOLD, 0.01), mpa)!.text).toBe('0.55 above LO 14.80 MPa · ALM · falling, slowing · ≈6 min')
    // Steady at power, 0.5 MPa under the high alarm: not near.
    expect(marginOf(15.5, pressure, undefined, tendencyOf(every(1_000, now - 180_000, now, () => 15.5), now, HOLD, 0.01), mpa)).toBeNull()
    // Within a hundredth of the limit while steady, no time: near.
    expect(marginOf(14.9, pressure, undefined, { short: 0, long: 0, rate: null }, mpa)!.text).toBe('0.10 above LO 14.80 MPa · ALM · steady')
  })

  test('past a limit: how far below, and back above in the time the established trend gives', () => {
    const rising = every(1_000, now - 180_000, now, t => 13.5 + (0.3 * (t - (now - 180_000))) / 60_000)
    const value = rising.at(-1)!.v
    const margin = marginOf(value, pressure, 'alarm-low', tendencyOf(rising, now, HOLD, 0.01), mpa)!
    expect(margin).toMatchObject({ past: true, text: '0.40 below LO 14.80 MPa · ALM · rising · back above in ≈80 s' })
    // Without a record, only how far and what it does.
    expect(marginOf(value, pressure, 'alarm-low', { short: null, long: null, rate: null }, mpa)!.text).toBe('0.40 below LO 14.80 MPa · ALM')
  })

  test('a margin line gives way by whole parts where room is short: which way it goes first, then what the limit does, then the time', () => {
    const margin = marginOf(14.4, pressure, 'alarm-low', { short: 0.3, long: 0.3, rate: 0.3 }, mpa)!
    expect(margin.parts).toEqual(['0.40 below LO 14.80 MPa', 'ALM', 'rising', 'back above in ≈80 s'])
    const fitting = (room: number) => partsThatFit(margin.parts, margin.giving, shown => shown.length <= room)
    expect(fitting(80)).toBe(margin.text)
    expect(fitting(52)).toBe('0.40 below LO 14.80 MPa · ALM · back above in ≈80 s')
    expect(fitting(46)).toBe('0.40 below LO 14.80 MPa · back above in ≈80 s')
    expect(fitting(30)).toBe('0.40 below LO 14.80 MPa')
  })
})

describe('a values section\'s rows', () => {
  const value = (ref: string, extra: Partial<VignetteValue> = {}): VignetteValue => ({
    ref, label: `Unit 1 · ${ref.split('#')[1]}`, quantity: 'pressure', unit: 'MPa', valueType: 'number', thresholds: pressure, series: { seriesId: ref.replace('#', '.'), intervalMs: 1_000 }, ...extra,
  })
  const observation = (ref: string, v: number, extra: Partial<Observation> = {}): Observation => ({ ref, value: v, quality: 'good', priority: 'none', at: new Date(now).toISOString(), clock: 'simulation', ...extra })
  const rising = every(1_000, now - 180_000, now, t => 13.5 + (0.3 * (t - (now - 180_000))) / 60_000)

  test('each row its short label, a sparkline where its reading is recorded, its rate, and the most urgent margins first', () => {
    const values = [value('u#pzr', { shortLabel: 'PZR pressure' }), value('u#prt', { series: null }), value('u#far')]
    const rows = valueRows({
      values,
      observations: [observation('u#pzr', rising.at(-1)!.v, { past: 'alarm-low', priority: 'warning' }), observation('u#prt', 14.85), observation('u#far', 15.5)],
      series: new Map([['u#pzr', { holdMs: HOLD, points: rising }]]),
      now, title: 'Unit 1', frozen: false,
    })
    expect(rows.map(row => [row.label, row.recorded, row.rate])).toEqual([['PZR pressure', true, '▲ 0.30/min'], ['prt', false, null], ['far', true, null]])
    expect(rows[0]!.look.chip?.word).toBe('LO')
    expect(marginLines(rows, 3).map(row => row.label)).toEqual(['PZR pressure', 'prt'])
    // Frozen: no rate, no margin, every value doubtful.
    const frozen = valueRows({ values, observations: [observation('u#pzr', 14.4, { past: 'alarm-low' })], series: new Map([['u#pzr', { holdMs: HOLD, points: rising }]]), now, title: 'Unit 1', frozen: true })
    expect(frozen.map(row => [row.look.doubtful, row.rate, row.margin])).toEqual([[true, null, null], [true, null, null], [true, null, null]])
  })
})

describe('kept series (W8.5)', () => {
  const section = (refs: ReadonlyArray<string>): VignetteView => ({
    title: 'Unit 1',
    sections: [{ kind: 'values', rows: 13, lead: 0, zones: true, values: refs.map(ref => ({ ref, label: ref, quantity: 'pressure', unit: 'MPa', valueType: 'number', thresholds: [], series: { seriesId: ref.replace('#', '.'), intervalMs: 1_000 } })) }],
  })
  const sampleAt = (t: number, values: Readonly<Record<string, number>>, series?: VignetteSample['series'], leads?: ReadonlyArray<string>): VignetteSample => ({
    at: { at: new Date(t).toISOString(), clock: 'simulation', paused: false },
    observations: Object.entries(values).map(([ref, v]) => ({ ref, value: v, quality: 'good', priority: 'none', at: new Date(t).toISOString(), clock: 'simulation' })),
    alerts: [], entities: {}, slots: {}, maps: {},
    ...(series === undefined ? {} : { series }),
    ...(leads === undefined ? {} : { leads: { 0: leads.map(ref => ({ ref, label: ref, quantity: 'pressure', unit: 'MPa', valueType: 'number', thresholds: [], series: { seriesId: ref.replace('#', '.'), intervalMs: 1_000 } })) } }),
  })

  test('every values row with a series is shown; a record served replaces, every other is extended, one no longer shown is dropped', () => {
    const view = section(['u#a', 'u#b'])
    expect(shownSeries(view).map(entry => [entry.ref, entry.horizonMs])).toEqual([['u#a', SPARK_WINDOW_MS], ['u#b', SPARK_WINDOW_MS]])
    const first = keptAfter(new Map(), shownSeries(view), sampleAt(now, { 'u#a': 1, 'u#b': 2 }, { 'u.a': { holdMs: HOLD, points: [{ t: now - 5_000, v: 0.5 }] }, 'u.b': { holdMs: HOLD, points: [] } }), true)
    expect(first.get('u#a')!.points).toEqual([{ t: now - 5_000, v: 0.5 }, { t: now, v: 1 }])
    const next = keptAfter(first, shownSeries(section(['u#a', 'u#c'])), sampleAt(now + 1_000, { 'u#a': 1.5, 'u#c': 3 }), false)
    expect([...next.keys()]).toEqual(['u#a'])
    expect(next.get('u#a')!.points.at(-1)).toEqual({ t: now + 1_000, v: 1.5 })
    expect(unkept(shownSeries(section(['u#a', 'u#c'])), next)).toEqual(['u#c'])
  })

  test('what a sample did not change keeps its object: the sample\'s parts, each record, each row and its look', () => {
    const view = section(['u#a', 'u#b'])
    const values = (view.sections[0] as Extract<VignetteView['sections'][number], { kind: 'values' }>).values
    const first = sampleAt(now, { 'u#a': 1, 'u#b': 2 })
    // The Run's time standing still: the same sample keeps the last one whole, and every record with it.
    expect(keptSample(first, sampleAt(now, { 'u#a': 1, 'u#b': 2 }))).toBe(first)
    const records = keptAfter(new Map(), shownSeries(view), sampleAt(now, { 'u#a': 1, 'u#b': 2 }, { 'u.a': { holdMs: HOLD, points: [] }, 'u.b': { holdMs: HOLD, points: [] } }), true)
    expect(keptAfter(records, shownSeries(view), sampleAt(now, { 'u#a': 1, 'u#b': 2 }), false)).toBe(records)
    // A second on: the time moves on, a reading read again the same keeps its object, stamp and all; one that changed does not.
    const second = keptSample(first, sampleAt(now + 1_000, { 'u#a': 1, 'u#b': 2.5 }))
    expect(second.at.at).toBe(new Date(now + 1_000).toISOString())
    expect(second.observations[0]).toBe(first.observations[0]!)
    expect(second.observations[1]).toMatchObject({ value: 2.5 })
    expect(second.alerts).toBe(first.alerts)
    // Rows: one that reads the same is the row drawn before, the list too where every row is.
    const rowsAt = (sample: VignetteSample) => valueRows({ values, observations: sample.observations, series: new Map(), now, title: 'Unit 1', frozen: false })
    const drawn = rowsAt(first)
    expect(keptRows(drawn, rowsAt(first))).toBe(drawn)
    const next = keptRows(drawn, rowsAt(second))
    expect(next[0]).toBe(drawn[0]!)
    expect(next[1]).not.toBe(drawn[1]!)
    expect(next[1]!.written).toBe(drawn[1]!.written)
  })

  test('a lead row that appears after a mode change has its record read once, with the next sample, and only its', async () => {
    let runMs = now
    let leads: ReadonlyArray<string> = ['u#a']
    const asked: Array<string> = []
    const snapshots: VignetteSnapshot[] = []
    const timers: Array<{ readonly run: () => void; readonly delayMs: number }> = []
    const session = createVignetteSession({
      runId: 'run-1' as SimulationRunId,
      state: '{}',
      routes: {
        presence: async () => ({ loaded: true, at: new Date(runMs).toISOString() }),
        view: async () => section(['u#a']),
        sample: async (_run, _state, history, held) => {
          asked.push(history === undefined ? 'none' : history.refs === undefined ? `all ${runMs - history.fromMs}` : `refs ${history.refs.join(',')}`)
          const served = history === undefined ? undefined : Object.fromEntries(leads.filter(ref => history.refs === undefined || history.refs.includes(ref)).map(ref => [ref.replace('#', '.'), { holdMs: HOLD, points: [{ t: runMs - 60_000, v: 9 }] }]))
          return encodeSample(sampleAt(runMs, Object.fromEntries(leads.map(ref => [ref, 1])), served, leads), new Set(held))
        },
      },
      onChange: snapshot => { snapshots.push(snapshot) },
      wallNow: () => runMs,
      schedule: (run, delayMs) => { timers.push({ run, delayMs }); return () => {} },
    })
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve() }
    const tick = async (): Promise<void> => { const timer = timers.shift(); runMs += timer?.delayMs ?? 0; timer?.run(); await settle() }
    session.start()
    await settle()
    // Its values first, its records with the sample asked at once, then a sample a second.
    await tick()
    await tick()
    // The trip: the Pack now leads with another value too.
    leads = ['u#a', 'u#b']
    await tick()
    await tick()
    await tick()
    session.close()
    expect(asked).toEqual(['none', `all ${SPARK_WINDOW_MS}`, 'none', 'none', 'refs u#b', 'none'])
    const last = snapshots.at(-1)!
    expect(last.series.get('u#b')!.points[0]).toEqual({ t: now + 3_000 - 60_000, v: 9 })
  })
})

describe('value words (W4.4)', () => {
  const look = (extra: Partial<Parameters<typeof valueLook>[0]>, observation: Partial<Observation> & { readonly value: Observation['value'] }, others: ReadonlyArray<Observation> = []) =>
    valueLook({ label: 'Unit 1 · reading', valueType: 'number', unit: '%', quantity: 'level', thresholds: [], ...extra } as Parameters<typeof valueLook>[0],
      [{ ref: 'u#r', quality: 'good', priority: 'none', at: new Date(now).toISOString(), clock: 'simulation', ...observation }, ...others], 'u#r')
  const travel = { below: 0.05, above: 0.95, low: 'SHUT', high: 'OPEN' }

  test('a valve\'s travel reads SHUT and OPEN at its ends, its opening in percent between them', () => {
    expect([look({ unit: '1', quantity: 'fraction', travel }, { value: 0.02 }), look({ unit: '1', quantity: 'fraction', travel }, { value: 0.99 })].map(entry => [entry.text, entry.value, entry.unit])).toEqual([['SHUT', 'SHUT', ''], ['OPEN', 'OPEN', '']])
    expect(look({ unit: '1', quantity: 'fraction', travel }, { value: 0.5 })).toMatchObject({ text: '50.0', value: 50, unit: '%', decimals: 1 })
  })

  test('an on/off signal reads its declared words', () => {
    const states = [{ value: 'true', label: 'Source-range HV on', active: true as const }, { value: 'false', label: 'Source-range HV off' }]
    expect(look({ valueType: 'boolean', unit: '', quantity: 'state', states }, { value: false })).toMatchObject({ kind: 'state', text: 'Source-range HV off', fill: 'hollow' })
    expect(look({ valueType: 'boolean', unit: '', quantity: 'state', states }, { value: true })).toMatchObject({ text: 'Source-range HV on', fill: 'filled' })
  })

  test('pascals read in kilopascals', () => {
    expect(look({ unit: 'Pa', quantity: 'pressure' }, { value: 7534 })).toMatchObject({ text: '7.5', value: 7.5, unit: 'kPa', decimals: 1 })
  })

  test('beyond its span a reading reads only that it is there, in the low-integrity style; at an end it reads its value; its wider range stands in at or beyond an end where it has one', () => {
    const span = { min: 0, max: 100 }
    expect(look({ span }, { value: -0.4 })).toMatchObject({ text: '<0', value: '<0', unit: '%', doubtful: true, offSpan: 'below' })
    expect(look({ span }, { value: 100.3 })).toMatchObject({ text: '>100', offSpan: 'above', doubtful: true })
    expect(look({ span }, { value: 37.2 })).toMatchObject({ text: '37.2', offSpan: null, doubtful: false })
    // Exactly at an end (an open line at 0 % loading, a full tank at 100 %) it reads its value, never "<0 %".
    expect(look({ span, quantity: 'loading' }, { value: 0 })).toMatchObject({ text: '0.0', value: 0, unit: '%', doubtful: false, offSpan: null })
    expect(look({ span }, { value: 100 })).toMatchObject({ text: '100.0', offSpan: null, doubtful: false })
    const wide: Observation = { ref: 'u#wr', value: 24.04, quality: 'good', priority: 'none', at: new Date(now).toISOString(), clock: 'simulation' }
    expect(look({ span, wider: { ref: 'u#wr', word: 'WR' } }, { value: 0 }, [wide])).toMatchObject({ text: 'WR 24.0', value: 'WR 24.0', unit: '%', doubtful: false, offSpan: 'wider' })
    // A wider range not read, or not good, leaves its value at the end, or pinned beyond it.
    expect(look({ span, wider: { ref: 'u#wr', word: 'WR' } }, { value: 0 }, [{ ...wide, quality: 'bad' }]).text).toBe('0.0')
    expect(look({ span, wider: { ref: 'u#wr', word: 'WR' } }, { value: -1 }, [{ ...wide, quality: 'bad' }]).text).toBe('<0')
  })

  test('outside its validity a reading names what it waits for; a value only the simulator computes reads SIM', () => {
    expect(look({ invalidWhile: 'Source-range HV off' }, { value: null, quality: 'not-applicable' })).toMatchObject({ text: '—', reason: 'Source-range HV off', value: null, unit: '' })
    expect(look({}, { value: null, quality: 'not-applicable' })).toMatchObject({ text: '—', reason: null })
    expect(look({ simulated: true }, { value: 3 }).sim).toBe(true)
    expect(look({}, { value: 3 }).sim).toBe(false)
  })

  test('the Plant declares them: span and wider range of a narrow range, a valve\'s travel, on/off words, what a reading waits for', () => {
    const plant = compileProcessPlant(createPwrReferencePlantDefinition({ id: 'plant:words', loopCount: 4 }))
    const recording = { seriesIds: new Set(recordedPlantVariables(plant, 'operations').map(variable => recordingSeriesIdFor(plant.id, variable.path))), intervalMs: 1_000 }
    const declared = plantDeclaration('plant:words' as ObjectId, plant, recording)
    const observable = (path: string) => declared.observables.find(entry => entry.ref === `plant:words#${path}`)!
    expect(observable('sgA.levelPercent')).toMatchObject({ span: { min: 0, max: 100 }, wider: { ref: 'plant:words#sgA.wideRangeLevelPercent', word: 'WR' } })
    expect(observable('turbineStopValve.effectivePositionFraction').travel).toEqual({ below: 0.05, above: 0.95, low: 'SHUT', high: 'OPEN' })
    expect(observable('core.rodsOnBottom').states).toEqual([{ value: 'true', label: 'Rods on bottom', active: true }, { value: 'false', label: 'Rods off bottom' }])
    expect(observable('core.sourceRangeCountRateCps')).toMatchObject({ meaningfulWhile: 'while Source-range HV on', invalidWhile: 'Source-range HV off' })
    // Read over decades, the intermediate range declares no span to pin to.
    expect(observable('core.intermediateRangeCurrentAmps').span).toBeUndefined()
  })

  test('every Plant reading a detail, a faceplate or the overview can lead with has a short label of at most 24 characters', () => {
    const plant = compileProcessPlant(createPwrReferencePlantDefinition({ id: 'plant:short', loopCount: 4 }))
    const recording = { seriesIds: new Set(recordedPlantVariables(plant, 'operations').map(variable => recordingSeriesIdFor(plant.id, variable.path))), intervalMs: 1_000 }
    const missing = new Set<string>()
    for (const mode of [null, ...plant.automation.operatingModes.map(entry => entry.id)]) {
      const declaration = plantDeclaration('plant:short' as ObjectId, plant, recording, undefined, mode)
      const byRef = new Map(declaration.observables.map(entry => [entry.ref, entry]))
      const leads = declaration.elements.flatMap(element => [...element.lead ?? [], ...element.stopped?.lead ?? []])
      const own = declaration.observables.filter(entry => entry.element !== undefined && (entry.basis === 'instrument' || entry.quantity === 'state')).map(entry => entry.ref)
      for (const ref of [...leads, ...own]) {
        const observable = byRef.get(ref)!
        // The Plant's signals, never a demand (a row never shows one); an item's derived state is named by its item.
        if (observable.basis === 'command' || !plant.graph.signalBindingByPath.has(ref.slice(ref.indexOf('#') + 1) as never)) continue
        if (observable.shortLabel === undefined || observable.shortLabel.length > 24) missing.add(`${ref.slice(ref.indexOf('#') + 1)} (${observable.label})`)
      }
    }
    expect([...missing]).toEqual([])
    const declared = plantDeclaration('plant:short' as ObjectId, plant, recording)
    const short = (path: string) => declared.observables.find(entry => entry.ref === `plant:short#${path}`)!.shortLabel
    const conducting = [...lineStateSignals(plant.graph).byLink.values()].flat().filter(entry => entry.role === 'conducting')
    expect(conducting.length).toBeGreaterThan(0)
    for (const { signal } of conducting) {
      const observable = declared.observables.find(entry => entry.ref === `plant:short#${signal.path}`)!
      expect(observable.shortLabel).toBe('Energized')
      expect(observable.label.startsWith('Energized · ')).toBe(true)
      expect(observable.quantity).toBe('state'); expect(observable.valueType).toBe('boolean')
    }
    // The faceplate's three that cut before ("Pressurizer PORV…", "Pressurizer level…", "Pressurizer backup…").
    expect([short('pressurizer-relief-to-tank.temperatureC'), short('pressurizer.levelDeviationPercent'), short('pressurizer.backupHeaterDemandMw')])
      .toEqual(['PORV tailpipe temp', 'PZR level deviation', 'Backup heater demand'])
  })
})

describe('the column moves nothing (W8.4)', () => {
  test('its rows, sparklines and margins neither animate nor transition, so reduced motion has nothing to stop', () => {
    const dir = join(import.meta.dir, '../src/ui/embed/vignette')
    for (const file of ['ValueRows.svelte', 'Sparkline.svelte', 'Sections.svelte']) {
      const style = readFileSync(join(dir, file), 'utf8').match(/<style>([\s\S]*)<\/style>/)?.[1] ?? ''
      expect(style, file).not.toMatch(/\b(animation|transition)\s*:/)
    }
  })
})

describe('a row\'s name in its element\'s own detail', () => {
  test('drops the element\'s short name the title already says, and keeps every other', () => {
    const element = { id: 'sgA', class: 'steamGenerator', label: 'Steam Generator A', shortLabel: 'SG A' }
    const value = { label: 'Halden Unit 1 · Steam generator narrow-range level · SG A', shortLabel: 'SG A narrow-range level', element }
    expect(ownLabel(value, 'Halden Unit 1 · Steam Generator A')).toBe('Narrow-range level')
    expect(ownLabel(value, 'Halden Unit 1')).toBe('SG A narrow-range level')
    expect(ownLabel({ ...value, shortLabel: 'AFW valve A flow', element: { ...element, id: 'auxFeedwaterValveA', label: 'Auxiliary Feedwater Valve A', shortLabel: 'AFW valve A' } }, 'Halden Unit 1 · Steam Generator A')).toBe('AFW valve A flow')
    expect(ownLabel({ label: 'Halden Unit 1 · Pressurizer pressure' }, 'Halden Unit 1')).toBe('Pressurizer pressure')
    // A value with no short label drops its element's name in that element's own detail.
    const valves = { id: 'turbineStopValve', class: 'steamValve', label: 'Turbine Stop Valve', shortLabel: 'Turbine stop valves' }
    expect(ownLabel({ label: 'Halden Unit 1 · State · Turbine stop valves', element: valves }, 'Halden Unit 1 · Turbine Stop Valve')).toBe('State')
    expect(ownLabel({ label: 'Halden Unit 1 · State · Turbine stop valves', element: valves }, 'Halden Unit 1')).toBe('State · Turbine stop valves')
  })
})

describe('a declared span bar (W4.2, W9.3)', () => {
  const loading = { quantity: 'loading' as const, span: { min: 0, max: 150 }, thresholds: [
    { id: 'high', direction: 'high' as const, value: 90, order: 1, effect: 'alarm' as const, priority: 'caution' as const },
    { id: 'rating', direction: 'high' as const, value: 100, order: 1, effect: 'rating' as const, priority: 'notice' as const },
    { id: 'trip', direction: 'high' as const, value: 120, order: 2, effect: 'trip' as const, priority: 'alarm' as const },
  ] }
  test('only where a level, a loading or a position has no record: its span\'s ends, the value held in them, a tick at each alarm and trip limit', () => {
    expect(spanBar(loading, 130.7, false)).toEqual({ min: 0, max: 150, value: 130.7, ticks: [90, 120] })
    expect(spanBar(loading, 170, false)!.value).toBe(150)
    // A record draws its sparkline instead; no span, no bar; a pressure is no fill of a span.
    expect(spanBar(loading, 50, true)).toBeNull()
    expect(spanBar({ ...loading, span: undefined }, 50, false)).toBeNull()
    expect(spanBar({ ...loading, quantity: 'pressure' }, 50, false)).toBeNull()
  })
})

describe('no word is cut (plan v5 §2 rule 2)', () => {
  /** Every prefix a fitting may show of `text`: whole words, then "…", or nothing; never part of a word. */
  const wholeOnly = (text: string, shown: string): boolean => {
    const kept = shown.endsWith('…') ? shown.slice(0, -1) : shown
    return shown === '' || kept === text || (text.startsWith(kept) && /^[\s,;:·]/.test(text.slice(kept.length)))
  }

  test('a label gives way by whole words at every width, and shows nothing where not one whole word fits', () => {
    for (const text of ['Island at Hasle trafostasjon 420 kV · Frequency', 'Source-range detector high voltage on', 'PZR pressure']) {
      for (let room = 0; room <= text.length + 1; room += 1) {
        const shown = wholeWordsThatFit(text, candidate => candidate.length <= room)
        expect(wholeOnly(text, shown), `${text} in ${room}: "${shown}"`).toBe(true)
      }
    }
    expect(wholeWordsThatFit('Frequency', candidate => candidate.length <= 8)).toBe('')
  })

  test('a margin line gives way by whole parts, then whole words, never cutting a value or a limit', () => {
    const past = marginOf(49.41, [{ id: 'lolo', direction: 'low', value: 49.5, order: 2, effect: 'trip', priority: 'alarm', consequence: 'LFDD' }], 'lolo', { short: -0.1, long: -0.1, rate: -0.1 }, { unit: 'Hz', quantity: 'frequency' })!
    for (let room = 0; room <= past.text.length + 1; room += 1) {
      const shown = partsThatFit(past.parts, past.giving, candidate => candidate.length <= room)
      expect(shown === '' || shown.startsWith(past.parts[0]!) || wholeOnly(past.parts[0]!, shown), `${room}: "${shown}"`).toBe(true)
    }
  })

  test('owner headings wrap their full identity and let the existing extent observer measure the taller section', () => {
    const sections = readFileSync(join(import.meta.dir, '../src/ui/embed/vignette/Sections.svelte'), 'utf8')
    const owner = sections.match(/\.owner-heading\s*\{([^}]*)\}/)?.[1]
    expect(owner).toBeDefined()
    expect(owner).toContain('min-height: var(--row)')
    expect(owner).not.toMatch(/(?:^|;)\s*height\s*:/)
    expect(owner).not.toContain('white-space: nowrap')
    expect(owner).not.toContain('overflow: hidden')
    const expression = sections.match(/style:height=\{(.+?)\} style:min-height/)?.[1]
    expect(expression).toBeDefined()
    const height = new Function('rows', 'fills', 'section', 'opening', 'VIGNETTE_ROW_PX', `return ${expression}`) as (rows: number | null, fills: boolean, section: object, opening: { where: string } | undefined, row: number) => string | undefined
    // Full owner identities and whole window flows grow naturally; network
    // and preview rows keep their own scroll room rather than becoming a
    // second whole-flow canvas.
    for (const where of ['window', 'relay']) {
      expect(height(12, false, { kind: 'topology', family: 'network', heading: 'A long owner identity' }, { where }, 24)).toBeUndefined()
      expect(height(12, false, { kind: 'topology', family: 'network' }, { where }, 24)).toBe('288px')
      expect(height(12, false, { kind: 'topology', family: 'flow' }, { where }, 24)).toBe(where === 'window' ? undefined : '288px')
      expect(height(12, false, { kind: 'values', blocks: [{ kind: 'owner' }] }, { where }, 24)).toBeUndefined()
      expect(height(12, false, { kind: 'values', blocks: [{ kind: 'element' }] }, { where }, 24)).toBe('288px')
    }
    expect(height(null, false, { kind: 'values' }, undefined, 24)).toBeUndefined()
    expect(height(12, true, { kind: 'alerts' }, undefined, 24)).toBeUndefined()
    expect(sections).toContain('aria-label={section.heading}')
  })

  test('the column\'s parts never cut text with a CSS ellipsis: each gives way by whole words', () => {
    const dir = join(import.meta.dir, '../src/ui/embed/vignette')
    for (const file of ['ValueRows.svelte', 'StateWord.svelte', 'CriterionRow.svelte', 'Readout.svelte', 'Sections.svelte', 'GroupedValues.svelte', 'Vignette.svelte', 'Sparkline.svelte']) {
      const style = readFileSync(join(dir, file), 'utf8').match(/<style>([\s\S]*)<\/style>/)?.[1] ?? ''
      expect(style, file).not.toContain('text-overflow: ellipsis')
    }
  })
})

describe('a qualified label is never cut mid-word', () => {
  test('object and observable where both fit 80 characters; else the observable\'s own label whole', () => {
    expect(qualifiedLabel('Halden Unit 1', 'Pressurizer pressure')).toBe('Halden Unit 1 · Pressurizer pressure')
    // 81 characters qualified: it read "… · Frequenc" in the grid's margin line.
    expect(qualifiedLabel('Norway grid · Halden connection', 'Island at Hasle trafostasjon 420 kV · Frequency')).toBe('Island at Hasle trafostasjon 420 kV · Frequency')
  })
})

describe('a margin line\'s name never gives way to nothing', () => {
  test('a short label stands whole; a long label keeps its first word; the margin\'s parts give way after it', () => {
    expect(nameFloor('NR level', true)).toBe('NR level')
    expect(nameFloor('Island at Hasle trafostasjon 420 kV · Frequency', false)).toBe('Island…')
    expect(nameFloor('Frequency', false)).toBe('Frequency')
    // However short its room, the short label stands (it read "3.0 below LO 30.0 % · …" with no name on SG A's detail).
    for (const room of [0, 3, 8, 20]) expect(nameThatFits('NR level', 'NR level', candidate => candidate.length <= room)).toBe('NR level')
    expect(nameThatFits('Island at Hasle trafostasjon 420 kV · Frequency', 'Island…', candidate => candidate.length <= 18)).toBe('Island at Hasle…')
    expect(nameThatFits('Island at Hasle trafostasjon 420 kV · Frequency', 'Island…', candidate => candidate.length <= 2)).toBe('Island…')
    // The margin line wires its name to that floor, the label's short label where it is one.
    const sections = readFileSync(join(import.meta.dir, '../src/ui/embed/vignette/Sections.svelte'), 'utf8')
    expect(sections).toContain('use:nameAtLeast={{ text: line.label, floor: nameFloor(line.label, line.named) }}')
  })
})
