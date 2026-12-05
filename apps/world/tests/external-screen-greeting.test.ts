import { describe, expect, test } from 'bun:test'
import { RESERVED_WORKSPACE, newWorkspaceId } from '@leitbild/contracts'
import { createScreenGreeting, GREETING_PROTOCOL, onUnusedEscape, parseSiteMessage, screenParentOrigin, statusText } from '../src/ui/external-screen/greeting.ts'
import { readExternalScreen } from '../src/ui/external-screen/screen-address.ts'
import { startRefusal, viewRefusal } from '../src/ui/external-screen/refusal-text.ts'
import { SHARED_SCREENS_SENTENCES } from '../src/core/external-screens.ts'
import { sharedScreensOtherScenario, sharedScreensRealtimeOnly } from '../src/core/simulation-runs/shared-screens.ts'
import { endDragsOnLeave } from '../src/ui/map/end-drags.ts'
import { parseDisplayFrameMessage } from '../src/ui/embed/display-frame-protocol.ts'
import { createViewHost, type ReceivedMessage } from '../src/ui/embed/view-host.ts'
import { routeForSurface } from '../src/ui/surface-route.ts'
import { themeAfterStorageChange, themeFromAddress, themeQuery, themeStorageKey } from '../src/ui/theme.ts'

const run = `run-ext-${'o4rixhaipecaxyubndzqtwzkax'}`
const site = 'https://synergon.mightwork.ai'

const fakeSite = () => {
  const posted: Array<{ readonly message: Record<string, unknown>; readonly origin: string }> = []
  const parent = { postMessage: (message: unknown, origin: string) => { posted.push({ message: message as Record<string, unknown>, origin }) } }
  let receive: ((event: { readonly origin: string; readonly source: unknown; readonly data: unknown }) => void) | null = null
  const listening = { stopped: false }
  const ports = { parent, parentOrigin: site, listen: (next: typeof receive & {}) => { receive = next; return () => { listening.stopped = true } } }
  const send = (data: unknown, from: { readonly origin?: string; readonly source?: unknown } = {}) => receive!({ origin: from.origin ?? site, source: 'source' in from ? from.source : parent, data })
  return { posted, ports, send, listening, parent }
}

describe('the greeting with the site that frames an external screen', () => {
  test('ready, hello answered with the status and taken as rate and use, rate, use and leave, each with the protocol, to the exact origin', () => {
    const { posted, ports, send, listening } = fakeSite()
    const rates: number[] = [], uses: boolean[] = []
    const greeting = createScreenGreeting({ ports, run, view: 'dashboard', onRate: fps => rates.push(fps), onUse: active => uses.push(active) })
    greeting.status('starting')
    expect(posted).toEqual([])
    greeting.start()
    expect(posted).toEqual([{ message: { protocol: GREETING_PROTOCOL, type: 'ready', v: 1, pixels: false, operable: true }, origin: site }])
    send({ protocol: GREETING_PROTOCOL, type: 'hello', width: 1280, height: 720, fps: 30, use: false })
    expect(posted.at(-1)).toEqual({ message: { protocol: GREETING_PROTOCOL, type: 'status', state: 'starting', run, view: 'dashboard' }, origin: site })
    greeting.status('live')
    greeting.status('live')
    expect(posted.filter(entry => entry.message.type === 'status').map(entry => entry.message.state)).toEqual(['starting', 'live'])
    send({ protocol: GREETING_PROTOCOL, type: 'rate', fps: 0 })
    send({ protocol: GREETING_PROTOCOL, type: 'rate', fps: 30 })
    send({ protocol: GREETING_PROTOCOL, type: 'use', active: true })
    send({ protocol: GREETING_PROTOCOL, type: 'use', active: false })
    // A frame loaded out of sight: its hello says rate 0.
    send({ protocol: GREETING_PROTOCOL, type: 'hello', width: 1280, height: 720, fps: 0, use: false })
    expect(rates).toEqual([30, 0, 30, 0])
    expect(uses).toEqual([false, true, false, false])
    greeting.leave()
    expect(posted.at(-1)).toEqual({ message: { protocol: GREETING_PROTOCOL, type: 'leave' }, origin: site })
    greeting.status('refused', SHARED_SCREENS_SENTENCES.realtimeOnly)
    expect(posted.at(-1)?.message).toEqual({ protocol: GREETING_PROTOCOL, type: 'status', state: 'refused', run, view: 'dashboard', text: SHARED_SCREENS_SENTENCES.realtimeOnly })
    const told = posted.length
    greeting.status('refused', 'A later failure of the same start')
    expect(posted).toHaveLength(told)
    expect(posted.every(entry => entry.origin === site)).toBe(true)
    greeting.stop()
    expect(listening.stopped).toBe(true)
  })

  test('a message from another window, another origin, another protocol or of the wrong shape is ignored', () => {
    const { posted, ports, send } = fakeSite()
    const rates: number[] = []
    const uses: boolean[] = []
    const greeting = createScreenGreeting({ ports, run, view: null, onRate: fps => rates.push(fps), onUse: active => uses.push(active) })
    greeting.start()
    posted.length = 0
    send({ protocol: GREETING_PROTOCOL, type: 'rate', fps: 0 }, { origin: 'https://evil.example' })
    send({ protocol: GREETING_PROTOCOL, type: 'rate', fps: 0 }, { source: {} })
    send({ type: 'rate', fps: 0 })
    send({ protocol: 'live-surfaces/2', type: 'rate', fps: 0 })
    send({ protocol: GREETING_PROTOCOL, type: 'rate', fps: -1 })
    send({ protocol: GREETING_PROTOCOL, type: 'use', active: 'yes' })
    send({ protocol: GREETING_PROTOCOL, type: 'hello', fps: -1 })
    send({ protocol: GREETING_PROTOCOL, type: 'hello', use: 'yes' })
    send('rate 0')
    expect(rates).toEqual([])
    expect(uses).toEqual([])
    expect(posted).toEqual([])
    // A screen whose address names no valid view says none in its status.
    send({ protocol: GREETING_PROTOCOL, type: 'hello', width: 1280, height: 720, fps: 30, use: false })
    expect(posted).toEqual([{ message: { protocol: GREETING_PROTOCOL, type: 'status', state: 'starting', run }, origin: site }])
  })

  test('the site messages are read exactly; a hello that leaves out its rate or use is in sight at 30 and not operated', () => {
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'hello', width: 1280, height: 720, fps: 0, use: true })).toEqual({ type: 'hello', fps: 0, use: true })
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'hello' })).toEqual({ type: 'hello', fps: 30, use: false })
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'hello', width: 1280, use: true })).toEqual({ type: 'hello', fps: 30, use: true })
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'hello', fps: 10 })).toEqual({ type: 'hello', fps: 10, use: false })
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'rate', fps: 0 })).toEqual({ type: 'rate', fps: 0 })
    expect(parseSiteMessage({ protocol: GREETING_PROTOCOL, type: 'use', active: true })).toEqual({ type: 'use', active: true })
    for (const data of [null, [], { protocol: GREETING_PROTOCOL }, { protocol: GREETING_PROTOCOL, type: 'ready' }, { protocol: GREETING_PROTOCOL, type: 'rate', fps: Number.NaN }, { protocol: GREETING_PROTOCOL, type: 'rate', fps: Infinity }, { type: 'hello', fps: 30, use: false }, { protocol: GREETING_PROTOCOL, type: 'hello', fps: '30' }, { protocol: GREETING_PROTOCOL, type: 'hello', use: null }]) {
      expect(parseSiteMessage(data)).toBeNull()
    }
  })

  test('a status sentence is one line of at most 140 characters, without control or direction-override characters', () => {
    expect(statusText('Two\nlines\tand‮turned\u0007 ')).toBe('Two lines and turned')
    expect(statusText('x'.repeat(200))).toHaveLength(140)
  })

  test('only a listed site that frames the page is greeted: never a page of its own, Leitbild\'s own shell or another site', () => {
    const page = { framed: true, ownOrigin: 'https://leitbild.app', ancestorOrigins: undefined, referrer: 'https://synergon.mightwork.ai/' }
    expect(screenParentOrigin(page)).toBe(site)
    expect(screenParentOrigin({ ...page, referrer: 'http://localhost:4173/workspaces/x' })).toBe('http://localhost:4173')
    expect(screenParentOrigin({ ...page, ancestorOrigins: ['http://127.0.0.1:4173'], referrer: '' })).toBe('http://127.0.0.1:4173')
    expect(screenParentOrigin({ ...page, ancestorOrigins: ['https://evil.example'] })).toBeNull()
    expect(screenParentOrigin({ ...page, framed: false })).toBeNull()
    expect(screenParentOrigin({ ...page, referrer: 'https://leitbild.app/workspaces/x' })).toBeNull()
    expect(screenParentOrigin({ ...page, ownOrigin: 'http://localhost:43100', referrer: 'http://localhost:43100/workspaces/x' })).toBeNull()
    expect(screenParentOrigin({ ...page, referrer: '' })).toBeNull()
    expect(screenParentOrigin({ ...page, referrer: 'https://evil.example/' })).toBeNull()
  })

  test('Esc is unused when no listener of the key called preventDefault, whatever their order', () => {
    const listeners: Array<(event: Event) => void> = []
    const target = { addEventListener: (_: string, listener: (event: Event) => void) => { listeners.push(listener) }, removeEventListener: (_: string, listener: (event: Event) => void) => { listeners.splice(listeners.indexOf(listener), 1) } }
    const checks: Array<() => void> = []
    let left = 0
    const stop = onUnusedEscape(target as unknown as Window, () => { left++ }, check => { checks.push(check) })
    const press = (key: string, used: boolean) => {
      const event = { key, isComposing: false, defaultPrevented: false } as { key: string; isComposing: boolean; defaultPrevented: boolean }
      for (const listener of listeners) listener(event as unknown as Event)
      // A listener added later uses the key.
      if (used) event.defaultPrevented = true
      for (const check of checks.splice(0)) check()
    }
    press('Escape', true)
    press('Enter', false)
    expect(left).toBe(0)
    press('Escape', false)
    expect(left).toBe(1)
    stop()
    expect(listeners).toHaveLength(0)
  })
})

describe('an external screen\'s address', () => {
  const page = `/workspaces/${RESERVED_WORKSPACE.id}/world/runs/${run}`
  test('names an item and view of the list, which name the surface; its theme is applied', () => {
    expect(readExternalScreen({ pathname: page, search: '?item=offsite-power&view=map&theme=dark' })).toMatchObject({ kind: 'screen', item: { item: 'offsite-power' }, view: { id: 'map', surface: 'map:run' }, theme: 'dark' })
    expect(readExternalScreen({ pathname: page, search: '?item=offsite-power&view=unit-1' })).toMatchObject({ kind: 'screen', theme: null })
    expect(routeForSurface('map:run')).toEqual({ kind: 'surface', surface: { kind: 'map' } })
    expect(routeForSurface('display:dashboard')).toEqual({ kind: 'surface', surface: { kind: 'dashboard' } })
    expect(routeForSurface('')).toEqual({ kind: 'unknown', text: '' })
  })
  test('one that names nothing of the list is refused with a sentence; other Run pages are no external screens', () => {
    expect(readExternalScreen({ pathname: page, search: '?item=nothing&view=map' })).toEqual({ kind: 'refused', reason: 'Leitbild has nothing to show under this name.' })
    expect(readExternalScreen({ pathname: page, search: '?item=' })).toMatchObject({ kind: 'refused' })
    // Leitbild's own shell opens an external Run's page with a surface and no item (after a top-level open): that is
    // an ordinary surface page of the Run, not another site's screen.
    expect(readExternalScreen({ pathname: page, search: '' })).toBeNull()
    expect(readExternalScreen({ pathname: page, search: '?surface=display%3Adashboard' })).toBeNull()
    expect(readExternalScreen({ pathname: page, search: '?item=offsite-power&view=nope' })).toMatchObject({ kind: 'refused' })
    expect(readExternalScreen({ pathname: `/workspaces/${RESERVED_WORKSPACE.id}/world/runs/run-${crypto.randomUUID()}`, search: '?item=offsite-power' })).toBeNull()
    expect(readExternalScreen({ pathname: `/workspaces/${newWorkspaceId()}/world/runs/${run}`, search: '?item=offsite-power' })).toBeNull()
  })
  test('the theme passes on to the display pages it frames', () => {
    expect(themeFromAddress('?theme=dark')).toBe('dark')
    expect(themeFromAddress('?theme=blue')).toBeNull()
    expect(themeQuery('?item=x&theme=light')).toBe('?theme=light')
    expect(themeQuery('')).toBe('')
  })
  test('a choice made on a screen is kept apart from the reader\'s own, and every screen follows it', () => {
    expect(themeStorageKey(null)).toBe('leitbild.theme')
    expect(themeStorageKey('dark')).toBe('leitbild.screen-theme')
    expect(themeStorageKey('light')).toBe('leitbild.screen-theme')
    // A screen follows the screens' choice, whatever its address asked for, and returns to the address when the choice goes.
    expect(themeAfterStorageChange({ key: 'leitbild.screen-theme', newValue: 'light' }, 'dark')).toBe('light')
    expect(themeAfterStorageChange({ key: 'leitbild.screen-theme', newValue: null }, 'dark')).toBe('dark')
    expect(themeAfterStorageChange({ key: 'leitbild.screen-theme', newValue: 'blue' }, 'light')).toBe('light')
    // It never follows the reader's own Leitbild theme, and a Leitbild page never follows a screen's.
    expect(themeAfterStorageChange({ key: 'leitbild.theme', newValue: 'light' }, 'dark')).toBeNull()
    expect(themeAfterStorageChange({ key: 'leitbild.screen-theme', newValue: 'dark' }, null)).toBeNull()
    expect(themeAfterStorageChange({ key: 'leitbild.theme', newValue: 'dark' }, null)).toBe('dark')
    expect(themeAfterStorageChange({ key: null, newValue: null }, 'dark')).toBeNull()
  })
})

describe('operating an external screen', () => {
  test('a display reports an Esc it did not use to its window, which an external screen turns into leave', () => {
    expect(parseDisplayFrameMessage({ type: 'world:display-escape' })).toEqual({ type: 'world:display-escape' })
    expect(parseDisplayFrameMessage({ type: 'world:display-escape', extra: 1 })).toBeNull()
    const posted: unknown[] = []
    let receive: ((message: ReceivedMessage) => void) | null = null
    const parent = { postMessage: (message: unknown) => { posted.push(message) } }
    const host = createViewHost({ parent, origin: 'https://leitbild.app', listen: next => { receive = next; return () => {} }, refused: () => {} })
    host.escape()
    expect(posted).toEqual([])
    host.listen()
    receive!({ origin: 'https://leitbild.app', source: parent, data: { type: 'world:display-frame', shown: true, zoom: 1 } })
    posted.length = 0
    expect(host.back()).toBe(false)
    host.escape()
    expect(posted).toEqual([{ type: 'world:display-escape' }])
  })

  test('a map drag ends when the pointer leaves the page, is cancelled or the page loses focus; no drag, nothing stops', () => {
    const target = () => {
      const listeners = new Map<string, Set<(event: Event) => void>>()
      return {
        addEventListener: (type: string, listener: (event: Event) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener) },
        removeEventListener: (type: string, listener: (event: Event) => void) => { listeners.get(type)?.delete(listener) },
        fire: (type: string, event: Partial<PointerEvent> = {}) => { for (const listener of listeners.get(type) ?? []) listener(event as Event) },
        count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
      }
    }
    const surface = target(), page = target(), win = target()
    let stops = 0
    const stop = endDragsOnLeave({ surface, page, window: win, stop: () => { stops++ } })
    page.fire('pointerleave')
    win.fire('blur')
    expect(stops).toBe(0)
    for (const end of [() => page.fire('pointerleave'), () => win.fire('pointercancel'), () => win.fire('blur'), () => surface.fire('lostpointercapture')]) {
      surface.fire('pointerdown', { button: 0, pointerType: 'mouse' })
      end()
    }
    expect(stops).toBe(4)
    surface.fire('pointerdown', { button: 0, pointerType: 'mouse' })
    win.fire('pointerup')
    page.fire('pointerleave')
    surface.fire('pointerdown', { button: 2, pointerType: 'mouse' })
    page.fire('pointerleave')
    expect(stops).toBe(4)
    stop()
    expect(surface.count() + page.count() + win.count()).toBe(0)
  })
})

describe('what an external screen tells the site when it cannot show its view', () => {
  test('a plain sentence for people, never a raw error; World\'s refusal sentences pass on as they are', () => {
    expect(startRefusal('map', 'AJAXError: Service Unavailable (503): /map/tiles/current/9/272/150.mvt')).toBe('The map could not load its tiles.')
    expect(startRefusal('simulation-run', 'simulation run join failed: 500')).toBe('Leitbild could not open the simulation for this screen.')
    for (const sentence of Object.values(SHARED_SCREENS_SENTENCES)) expect(startRefusal('simulation-run', sentence)).toBe(sentence)
    expect(startRefusal('snapshot', undefined)).toBe('Leitbild could not load the simulation for this screen.')
    expect(viewRefusal('display')).toBe('This display could not be shown.')
    expect(viewRefusal('surface')).toBe('This view is not available in this simulation.')
    // The server refuses with exactly these sentences.
    expect([sharedScreensOtherScenario().message, sharedScreensRealtimeOnly().message]).toEqual(Object.values(SHARED_SCREENS_SENTENCES))
    for (const step of ['route', 'interface', 'simulation-run', 'snapshot', 'map', 'objects', 'realtime', 'ready'] as const) {
      const sentence = startRefusal(step, 'TypeError: x is undefined at /assets/world/index.js')
      expect(sentence).toMatch(/^[A-Z][^:/]*\.$/)
      expect(sentence.length).toBeLessThanOrEqual(140)
    }
  })
})
