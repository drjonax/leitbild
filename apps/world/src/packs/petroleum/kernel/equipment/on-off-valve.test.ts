// Boundary test of kernel/equipment/on-off-valve.ts on the block rows at the pin: 20XV5001 (open 10 s, close 3.0 s,
// fail-closed, XGL 0.05), the CG wing 13XV0003-P02 (close 30 s), the SCSSV (no XGL) and the refusals. The fail-in-place
// and fail-open valves are test doubles of the row form.
import { describe, expect, test } from 'bun:test'
import { assertWholeStroke, onOffClosed, onOffCommand, onOffLabel, onOffRecord, onOffTravel, onOffValveOf, onOffXgl, type OnOffState, type OnOffValve } from './on-off-valve.ts'

const outcome = (run: () => unknown): unknown => { try { return run() } catch (e) { return (e as Error).message.split(':')[0] } }
const xv = onOffValveOf('OP01.S.20XV5001')
const wing = onOffValveOf('OP01.CG.13XV0003-P02')
const running: OnOffState = { travelAtCommand: 1, command: 'open', at_s: 0 }
const closing = onOffCommand(xv, running, 'de-energise', 0.2)
const wingClosing = onOffCommand(wing, running, 'de-energise', 0.1)
const inPlace: OnOffValve = { ...xv, tag: 'double-in-place', failAction: 'fail-in-place' }
const failOpen: OnOffValve = { ...xv, tag: 'double-fail-open', failAction: 'fail-open' }

describe('on/off element', () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, unknown]> = [
    ['20XV5001 row', () => xv, { tag: 'OP01.S.20XV5001', strokeTimeOpen_s: 10, strokeTimeClose_s: 3, failAction: 'fail-closed', limitSwitchClosedTravel_fraction: 0.05, label: onOffLabel }],
    ['wing 13XV0003-P02: close 30 s', () => [wing.strokeTimeClose_s, wing.failAction], [30, 'fail-closed']],
    ['the choke is not an on/off element', () => outcome(() => onOffValveOf('OP01.CG.13HV0004-P01')), 'unsupported'],
    ['a tag on no block', () => outcome(() => onOffValveOf('OP01.S.20XV9999')), 'unsupported'],
    ['guard: whole strokes at 0.1 s', () => assertWholeStroke(xv, 0.1), undefined],
    ['guard: 3.0 s is not whole in 0.7 s scans', () => outcome(() => assertWholeStroke(xv, 0.7)), 'unsupported'],
    ['de-energise: fail-closed from full open', () => closing, { travelAtCommand: 1, command: 'closed', at_s: 0.2 }],
    ['de-energise: fail-open is parked (refused)', () => outcome(() => onOffCommand(failOpen, running, 'de-energise', 1.7)), 'unsupported'],
    ['energise is parked (refused)', () => outcome(() => onOffCommand(xv, closing, 'energise', 1.7)), 'unsupported'],
    ['de-energise: fail-in-place refuses a close', () => outcome(() => onOffCommand(inPlace, running, 'de-energise', 0.2)), 'unsupported'],
    ['travel: ramp at 1/3 per s', () => onOffTravel(xv, closing, 1.7), 0.5],
    ['travel: held at 1 while open', () => onOffTravel(xv, running, 4.2), 1],
    ['travel: before the command refuses', () => outcome(() => onOffTravel(xv, closing, 0.1)), 'unsupported'],
    ['closed: one scan before the end of stroke, no', () => onOffClosed(xv, closing, 31 * 0.1), false],
    ['closed: at the end of stroke, travel exactly 0', () => [onOffClosed(xv, closing, 32 * 0.1), onOffTravel(xv, closing, 32 * 0.1)], [true, 0]],
    ['wing: closed at one scan + 30 s, not before', () => [onOffClosed(wing, wingClosing, 300 * 0.1), onOffClosed(wing, wingClosing, 301 * 0.1)], [false, true]],
    ['XGL: at travel 0.05 (0.2 + 2.85 s), not before', () => [onOffXgl(xv, closing, 30 * 0.1), onOffXgl(xv, closing, 0.2 + 0.95 * 3)], [false, true]],
    ['XGL: open valve at full travel', () => onOffXgl(xv, running, 5), false],
    ['XGL: the SCSSV has none', () => outcome(() => onOffXgl(onOffValveOf('OP01.CG.13XV0001-P01'), running, 1)), 'unsupported'],
    ['record: closed-form instants', () => onOffRecord(xv, closing), { tag: 'OP01.S.20XV5001', command: 'closed', commanded_s: 0.2, closed_s: 3.2, xgl_s: 0.2 + 0.95 * 3, label: onOffLabel }],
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
