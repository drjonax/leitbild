import { expect, test } from 'bun:test'
import { installContainerResize, type ContainerSizeObserver } from '../src/ui/map-runtime/container-resize.ts'

const harness = (initial: { readonly width: number; readonly height: number }) => {
  const calls: string[] = []
  let callback: ResizeObserverCallback | null = null
  let observed: Element | null = null
  let disconnected = false
  const element = { getBoundingClientRect: () => initial } as unknown as Element
  const map = {
    resize: (eventData: { readonly source: string }) => { calls.push(`resize ${eventData.source}`) },
    redraw: () => { calls.push('redraw') },
  }
  const createObserver = (next: ResizeObserverCallback): ContainerSizeObserver => {
    callback = next
    return { observe: (target) => { observed = target }, disconnect: () => { disconnected = true } }
  }
  const cleanup = installContainerResize(element, map, createObserver)
  const deliver = (width: number, height: number): void => {
    if (callback === null) throw new Error('no observer was created')
    callback([{ contentRect: { width, height } } as unknown as ResizeObserverEntry], {} as ResizeObserver)
  }
  return { calls, element, observed: () => observed, disconnected: () => disconnected, cleanup, deliver }
}

test('the container is sized once at install and observed, without a draw before the style has loaded', () => {
  const view = harness({ width: 1280.4, height: 719.6 })
  expect(view.calls).toEqual(['resize leitbild-initial-resize'])
  expect(view.observed()).toBe(view.element)
})

test('a changed container size resizes the map and draws it in the same task, once', () => {
  const view = harness({ width: 1280, height: 720 })
  view.deliver(1280, 720)
  expect(view.calls).toEqual(['resize leitbild-initial-resize'])
  view.deliver(960, 720)
  expect(view.calls).toEqual(['resize leitbild-initial-resize', 'resize leitbild-observed-resize', 'redraw'])
  view.deliver(960.3, 719.8)
  view.deliver(1280, 720)
  expect(view.calls).toEqual([
    'resize leitbild-initial-resize',
    'resize leitbild-observed-resize', 'redraw',
    'resize leitbild-observed-resize', 'redraw',
  ])
})

test('a hidden container (no size) leaves the map at its last size until it is shown again', () => {
  const view = harness({ width: 1280, height: 720 })
  view.deliver(0, 0)
  view.deliver(1280, 0)
  expect(view.calls).toEqual(['resize leitbild-initial-resize'])
  view.deliver(1280, 720)
  expect(view.calls).toEqual(['resize leitbild-initial-resize'])
  view.deliver(1024, 720)
  expect(view.calls.slice(1)).toEqual(['resize leitbild-observed-resize', 'redraw'])
})

test('a container without size at install is sized when it first gets one', () => {
  const view = harness({ width: 0, height: 0 })
  expect(view.calls).toEqual([])
  view.deliver(393, 852)
  expect(view.calls).toEqual(['resize leitbild-observed-resize', 'redraw'])
})

test('cleanup disconnects the observer', () => {
  const view = harness({ width: 1280, height: 720 })
  view.cleanup()
  expect(view.disconnected()).toBe(true)
})
