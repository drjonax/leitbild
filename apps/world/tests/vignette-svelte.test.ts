import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from 'svelte/compiler'
import { glyphOf, type DeviceState, type FlowSymbol } from '../src/ui/embed/vignette/flow-symbols.ts'

// The vignette's components compile in runes mode with no warning (no
// accessibility, unused-style or reactivity warning slips in), and none uses
// a raw $effect: what runs once on mount runs in runOnMount.

const dir = join(import.meta.dir, '../src/ui/embed/vignette')
const files = [...new Bun.Glob('*.svelte').scanSync({ cwd: dir })].sort()

describe('vignette components', () => {
  test('every primitive B1 names is here', () => {
    expect(files).toEqual(expect.arrayContaining(['AlertsSection.svelte', 'GroupedValues.svelte', 'Readout.svelte', 'StateWord.svelte', 'TrendStrip.svelte', 'Vignette.svelte']))
  })

  test('every OpenBridge element and icon a vignette draws is defined by a bare import in the file that draws it, or in the frame\'s one loader (policy §5)', () => {
    const bareIn = (source: string): ReadonlySet<string> => new Set([...source.matchAll(/^\s*import '@oicl\/openbridge-webcomponents\/dist\/[^']*\/([a-z0-9-]+)\.js'$/gm)].map(match => match[1]!))
    const drawnIn = (source: string): ReadonlySet<string> => new Set([...source.matchAll(/<(ob[ci])-([a-z0-9-]+)/g)].map(match => (match[1] === 'obi' ? `icon-${match[2]}` : match[2]!)))
    // The loader keeps what every display needs: its tokens, its font and the frame's own mark. Every other element
    // comes with the file that draws it, so a display loads only the OpenBridge its sections draw.
    const loader = bareIn(readFileSync(join(dir, 'openbridge.ts'), 'utf8'))
    expect([...loader]).toEqual(['icon-ai'])
    const undefinedWhereDrawn = files.flatMap(file => {
      const source = readFileSync(join(dir, file), 'utf8')
      const bare = bareIn(source)
      const loaded = source.includes("import './openbridge.ts'")
      return [...drawnIn(source)].filter(module => !bare.has(module) && !(loaded && loader.has(module))).map(module => `${file}: ${module}`)
    })
    expect(undefinedWhereDrawn).toEqual([])
    const drawn = new Set(files.flatMap(file => [...drawnIn(readFileSync(join(dir, file), 'utf8'))]))
    expect([...drawn].sort()).toEqual(['alert-counter-item', 'alert-icon', 'alert-subsystem-counter', 'automation-badge', 'automation-button', 'automation-tank', 'badge', 'bar-horizontal', 'bus', 'button', 'card', 'heat-exchanger', 'icon-ai', 'icon-ai-pending', 'icon-button', 'icon-command-request', 'icon-drag-horizontal', 'icon-pin-google', 'icon-pin-selected-google', 'icon-resize-corner', 'readout-block', 'readout-list', 'readout-list-item', 'source', 'status-indicator', 'switch', 'transformer', 'valve-analog-two-way-icon'])
    // A flow device's glyph is chosen at run time (flow-symbols.ts glyphOf) and drawn by the flow drawing: every one it
    // can choose is defined there too.
    const bare = bareIn(readFileSync(join(dir, 'FlowTopology.svelte'), 'utf8'))
    const symbols: ReadonlyArray<FlowSymbol> = ['mover', 'generator', 'valve', 'breaker', 'transformer', 'source']
    const states: ReadonlyArray<DeviceState> = [{ kind: 'on' }, { kind: 'off' }, { kind: 'unknown' }, { kind: 'position', fraction: 0 }, { kind: 'position', fraction: 0.5 }]
    const glyphs = new Set(symbols.flatMap(symbol => states.flatMap(state => [false, true].flatMap(vertical => glyphOf(symbol, state, vertical)?.tag ?? []))))
    expect([...glyphs].map(tag => (tag.startsWith('obi-') ? `icon-${tag.slice(4)}` : tag.slice(4))).filter(module => !bare.has(module))).toEqual([])
  })

  for (const file of files) {
    test(`${file} compiles without warnings and without a raw $effect`, () => {
      const source = readFileSync(join(dir, file), 'utf8')
      const result = compile(source, { filename: file, generate: 'client', runes: true })
      expect(result.warnings.map(warning => `${warning.code}: ${warning.message}`)).toEqual([])
      expect(source).not.toContain('$effect(')
    })
  }
})
