import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newWorkspaceId } from '@leitbild/contracts'
import { createServer } from '../src/core/api/server.ts'
import { readServedUiBuild } from '../src/core/api/served-ui.ts'
import { entryScriptOf, servedEmbedOf, UI_EMBED_HEADER, UI_EMBED_NONE, type UiBuild } from '../src/core/ui-build.ts'
import { parseSimulationRunWebSocketMessage } from '../src/ui/simulation-run-events.ts'
import { configureActiveWorkspace } from '../src/ui/workspace-context.ts'
import { createRoleRunWorkspaces } from './fixtures/role-runs.ts'
import { waitForCondition } from './helpers.ts'

// World names the UI it serves to every page (core/ui-build.ts): read from its built pages once at start, sent in
// each realtime ready and in a header on a Run's presence, which display pages read every few seconds. A World with
// no built UI says in both places that it serves none.

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const uiBuild: UiBuild = { main: '/assets/world/main-Bq3x_9Zk.js', embed: '/assets/world/embed-Cw1-7aQe.js' }

/** A page as Vite builds it: the inline theme script, the entry, its preloads and style. */
const builtPage = (entry: string): string => `<!doctype html>
<html lang="en">
  <head>
    <script>(() => { document.documentElement.classList.toggle('dark', false) })()</script>
    <script type="module" crossorigin src="${entry}"></script>
    <link rel="modulepreload" crossorigin href="/assets/world/svelte-D2kq81Lx.js">
    <link rel="stylesheet" crossorigin href="/assets/world/main-C9x0aa1b.css">
  </head>
  <body><div id="app"></div></body>
</html>`

const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'world-ui-build-'))
  cleanups.push(async () => { await rm(dir, { recursive: true, force: true }) })
  return dir
}

describe('the UI build World serves', () => {
  test('is the one module script each built page names', () => {
    expect(entryScriptOf(builtPage(uiBuild.main), 'index.html')).toBe(uiBuild.main)
    expect(() => entryScriptOf('<script>void 0</script>', 'index.html')).toThrow('index.html names 0 module scripts')
    expect(() => entryScriptOf(`${builtPage(uiBuild.main)}<script type="module" src="${uiBuild.embed}"></script>`, 'index.html')).toThrow('index.html names 2 module scripts')
    expect(() => entryScriptOf('<script type="module" src="/main.ts"></script>', 'index.html')).toThrow('index.html names no built entry script under /assets/world: /main.ts')
    expect(() => entryScriptOf('<script type="module">import "/x.js"</script>', 'embed.html')).toThrow('embed.html names no built entry script under /assets/world: no src')
  })

  test('is read from the built pages; nothing built is none, half a build is refused', async () => {
    const dist = await tempDir()
    expect(await readServedUiBuild(dist)).toBeNull()
    await writeFile(join(dist, 'index.html'), builtPage(uiBuild.main))
    await expect(readServedUiBuild(dist)).rejects.toThrow('lacks embed.html')
    await writeFile(join(dist, 'embed.html'), builtPage(uiBuild.embed))
    expect(await readServedUiBuild(dist)).toEqual(uiBuild)
  })

  const startServer = async (build: UiBuild | null) => {
    const { workspaces, dataDir } = await createRoleRunWorkspaces()
    cleanups.push(async () => { await workspaces.shutdown(); await rm(dataDir, { recursive: true, force: true }) })
    const workspaceId = newWorkspaceId()
    await workspaces.provision(workspaceId)
    configureActiveWorkspace(workspaceId)
    const server = createServer({ workspaces, featuredDefinitions: { definitions: [], listed: [] }, port: 0, bindHost: '127.0.0.1', ...(build === null ? {} : { uiBuild: build }) })
    cleanups.push(async () => { await server.stop() })
    const base = `127.0.0.1:${server.port}/api/workspaces/${workspaceId}/world`
    const run = async (scenarioId: string) => await workspaces.withRuntime(workspaceId, async runtime => (await runtime.simulationRuns.create({ scenarioId })).id)
    const firstReady = async (url: string): Promise<string> => {
      const socket = new WebSocket(url)
      cleanups.push(async () => { socket.close() })
      const frames: string[] = []
      socket.onmessage = event => { frames.push(String(event.data)) }
      await waitForCondition('realtime ready', () => frames.some(frame => (JSON.parse(frame) as { type?: unknown }).type === 'realtime.ready'))
      return frames.find(frame => (JSON.parse(frame) as { type?: unknown }).type === 'realtime.ready')!
    }
    return { http: `http://${base}`, ws: `ws://${base}/ws`, run, firstReady }
  }

  test('rides on every realtime ready, with and without roles, and the page reads it there', async () => {
    const { ws, run, firstReady } = await startServer(uiBuild)
    const open = parseSimulationRunWebSocketMessage(await firstReady(`${ws}?simulationRun=${await run('open-run')}`))
    expect(open).toMatchObject({ type: 'realtime.ready', ui: uiBuild })
    expect(open?.type === 'realtime.ready' && open.inputSession !== undefined).toBe(true)
    const roled = parseSimulationRunWebSocketMessage(await firstReady(`${ws}?simulationRun=${await run('role-run')}&roles=dispatch`))
    expect(roled).toMatchObject({ type: 'realtime.ready', ui: uiBuild, perspective: { epoch: 1, roleIds: ['dispatch'] } })
  })

  test('names the embed page in a header on a Run\'s presence, and only there', async () => {
    const { http, run } = await startServer(uiBuild)
    const id = await run('open-run')
    const presence = await fetch(`${http}/simulation-runs/${id}/presence`)
    expect(presence.status).toBe(200)
    expect(presence.headers.get(UI_EMBED_HEADER)).toBe(uiBuild.embed)
    const read = await fetch(`${http}/simulation-runs/${id}`)
    expect(read.status).toBe(200)
    expect(read.headers.get(UI_EMBED_HEADER)).toBeNull()
  })

  test('a World with no built UI says it serves none, in every ready and on a Run\'s presence, and the page reads that', async () => {
    const { http, ws, run, firstReady } = await startServer(null)
    const id = await run('open-run')
    const presence = await fetch(`${http}/simulation-runs/${id}/presence`)
    expect(presence.headers.get(UI_EMBED_HEADER)).toBe(UI_EMBED_NONE)
    expect(servedEmbedOf(presence.headers.get(UI_EMBED_HEADER), 'Run status')).toBeNull()
    const open = await firstReady(`${ws}?simulationRun=${id}`)
    expect((JSON.parse(open) as Record<string, unknown>).ui).toBeNull()
    expect(parseSimulationRunWebSocketMessage(open)).toMatchObject({ type: 'realtime.ready', ui: null })
    const roled = await firstReady(`${ws}?simulationRun=${await run('role-run')}&roles=dispatch`)
    expect((JSON.parse(roled) as Record<string, unknown>).ui).toBeNull()
    expect(parseSimulationRunWebSocketMessage(roled)).toMatchObject({ type: 'realtime.ready', ui: null, perspective: { epoch: 1, roleIds: ['dispatch'] } })
  })

  test('a presence answer\'s header names the embed page or says World serves none; anything else is refused', () => {
    expect(servedEmbedOf(uiBuild.embed, 'Run status')).toBe(uiBuild.embed)
    expect(servedEmbedOf(UI_EMBED_NONE, 'Run status')).toBeNull()
    expect(() => servedEmbedOf(null, 'Run status')).toThrow('Run status names no UI World serves: Leitbild-Ui-Embed is missing')
    expect(() => servedEmbedOf('', 'Run status')).toThrow('Run status names no UI World serves: Leitbild-Ui-Embed is ')
    expect(() => servedEmbedOf('https://elsewhere.test/embed.js', 'Run status')).toThrow('Run status names no UI World serves')
  })
})
