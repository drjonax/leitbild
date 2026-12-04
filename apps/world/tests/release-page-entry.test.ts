import { describe, expect, test } from 'bun:test'
import { moduleScriptPaths, servedPageOf } from '../src/ui/release/page-entry.ts'

// What a page's HTML says about the code a reload would run (ui/release/page-entry.ts).

const built = (entry: string) => `<!doctype html><html><head><meta charset="UTF-8" />
  <script type="module" crossorigin src="${entry}"></script>
  <link rel="modulepreload" crossorigin href="/assets/world/chunk-Ab12.js">
  <link rel="stylesheet" crossorigin href="/assets/world/main-Cd34.css">
</head><body><div id="app"></div></body></html>`

describe('the code a page\'s HTML names', () => {
  test('a built page names its one entry chunk, resolved against the page\'s address', () => {
    expect(moduleScriptPaths(built('/assets/world/main-Own00001.js'), 'https://leitbild.test/world/run?x=1')).toEqual(['/assets/world/main-Own00001.js'])
    expect(moduleScriptPaths(built('./assets/world/main-Own00001.js'), 'https://leitbild.test/world/')).toEqual(['/world/assets/world/main-Own00001.js'])
  })

  test('its own entry, another, or no module script at all', () => {
    const at = 'https://leitbild.test/world/run'
    expect(servedPageOf(built('/assets/world/main-Own00001.js'), at, '/assets/world/main-Own00001.js')).toBe('own')
    expect(servedPageOf(built('/assets/world/main-Next0001.js'), at, '/assets/world/main-Own00001.js')).toBe('other')
    // A proxy's error page, or an empty answer, names none: it is not the page's HTML.
    expect(servedPageOf('<html><body>Bad gateway</body></html>', at, '/assets/world/main-Own00001.js')).toBe('unread')
    expect(servedPageOf('<script src="/legacy.js"></script>', at, '/assets/world/main-Own00001.js')).toBe('unread')
  })

  test('a development page names its entry module beside Vite\'s client, and is its own', () => {
    const html = `<script type="module" src="/@vite/client"></script>\n<script type="module" src="/src/ui/main.ts"></script>`
    expect(servedPageOf(html, 'http://127.0.0.1:5173/', '/src/ui/main.ts')).toBe('own')
  })
})
