import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const uiRoot = join(import.meta.dir, '..', 'src', 'ui')
const mapRuntime = readFileSync(join(uiRoot, 'map-runtime', 'map-runtime.ts'), 'utf8')

const uiSources = (dir: string): readonly string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return entry === 'dist' ? [] : uiSources(path)
    return /\.(ts|svelte)$/.test(entry) ? [path] : []
  })

describe('operational map workers', () => {
  test('the page has one MapLibre worker in every browser, set before the map takes the worker pool', () => {
    const configure = mapRuntime.slice(mapRuntime.indexOf('const configureMapLibreWorker'), mapRuntime.indexOf('const containerDetails'))
    expect(configure).toContain('setWorkerCount(1)')
    expect(mapRuntime.indexOf('configureMapLibreWorker()')).toBeLessThan(mapRuntime.indexOf('new MapLibre(mapOptions)'))
  })
})

describe('operational map drawing buffers', () => {
  test('the deck overlay keeps no preserved drawing buffer', () => {
    expect(mapRuntime).toContain('deviceProps: { webgl: { preserveDrawingBuffer: false } }')
  })

  test('no World page code reads a drawn canvas back, which a buffer without a kept copy would need', () => {
    // A WebGL canvas without a preserved buffer reads back only inside the task that drew it. The one reader in the UI
    // is the map symbol kit's own 2D canvas, which rasterises icon artwork (map-symbols.ts).
    const readers = uiSources(uiRoot)
      .filter(file => /\b(toDataURL|toBlob|readPixels|captureStream)\s*\(/.test(readFileSync(file, 'utf8')))
      .map(file => relative(uiRoot, file))
    expect(readers).toEqual(['map-runtime/map-symbols.ts'])
  })
})
