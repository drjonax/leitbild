// A display's drawings load with the display that draws one. A flow drawing
// brings OpenBridge's automation symbols, its tank (and with the tank its trend
// gauge and chart.js) and the faceplate; a network drawing its bus, switch,
// transformer and source (each file imports what it draws, openbridge.ts). A
// display without a drawing, a dashboard's values and alerts, loads neither.
//
// A vignette shows a sample only once the code of every drawing its view has
// has loaded (createDrawingGate): until then it holds the newest sample, so the
// display appears whole, as it did when the drawings came with the page, and
// its window never measures it without its drawing (display-extent.ts).
import type { VignetteView } from '../../../features/displays/compose/model.ts'
import type { VignetteSnapshot } from './vignette-client.ts'

export type DrawingFamily = 'flow' | 'network'
export type FlowDrawingComponent = typeof import('./FlowTopology.svelte').default
export type NetworkDrawingComponent = typeof import('./NetworkTopology.svelte').default

/** The drawings' code a vignette holds. */
export interface DrawingComponents {
  readonly flow?: FlowDrawingComponent
  readonly network?: NetworkDrawingComponent
}

export const NO_DRAWINGS: DrawingComponents = {}

/** The drawing families a view draws whose code `loaded` does not hold. */
export const drawingsMissing = (view: VignetteView | undefined, loaded: DrawingComponents): ReadonlyArray<DrawingFamily> =>
  [...new Set((view?.sections ?? []).flatMap(section => (section.kind === 'topology' ? [section.family] : [])))]
    .filter(family => loaded[family] === undefined)

let flow: Promise<FlowDrawingComponent> | undefined
let network: Promise<NetworkDrawingComponent> | undefined

/** Each family's code, loaded once per page; a failed load stays failed, as a module that fails to load does. */
export const loadDrawings = async (loaded: DrawingComponents, families: ReadonlyArray<DrawingFamily>): Promise<DrawingComponents> => {
  const next: { flow?: FlowDrawingComponent; network?: NetworkDrawingComponent } = { ...loaded }
  await Promise.all(families.map(async family => {
    if (family === 'flow') next.flow = await (flow ??= (async () => (await import('./FlowTopology.svelte')).default)())
    else next.network = await (network ??= (async () => (await import('./NetworkTopology.svelte')).default)())
  }))
  return next
}

/** A flow drawing's component, which a vignette whose view has one holds (createDrawingGate). */
export const flowDrawing = (loaded: DrawingComponents): FlowDrawingComponent => {
  if (loaded.flow === undefined) throw new Error('A flow drawing is shown before its code has loaded')
  return loaded.flow
}

/** A network drawing's component, which a vignette whose view has one holds (createDrawingGate). */
export const networkDrawing = (loaded: DrawingComponents): NetworkDrawingComponent => {
  if (loaded.network === undefined) throw new Error('A network drawing is shown before its code has loaded')
  return loaded.network
}

export interface DrawingGate {
  /** A sample: shown at once where the code of its view's drawings is held, else held, the newest only, until it has loaded. */
  readonly receive: (snapshot: VignetteSnapshot) => void
  /** Nothing held is shown after this. */
  readonly close: () => void
}

/**
 * Shows each sample with the drawings' code it needs. Where that code cannot
 * load, the display says so in place of the sample, as it says that it cannot
 * be shown for any other reason.
 */
export const createDrawingGate = (config: {
  readonly load: (loaded: DrawingComponents, families: ReadonlyArray<DrawingFamily>) => Promise<DrawingComponents>
  readonly show: (snapshot: VignetteSnapshot, drawings: DrawingComponents) => void
}): DrawingGate => {
  let drawings = NO_DRAWINGS
  let held: VignetteSnapshot | null = null
  let closed = false
  const receive = (snapshot: VignetteSnapshot): void => {
    if (closed) return
    const missing = drawingsMissing(snapshot.view, drawings)
    if (missing.length === 0) {
      held = null
      config.show(snapshot, drawings)
      return
    }
    const loading = held !== null
    held = snapshot
    if (loading) return
    void (async () => {
      try {
        drawings = await config.load(drawings, missing)
      } catch (error) {
        held = null
        if (!closed) config.show({ phase: 'failed', failure: `its drawing cannot be loaded: ${error instanceof Error ? error.message : String(error)}`, series: new Map(), sampleError: null }, drawings)
        return
      }
      const newest = held
      held = null
      if (newest !== null) receive(newest)
    })()
  }
  return { receive, close: () => { closed = true; held = null } }
}
