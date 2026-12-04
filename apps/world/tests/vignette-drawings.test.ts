import { describe, expect, test } from 'bun:test'
import type { VignetteView } from '../src/features/displays/compose/model.ts'
import { createDrawingGate, drawingsMissing, flowDrawing, networkDrawing, NO_DRAWINGS, type DrawingComponents, type DrawingFamily } from '../src/ui/embed/vignette/drawings.ts'
import type { VignetteSnapshot } from '../src/ui/embed/vignette/vignette-client.ts'

// A display loads a drawing's code (and the OpenBridge it draws) only where its
// view has that drawing, and shows a sample only once that code has loaded, so it
// appears whole, as it did when every drawing came with the page.

// Test doubles: a view is only its sections' kinds here, and a drawing's code a marker standing in for its component.
const viewOf = (...sections: ReadonlyArray<{ readonly kind: string; readonly family?: DrawingFamily }>): VignetteView => ({ sections }) as unknown as VignetteView
const FLOW = { flow: 'flow component' } as unknown as DrawingComponents
const BOTH = { flow: 'flow component', network: 'network component' } as unknown as DrawingComponents
const live = (view: VignetteView | undefined, at: number): VignetteSnapshot => ({ phase: 'live', ...(view === undefined ? {} : { view }), series: new Map(), sampleError: null, lastSampleWallMs: at })

const VALUES = viewOf({ kind: 'values' }, { kind: 'alerts' })
const UNIT = viewOf({ kind: 'topology', family: 'flow' }, { kind: 'values' }, { kind: 'alerts' })
const GRID = viewOf({ kind: 'topology', family: 'network' }, { kind: 'alerts' })

/** A gate with a load the test resolves or fails by hand, and every sample it showed. */
const gated = () => {
  const shown: Array<{ readonly snapshot: VignetteSnapshot; readonly drawings: DrawingComponents }> = []
  const loads: Array<{ readonly families: ReadonlyArray<DrawingFamily>; readonly resolve: (loaded: DrawingComponents) => void; readonly reject: (error: Error) => void }> = []
  const gate = createDrawingGate({
    load: async (_loaded, families) => await new Promise<DrawingComponents>((resolve, reject) => { loads.push({ families, resolve, reject }) }),
    show: (snapshot, drawings) => { shown.push({ snapshot, drawings }) },
  })
  return { gate, shown, loads }
}
const settled = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('a display\'s drawings', () => {
  test('a view needs the code of each drawing family it has and that is not yet loaded, once', () => {
    expect(drawingsMissing(undefined, NO_DRAWINGS)).toEqual([])
    expect(drawingsMissing(VALUES, NO_DRAWINGS)).toEqual([])
    expect(drawingsMissing(UNIT, NO_DRAWINGS)).toEqual(['flow'])
    expect(drawingsMissing(GRID, NO_DRAWINGS)).toEqual(['network'])
    expect(drawingsMissing(viewOf({ kind: 'topology', family: 'flow' }, { kind: 'topology', family: 'flow' }, { kind: 'topology', family: 'network' }), NO_DRAWINGS)).toEqual(['flow', 'network'])
    expect(drawingsMissing(UNIT, FLOW)).toEqual([])
    expect(drawingsMissing(GRID, FLOW)).toEqual(['network'])
  })

  test('a drawing is never drawn without its code: asking for one not loaded says so', () => {
    expect(() => flowDrawing(NO_DRAWINGS)).toThrow('A flow drawing is shown before its code has loaded')
    expect(() => networkDrawing(FLOW)).toThrow('A network drawing is shown before its code has loaded')
    expect(flowDrawing(BOTH)).toBe(BOTH.flow!)
    expect(networkDrawing(BOTH)).toBe(BOTH.network!)
  })

  test('a sample without a drawing shows at once, and loads nothing', () => {
    const { gate, shown, loads } = gated()
    const connecting: VignetteSnapshot = { phase: 'connecting', series: new Map(), sampleError: null }
    gate.receive(connecting)
    gate.receive(live(VALUES, 1))
    expect(shown.map(entry => entry.snapshot)).toEqual([connecting, live(VALUES, 1)])
    expect(loads).toEqual([])
  })

  test('a sample with a drawing waits for its code, then the newest sample shows whole; later samples show at once', async () => {
    const { gate, shown, loads } = gated()
    const first = live(UNIT, 1), second = live(UNIT, 2), third = live(UNIT, 3)
    gate.receive(first)
    gate.receive(second)
    expect(shown).toEqual([])
    expect(loads.map(load => load.families)).toEqual([['flow']])
    loads[0]!.resolve(FLOW)
    await settled()
    // The one it held last, with the code: never a display drawn without its drawing, nor an older sample after a newer.
    expect(shown).toEqual([{ snapshot: second, drawings: FLOW }])
    gate.receive(third)
    expect(shown.at(-1)).toEqual({ snapshot: third, drawings: FLOW })
    expect(loads).toHaveLength(1)
  })

  test('a sample that needs no drawing while one loads shows at once, and the held one is dropped', async () => {
    const { gate, shown, loads } = gated()
    gate.receive(live(UNIT, 1))
    gate.receive(live(VALUES, 2))
    expect(shown.map(entry => entry.snapshot)).toEqual([live(VALUES, 2)])
    loads[0]!.resolve(FLOW)
    await settled()
    expect(shown.map(entry => entry.snapshot)).toEqual([live(VALUES, 2)])
    // The code it loaded is kept: the next sample with that drawing shows at once.
    gate.receive(live(UNIT, 3))
    expect(shown.at(-1)).toEqual({ snapshot: live(UNIT, 3), drawings: FLOW })
  })

  test('a drawing whose code cannot load says so in place of the display', async () => {
    const { gate, shown, loads } = gated()
    gate.receive(live(GRID, 1))
    loads[0]!.reject(new Error('Failed to fetch dynamically imported module'))
    await settled()
    expect(shown).toEqual([{ snapshot: { phase: 'failed', failure: 'its drawing cannot be loaded: Failed to fetch dynamically imported module', series: new Map(), sampleError: null }, drawings: NO_DRAWINGS }])
  })

  test('closed, it shows nothing it held', async () => {
    const { gate, shown, loads } = gated()
    gate.receive(live(UNIT, 1))
    gate.close()
    loads[0]!.resolve(FLOW)
    await settled()
    gate.receive(live(VALUES, 2))
    expect(shown).toEqual([])
  })
})
