// Boundary test of kernel/equipment/on-off-valve.ts on the block rows at the pin: 20XV5001 (open 10 s, close 2.0 s,
// fail-closed, XGL 0.05), the CG wing 13XV0003-P02 (close 30 s), the SCSSV (no XGL), reversal and the refusals. The
// fail-in-place and fail-open valves are test doubles of the row form.
import { describe, expect, test } from 'bun:test'
import { assertWholeStroke, onOffClosed, onOffCoefficient, onOffCommand, onOffLabel, onOffRecord, onOffTravel, onOffXgh, seriesShare, onOffValveOf, onOffXgl, type OnOffState, type OnOffValve } from './on-off-valve.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const xv = onOffValveOf('OP01.S.20XV5001')
const wing = onOffValveOf('OP01.CG.13XV0003-P02')
const running: OnOffState = { travelAtCommand: 1, command: 'open', at_s: 0 }
const closing = onOffCommand(xv, running, 'de-energise', 0.2)
const reopening = onOffCommand(xv, closing, 'energise', 1.2)
const wingClosing = onOffCommand(wing, running, 'de-energise', 0.1)
const inPlace: OnOffValve = { ...xv, tag: 'double-in-place', failAction: 'fail-in-place' }
const failOpen: OnOffValve = { ...xv, tag: 'double-fail-open', failAction: 'fail-open' }

describe('on/off element', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['20XV5001 row', () => xv, { tag: 'OP01.S.20XV5001', strokeTimeOpen_s: 10, strokeTimeClose_s: 2, failAction: 'fail-closed', characteristic: 'quick-opening', flowCoefficientMax_m2: 0.12, limitSwitchOpenTravel_fraction: 0.95, limitSwitchClosedTravel_fraction: 0.05, label: onOffLabel }],
    ['wing 13XV0003-P02: close 30 s', () => [wing.strokeTimeClose_s, wing.failAction], [30, 'fail-closed']],
    ['the choke is not an on/off element', () => outcome(() => onOffValveOf('OP01.CG.13HV0004-P01')), 'unsupported'],
    ['a tag on no block', () => outcome(() => onOffValveOf('OP01.S.20XV9999')), 'unsupported'],
    ['guard: whole strokes at 0.1 s', () => assertWholeStroke(xv, 0.1), undefined],
    ['guard: 2.0 s is not whole in 0.7 s scans', () => outcome(() => assertWholeStroke(xv, 0.7)), 'unsupported'],
    ['de-energise: fail-closed from full open', () => closing, { travelAtCommand: 1, command: 'closed', at_s: 0.2 }],
    ['de-energise: fail-open goes open', () => onOffCommand(failOpen, { ...running, travelAtCommand: 0.5 }, 'de-energise', 0).command, 'open'],
    ['energise: fail-open goes closed', () => onOffCommand(failOpen, running, 'energise', 0).command, 'closed'],
    ['de-energise: fail-in-place keeps its travel', () => onOffTravel(inPlace, onOffCommand(inPlace, closing, 'de-energise', 1.2), 60), 0.5],
    ['energise: fail-in-place has no energised end (refused)', () => outcome(() => onOffCommand(inPlace, running, 'energise', 0.2)), 'unsupported'],
    ['reversal: energised at 1.2 s from travel 0.5, open at 1/10 per s', () => onOffTravel(xv, reopening, 2.2), 0.6],
    ['reversal: fully open 5 s after it, held there', () => [onOffTravel(xv, reopening, 6.2), onOffTravel(xv, reopening, 60)], [1, 1]],
    ['record: opening', () => onOffRecord(xv, reopening), { tag: 'OP01.S.20XV5001', command: 'open', commanded_s: 1.2, opened_s: 6.2, xgh_s: 5.7, label: onOffLabel }],
    ['in series: two equal coefficients give 1/√2 of one; one without a coefficient changes nothing', () => [seriesShare(0.03, 0.03), seriesShare(0.03, Infinity)], [2 ** -0.5, 1]],
    ['C: full at travel 1', () => onOffCoefficient(xv, 1), 0.12],
    ['C: quick-opening, C √h', () => onOffCoefficient(xv, 0.25), 0.06],
    ['C: 20XV5007 has none, so no resistance', () => onOffCoefficient(onOffValveOf('OP01.S.20XV5007'), 0.5), Infinity],
    ['travel: ramp at 1/2 per s', () => onOffTravel(xv, closing, 1.2), 0.5],
    ['travel: held at 1 while open', () => onOffTravel(xv, running, 4.2), 1],
    ['travel: before the command refuses', () => outcome(() => onOffTravel(xv, closing, 0.1)), 'unsupported'],
    ['closed: one scan before the end of stroke, no', () => onOffClosed(xv, closing, 21 * 0.1), false],
    ['closed: at the end of stroke, travel exactly 0', () => [onOffClosed(xv, closing, 22 * 0.1), onOffTravel(xv, closing, 22 * 0.1)], [true, 0]],
    ['wing: closed at one scan + 30 s, not before', () => [onOffClosed(wing, wingClosing, 300 * 0.1), onOffClosed(wing, wingClosing, 301 * 0.1)], [false, true]],
    ['XGL: at travel 0.05 (0.2 + 1.9 s), not before', () => [onOffXgl(xv, closing, 20 * 0.1), onOffXgl(xv, closing, 0.2 + 0.95 * 2)], [false, true]],
    ['XGL: open valve at full travel', () => onOffXgl(xv, running, 5), false],
    ['XGL: the SCSSV has none', () => outcome(() => onOffXgl(onOffValveOf('OP01.CG.13XV0001-P01'), running, 1)), 'unsupported'],
    ['XGH: made while open, lost at travel 0.95 on the way down', () => [onOffXgh(xv, running, 5), onOffXgh(xv, closing, 3 * 0.1), onOffXgh(xv, closing, 4 * 0.1)], [true, true, false]],
    ['XGH: reopening from 0.5 at 1/10 per s, made 4.5 s later, not before', () => [onOffXgh(xv, reopening, 56 * 0.1), onOffXgh(xv, reopening, 57 * 0.1)], [false, true]],
    ['XGH and XGL: neither under way', () => [onOffXgh(xv, reopening, 2), onOffXgl(xv, reopening, 2)], [false, false]],
    ['XGH: the SCSSV has none', () => outcome(() => onOffXgh(onOffValveOf('OP01.CG.13XV0001-P01'), running, 1)), 'unsupported'],
    ['record: closed-form instants', () => onOffRecord(xv, closing), { tag: 'OP01.S.20XV5001', command: 'closed', commanded_s: 0.2, closed_s: 2.2, xgl_s: 0.2 + 0.95 * 2, label: onOffLabel }],
    ['record: open valve', () => onOffRecord(xv, running), { tag: 'OP01.S.20XV5001', command: 'open', label: onOffLabel }],
  ]
  test.each(cases)('%s', (_, run, expected) => typeof expected === 'number' ? expect(run() as number).toBeCloseTo(expected, 12) : expect(run()).toEqual(expected))

  test('SP-08: closure lands on the scan grid t_k = k · scan for every command scan (13XV0003, commanded at 5.1 s, closed at 35.1 s)', () => {
    for (let k = 0; k <= 20000; k++) {
      const s = onOffCommand(wing, running, 'de-energise', k * 0.1)
      if (onOffClosed(wing, s, (k + 299) * 0.1) || !onOffClosed(wing, s, (k + 300) * 0.1)) throw new Error(`grid miss at command scan ${k}`)
    }
  })
})
