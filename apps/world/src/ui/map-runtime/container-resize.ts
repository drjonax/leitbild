/** What the container's observed size drives: MapLibre's `resize` and `redraw`. */
export interface ContainerResizeTarget {
  readonly resize: (eventData: { readonly source: string }) => unknown
  readonly redraw: () => unknown
}

export interface ContainerSizeObserver {
  readonly observe: (target: Element) => void
  readonly disconnect: () => void
}

type Cleanup = () => void

/**
 * The one owner of the map's size: the observed geometry of its container (MapLibre's own `trackResize` is off). A
 * changed size resizes the map and draws it in the same task, as MapLibre's own observer did, so the resized canvas is
 * never shown cleared for a frame.
 */
export const installContainerResize = (
  element: Element,
  map: ContainerResizeTarget,
  createObserver: ((callback: ResizeObserverCallback) => ContainerSizeObserver) | null =
    typeof ResizeObserver === 'undefined' ? null : callback => new ResizeObserver(callback),
): Cleanup => {
  let lastWidth = 0
  let lastHeight = 0
  const resizeIfNeeded = (width: number, height: number, source: string): boolean => {
    const nextWidth = Math.round(width)
    const nextHeight = Math.round(height)
    if (nextWidth < 1 || nextHeight < 1) return false
    if (nextWidth === lastWidth && nextHeight === lastHeight) return false
    lastWidth = nextWidth
    lastHeight = nextHeight
    map.resize({ source: `leitbild-${source}` })
    return true
  }
  const rect = element.getBoundingClientRect()
  resizeIfNeeded(rect.width, rect.height, 'initial-resize')
  if (createObserver === null) {
    return () => undefined
  }
  const observer = createObserver((entries) => {
    const entry = entries[0]
    if (!entry) return
    if (resizeIfNeeded(entry.contentRect.width, entry.contentRect.height, 'observed-resize')) map.redraw()
  })
  observer.observe(element)
  return () => {
    observer.disconnect()
  }
}
