import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = (path: string): string => readFileSync(join(import.meta.dir, '..', 'src', path), 'utf8')

// The Run page as another site's screen (ui/external-screen/). The greeting, the address and the Esc rule have
// their own unit tests (external-screen-greeting.test.ts); these hold the page to using them.
describe('the Run page as an external screen', () => {
  const route = source('ui/routes/ControlSurfaceRoute.svelte')
  const markup = route.slice(route.indexOf('</script>'))
  const window = source('ui/process-display/DisplayWindow.svelte')
  const frame = source('ui/process-display/DisplayFrame.svelte')

  test('an external screen\'s Run is ensured first, then joined, so a new Run costs no failed join', () => {
    const join = route.slice(route.indexOf('const joinSimulationRun = async'), route.indexOf('const resetScenario = async'))
    expect(join.match(/ensureExternalRun\(/g)).toHaveLength(1)
    expect(join).toMatch(/if \(screenView !== null\) await ensureExternalRun\(id, screenView\.item\.item\)\s*try \{\s*\/\/[^\n]*\n\s*body = await \(sharesRunConnection \? joinSimulationRunShared\(id, browserSharedRunSocketPorts\(\)\) : joinSimulationRunClient\(id\)\)/)
    expect(join).not.toContain("'simulation_run_not_found'")
    // No role picker: the item names the roles a screen plays.
    expect(join).toMatch(/if \(externalScreen !== null\) throw err\s*if \(code !== 'role_required' && code !== 'unknown_role'\) throw err\s*await openRolePicker\(id\)/)
    expect(join).toContain('if (screenView !== null) requestedRoleIds = screenView.item.roles ?? null')
  })

  test('the site hears plain sentences, and live once the surface is ready even while it is out of sight', () => {
    expect(route).toContain("screenGreeting?.status('refused', startRefusal(failed.id, failed.error))")
    expect(route).toContain("screenGreeting?.status('refused', viewRefusal('display'))")
    expect(route).toContain("externalScreen?.kind === 'refused' ? externalScreen.reason : viewRefusal('surface')")
    expect(route.match(/status\('refused'/g)).toHaveLength(4)
    expect(route).toContain("if (surfaceOpens && (screenPaused || (mapSurface && mapReady) || (surfacePresentation?.kind === 'procedures' && surfaceProcedureWindowId !== null))) untrack(screenShown)")
  })

  test('opened on its own, an external screen ensures its Run before the Host\'s page opens it', () => {
    expect(route).toMatch(/if \(screenView === null\) window\.location\.replace\(target\)\s*else void ensureExternalRun\(route\.simulationRunId, screenView\.item\.item\)\.then\(\s*\(\) => window\.location\.replace\(target\),/)
  })

  test('the navigation and zoom of the display window show only while a person operates the screen', () => {
    expect(route).toContain('const screenChromeless = $derived(externalScreen !== null && !screenUsing)')
    expect(route).toContain('onUse: active => { screenUsing = active; noteScreenInUse(active) },')
    expect(markup).toContain('chromeless={screenChromeless}')
    expect(window).toMatch(/\{#if !chromeless\}\s*<!-- ←\/→\/Home\/End step[^>]*-->\s*<!--[^>]*-->\s*<div class="display-window-nav"/)
    expect(window).toMatch(/\{#if !chromeless\}\s*<div class="display-window-zoom"/)
    expect(window).toContain("{#if !chromeless && (tier === 'wide' || tier === 'medium')}")
  })

  test('out of sight the displays stop sampling and the page stops polling the clock', () => {
    expect(route).toMatch(/onRate: fps => \{\s*screenPaused = fps === 0\s/)
    expect(markup).toContain('paused={screenPaused}')
    expect(window).toMatch(/\{onEscape\}\s*\{paused\}/)
    expect(frame).toContain("const presentation: DisplayFramePresentation = { type: 'world:display-frame', shown: shown && !paused,")
    expect(route).toContain('const id = window.setInterval(() => { if (!screenPaused) void refreshExecution() }, 1_000)')
    expect(route).toContain('wanted: () => !screenPaused && simulationRunId !== null,')
  })

  test('out of sight the page changes nothing and asks nothing: events wait, the map, procedures and window tools rest', () => {
    expect(route).toContain('if (screenPaused) { holdWhilePaused(parsed); return }')
    expect(route).toContain('else for (const batch of batches) applyRunEvents(batch)')
    expect(markup.match(/paused=\{screenPaused\}/g)?.length).toBeGreaterThanOrEqual(3)
    expect(source('ui/OperationalMap.svelte').match(/active: \(\) => !document\.hidden && !paused,/g)).toHaveLength(2)
    expect(source('packs/process-plant/ui/displays/WindowTools.svelte')).toContain('const timer = setInterval(() => { if (!paused) void read() }, PROPOSALS_EVERY_MS)')
    expect(source('ui/procedures/ProcedureSystemModal.svelte')).toMatch(/\$effect\(\(\) => \{\s*if \(!checkRequest \|\| paused\) return\s*return sampleEvery\(checkSamples, \(\) => \{ void refreshVisibleCheck\?\.\(\) \}\)\s*\}\)/)
    expect(markup).toContain('<WorldStatusLine {clock} paused={screenPaused}')
    expect(source('ui/WorldStatusLine.svelte')).toContain('return wakeWorldClockAtChange(sampler, clock, paused, () => { wakes += 1 })')
  })

  test('out of sight the page draws nothing and its Run\'s channel rests; its displays\' animations stand', () => {
    expect(route).toContain('const pageRest = createPageRest(window)')
    expect(route).toMatch(/screenPaused = fps === 0\s*if \(screenPaused\) pageRest\.rest\(\)\s*else pageRest\.wake\(\)\s*\/\/[^\n]*\n\s*realtimeConnection\.rest\(screenPaused\)/)
    const host = source('ui/embed/view-host.ts')
    expect(host).toContain('const animations = createAnimationRest(document)')
    expect(host).toMatch(/setVisible: visible => \{\s*if \(visible\) animations\.wake\(\)\s*else animations\.rest\(\)\s*config\.setVisible\(visible\)/)
    // Unseen, a vignette's footer clock wakes for nothing (stale-watch.ts).
    expect(source('ui/embed/vignette/Vignette.svelte')).toMatch(/const setVisible = \(visible: boolean\): void => \{\s*stale\.setSeen\(visible\)\s*session\.setVisible\(visible\)/)
    expect(source('ui/embed/vignette/stale-watch.ts')).toContain('if (!seen || shown === null) return')
  })

  test('a display or procedures surface loads its window code while the page joins the Run', () => {
    expect(route).toMatch(/preloadOperationalMapModule\(\)\s*preloadSurfaceWindow\(\)\s*void joinSimulationRun\(\)/)
    expect(route).toContain("const load = kind === 'display' || kind === 'dashboard' ? loadDisplayWindow : kind === 'procedures' ? loadProcedureSystemModal : null")
  })

  test('the screens of one Run without roles share its live connection and its clock read', () => {
    expect(route).toContain('const sharesRunConnection = screenView !== null && screenView.item.roles === undefined && browserSharesRunSockets()')
    expect(route).toContain('{ openSocket: url => createSharedRunSocket(url, browserSharedRunSocketPorts()) }')
    expect(route).toMatch(/const executionPoll = sharesRunConnection\s*\? createSharedPoll\(/)
    expect(route).toContain('body = await (sharesRunConnection ? joinSimulationRunShared(id, browserSharedRunSocketPorts()) : joinSimulationRunClient(id))')
  })

  test('an Esc nothing used leaves, from the page or from inside a display; the Assistant is never offered', () => {
    expect(route).toContain('stopLeaving = onUnusedEscape(window, () => greeting.leave())')
    expect(markup).toContain('onEscape={() => screenGreeting?.leave()}')
    expect(frame).toMatch(/if \(message\.type === 'world:display-escape'\) \{\s*onEscape\(\)/)
    expect(markup).toContain('openAssistant={runAssistantOffered && simulationRunId !== null && externalScreen === null ? openRunAssistant : null}')
    expect(markup).toContain('openChat={runAssistantOffered && simulationRunId !== null && externalScreen === null ? openRunAssistant : undefined}')
  })

  test('the page greets only the parent the server lets frame it, and its theme comes from the address', () => {
    expect(route).toContain('screenParentOrigin({ framed: window.parent !== window, ownOrigin: location.origin, ancestorOrigins: location.ancestorOrigins, referrer: document.referrer })')
    expect(route).toContain('const addressTheme = screenView?.theme ?? null')
    expect(route).toContain('const nextTheme = initialTheme(addressTheme)')
    // The map's switch keeps its choice apart on a screen, and every screen of the browser follows it at once.
    expect(route).toContain('theme = toggleThemeMode(addressTheme)')
    expect(route).toContain("window.addEventListener('storage', followStoredTheme)")
    expect(route).toContain("window.removeEventListener('storage', followStoredTheme)")
    expect(source('ui/embed/main.ts')).toContain('const theme = themeAfterStorageChange(event, addressTheme)')
    expect(frame).toContain('${embeddedViewPath(envelope)}${themeQuery(location.search)}${embeddedViewFragment(envelope)}')
    for (const page of ['ui/index.html', 'ui/embed.html']) {
      expect(source(page)).toContain("const asked = valid(new URLSearchParams(location.search).get('theme'))")
      // Before startup too, a choice made on a screen wins over the address, and the reader's own is never read there.
      expect(source(page)).toContain("stored = valid(localStorage.getItem(asked ? 'leitbild.screen-theme' : 'leitbild.theme'))")
      expect(source(page)).toContain('const theme = stored ?? asked')
    }
  })

  test('framed by another site, nothing is posted for Leitbild\'s own shell: no guidance session, no display-window ready', () => {
    expect(route).toContain('if (!runId || !ready || externalScreen !== null) return\n    const session = untrack(() => createGuidanceSession({')
    expect(route).toContain('if (externalScreen === null) window.parent.postMessage(displayWindowReadyMessage(), location.origin)')
    // Every other post to the parent is behind a control an external screen does not offer.
    expect(route.match(/window\.parent\.postMessage\(/g)).toHaveLength(2)
    expect(route.match(/\{ parent: window\.parent, origin: location\.origin \}\)/g)).toHaveLength(2)
  })

  test('Esc that only closes a map hover card still leaves an external screen', () => {
    const map = source('ui/OperationalMap.svelte')
    expect(markup).toContain('hoverCardTakesEscape={externalScreen === null}')
    expect(map).toContain('hoverCardTakesEscape = true,')
    expect(map).toMatch(/else if \(!promptController\.dismiss\(\)\) \{\s*if \(!popupController\.dismiss\(\) \|\| !hoverCardTakesEscape\) return\s*\}\s*event\.preventDefault\(\)/)
  })
})
