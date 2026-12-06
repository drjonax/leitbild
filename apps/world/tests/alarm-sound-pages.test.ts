import { describe, expect, test } from 'bun:test'
import { createAlarmSound, RING_BACK_EVERY_MS, type AlarmAudio, type AlarmSoundPorts, type AlarmSoundView } from '../src/ui/alarm-sound/alarm-sound.ts'
import { createRunAlarmSound } from '../src/ui/alarm-sound/run-alarm-sound.ts'
import { ANNUNCIATION_WAIT_MS, type AnnunciatedFact } from '../src/features/displays/alerts/audible.ts'
import { alertStateSchema, type AlertState } from '../src/core/model/alerts.ts'
import { alertRows } from '../src/features/displays/alerts/rows.ts'
import type { ObjectId, PackId } from '../src/core/model/ids.ts'

// One Run's alarm sound in one browser (ui/alarm-sound/alarm-sound.ts): one page sounds it, every page shows it, the
// person's mute holds it back on all of them, and a page the browser does not let sound yet asks for a press.

const flush = async (): Promise<void> => { for (let turn = 0; turn < 6; turn += 1) await new Promise<void>(resolve => queueMicrotask(resolve)) }

/** One browser: channels deliver to the other pages, locks queue, the mute is shared, a clock that tests move. */
const browser = () => {
  const channels = new Map<string, Set<{ onmessage: ((event: { readonly data: unknown }) => void) | null }>>()
  const locks = new Map<string, Array<{ granted: () => Promise<void>; settle: () => void; fail: (error: Error) => void }>>()
  const grant = (name: string): void => {
    const head = locks.get(name)?.[0]
    if (head !== undefined) void head.granted().then(() => { locks.get(name)!.shift(); head.settle(); grant(name) })
  }
  let muted = false
  const watchers = new Set<() => void>()
  let clock = 0
  const beats = new Set<() => void>()
  const page = (options: { readonly allowed: boolean }) => {
    // What the page's speaker gives out, each change once: a tone, a ring-back or null (silent).
    const played: Array<string | null> = []
    let current: string | null = null
    const hear = (next: string | null): void => { if (next !== current) { current = next; played.push(next) } }
    let allowed = options.allowed
    let changed: (() => void) | null = null
    const audio: AlarmAudio = {
      allowed: () => allowed,
      unlock: async () => { if (!allowed) { allowed = true; changed?.() } },
      sound: tone => { if (tone !== null || current !== 'ringback') hear(tone) },
      ringBack: () => hear('ringback'),
      silence: () => hear(null),
      close: () => {},
    }
    const ports: AlarmSoundPorts = {
      channel: name => {
        const set = channels.get(name) ?? new Set()
        channels.set(name, set)
        const self = {
          onmessage: null as ((event: { readonly data: unknown }) => void) | null,
          postMessage: (message: unknown) => { for (const other of [...set]) if (other !== self) queueMicrotask(() => other.onmessage?.({ data: structuredClone(message) })) },
          close: () => { set.delete(self) },
        }
        set.add(self)
        return self
      },
      lock: (name, signal, granted) => new Promise<void>((settle, fail) => {
        const queue = locks.get(name) ?? []
        locks.set(name, queue)
        const entry = { granted, settle, fail }
        queue.push(entry)
        signal.addEventListener('abort', () => { const at = queue.indexOf(entry); if (at > 0) { queue.splice(at, 1); fail(new Error('aborted')) } })
        if (queue.length === 1) grant(name)
      }),
      mute: {
        muted: () => muted,
        set: next => { muted = next; for (const watcher of watchers) watcher() },
        watch: next => { watchers.add(next); return () => watchers.delete(next) },
      },
      audio: next => { changed = next; return audio },
      now: () => clock,
      every: callback => { beats.add(callback); return () => beats.delete(callback) },
    }
    const views: AlarmSoundView[] = []
    const sound = createAlarmSound({ name: 'w:run-1', ports, onView: view => views.push(view) })
    return { sound, played, views, view: () => views.at(-1) ?? { kind: 'quiet' } }
  }
  const tick = async (ms: number): Promise<void> => { clock += ms; for (const beat of [...beats]) beat(); await flush() }
  return { page, tick }
}

describe('one Run, several pages of one browser', () => {
  test('one page sounds what is due, every page shows it, and the sound ends when nothing is due', async () => {
    const lab = browser()
    const [a, b] = [lab.page({ allowed: true }), lab.page({ allowed: true })]
    a.sound.update({ tone: 'warning', ringBack: false })
    b.sound.update({ tone: 'warning', ringBack: false })
    await flush()
    expect(a.played).toEqual(['warning'])
    expect(b.played).toEqual([])
    expect([a.view(), b.view()]).toEqual([{ kind: 'sounding', tone: 'warning' }, { kind: 'sounding', tone: 'warning' }])
    a.sound.update({ tone: 'alarm', ringBack: false })
    b.sound.update({ tone: 'alarm', ringBack: false })
    a.sound.update({ tone: null, ringBack: false })
    b.sound.update({ tone: null, ringBack: false })
    expect(a.played).toEqual(['warning', 'alarm', null])
    expect([a.view(), b.view()]).toEqual([{ kind: 'quiet' }, { kind: 'quiet' }])
  })

  test('the mute holds the sound back on every page and changes nothing else; a press again sounds it', async () => {
    const lab = browser()
    const [a, b] = [lab.page({ allowed: true }), lab.page({ allowed: true })]
    for (const page of [a, b]) page.sound.update({ tone: 'alarm', ringBack: false })
    await flush()
    b.sound.press()
    expect(a.played).toEqual(['alarm', null])
    expect([a.view(), b.view()]).toEqual([{ kind: 'muted', tone: 'alarm' }, { kind: 'muted', tone: 'alarm' }])
    // A new alarm while muted is held back too, and the control stays: the page never looks like a quiet plant.
    for (const page of [a, b]) page.sound.update({ tone: 'alarm', ringBack: false })
    expect(a.played.at(-1)).toBeNull()
    a.sound.press()
    await flush()
    expect(a.played.at(-1)).toBe('alarm')
    expect(b.view()).toEqual({ kind: 'sounding', tone: 'alarm' })
  })

  test('a page the browser does not let sound asks for a press, unless another page sounds; its press lets it sound', async () => {
    const lab = browser()
    const framed = lab.page({ allowed: false })
    framed.sound.update({ tone: 'caution', ringBack: false })
    await flush()
    expect(framed.view()).toEqual({ kind: 'blocked', tone: 'caution' })
    framed.sound.press()
    await flush()
    expect(framed.played).toEqual(['caution'])
    expect(framed.view()).toEqual({ kind: 'sounding', tone: 'caution' })

    const other = browser()
    const [main, blocked] = [other.page({ allowed: true }), other.page({ allowed: false })]
    for (const page of [main, blocked]) page.sound.update({ tone: 'warning', ringBack: false })
    await other.tick(1_000)
    expect(blocked.view()).toEqual({ kind: 'sounding', tone: 'warning' })
    expect(blocked.played).toEqual([])
  })

  test('a page out of sight leaves the sound to a page in sight', async () => {
    const lab = browser()
    const [a, b] = [lab.page({ allowed: true }), lab.page({ allowed: true })]
    for (const page of [a, b]) page.sound.update({ tone: 'warning', ringBack: false })
    await flush()
    a.sound.rest(true)
    await flush()
    expect(a.played.at(-1)).toBeNull()
    expect(b.played).toEqual(['warning'])
  })

  test('a ring-back sounds once on the holder, never over an alarm, and a cascade of returns rings once', async () => {
    const lab = browser()
    const a = lab.page({ allowed: true })
    a.sound.update({ tone: null, ringBack: true })
    await flush()
    a.sound.update({ tone: null, ringBack: true })
    expect(a.played).toEqual(['ringback'])
    await lab.tick(RING_BACK_EVERY_MS)
    a.sound.update({ tone: 'caution', ringBack: true })
    expect(a.played).toEqual(['ringback', 'caution'])
  })
})

describe('a Run page from its alert rows', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 6, 12, 4, 0, seconds)).toISOString()
  const alert = (id: string, facets: Partial<AlertState> = {}): AlertState => alertStateSchema.parse({
    id, kind: 'test', severity: 'critical', priority: 'alarm', message: id, raisedAt: at(0), acknowledged: false, clock: 'simulation', ...facets,
  })
  const rowsOf = (...alerts: ReadonlyArray<AlertState>) =>
    alertRows([{ id: 'plant:1' as ObjectId, packId: 'plant' as PackId, lifecycle: 'active' as const, alerts }], () => ({ label: 'Unit 1', categoryId: 'unit' }))

  const harness = () => {
    const due: Array<{ readonly tone: string | null; readonly ringBack: boolean }> = []
    let clock = 0
    const timers: Array<{ readonly at: number; readonly callback: () => void; cancelled: boolean }> = []
    let apply: ((facts: ReadonlyMap<string, AnnunciatedFact>) => void) | null = null
    let wanted: () => boolean = () => false
    const page = createRunAlarmSound({
      sound: { update: next => due.push(next), rest: () => {}, press: () => {}, gesture: () => {}, stop: () => {} },
      poll: config => { apply = config.apply; wanted = config.wanted; return { stop: () => {} } },
      now: () => clock,
      later: (callback, ms) => { const timer = { at: clock + ms, callback, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true } },
    })
    const advance = (ms: number): void => {
      clock += ms
      for (const timer of timers.filter(each => !each.cancelled && each.at <= clock)) { timer.cancelled = true; timer.callback() }
    }
    return { page, due, advance, answer: (facts: ReadonlyMap<string, AnnunciatedFact>) => apply!(facts), wanted: () => wanted() }
  }

  test('a new alarm waits for the sample\'s word, sounds unless it is expected, and sounds regardless once the wait runs out', () => {
    const page = harness()
    page.page.update(rowsOf(alert('a')))
    expect(page.wanted()).toBe(true)
    expect(page.due.at(-1)).toEqual({ tone: null, ringBack: false })
    page.answer(new Map([['plant:1|a', { raisedAt: at(0), expected: false }]]))
    expect(page.due.at(-1)?.tone).toBe('alarm')
    // Its word that the alarm is news stands while the alarm does: the page reads the sample no more for it.
    expect(page.wanted()).toBe(false)

    const expected = harness()
    expected.page.update(rowsOf(alert('b')))
    expected.answer(new Map([['plant:1|b', { raisedAt: at(0), expected: true }]]))
    expect(expected.due.at(-1)?.tone).toBeNull()
    // An expected alarm is news again once its window runs out: the page reads on.
    expect(expected.wanted()).toBe(true)

    const unanswered = harness()
    unanswered.page.update(rowsOf(alert('c')))
    unanswered.advance(ANNUNCIATION_WAIT_MS)
    expect(unanswered.due.at(-1)?.tone).toBe('alarm')
  })

  test('a return to normal rings back only after the first read, never for one already returned when the page opened', () => {
    const page = harness()
    const word = new Map([['plant:1|a', { raisedAt: at(0), expected: false }], ['plant:1|b', { raisedAt: at(0), expected: false }]])
    page.page.update(rowsOf(alert('a', { returned: true }), alert('b', { acknowledged: true })))
    page.answer(word)
    expect(page.due.some(each => each.ringBack)).toBe(false)
    page.page.update(rowsOf(alert('a', { returned: true }), alert('b', { returned: true })))
    expect(page.due.at(-1)).toEqual({ tone: null, ringBack: true })
  })
})
