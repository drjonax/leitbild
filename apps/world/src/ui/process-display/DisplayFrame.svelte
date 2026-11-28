<script lang="ts">
  import { untrack } from 'svelte'
  import { embeddedViewFragment, embeddedViewPath, type EmbeddedViewEnvelope } from '@leitbild/contracts'
  import {
    parseDisplayFrameMessage,
    type DisplayFrameExtent,
    type DisplayFrameMap,
    type DisplayFrameOpen,
    type DisplayFramePresentation,
    type DisplayFrameRoom,
    type DisplayFrameSelect,
    type DisplayFrameZoomRequest,
  } from '../embed/display-frame-protocol.ts'
  import { runOnMount } from '../svelte-lifecycle.svelte.ts'
  import { themeQuery } from '../theme.ts'
  import {
    displayFrameGeometry,
    presentedFrameGeometry,
    type DisplayExtent,
    type DisplayFrameGeometry,
    type DisplayKind,
  } from './display-zoom.ts'

  // One display in the process display window: its own page in a frame, so
  // OpenBridge's styles stay with the drawing and it samples the Run itself.
  // Frames of displays shown recently stay mounted and are hidden, never
  // removed from layout, so returning to one is instant and it keeps its
  // drill-down. A hidden frame keeps the size it was hidden at, so resizing
  // the window never has it drawn again; shown, it takes the window's size.
  // The window tells each frame whether it is shown and at what zoom; it
  // listens only to this frame's own page.

  interface Props {
    readonly entryKey: string
    readonly envelope: EmbeddedViewEnvelope
    readonly title: string
    readonly shown: boolean
    readonly zoom: number
    readonly kind: DisplayKind
    readonly extent: DisplayExtent | null
    /** For a display the window opened from another: that one's title, which the display's Back returns to. */
    readonly back: string | null
    /** A request (a new number each time, 0 for none) that the frame take the keys once shown and listening. */
    readonly focus: number
    /** A request (a new number each time) that the display select an element once shown and listening (W2.8); null for none. */
    readonly select: { readonly sequence: number; readonly objectId: string; readonly elementId: string } | null
    /** How far the window's resize handles reach over the body's left, right and bottom edges (0 maximised). */
    readonly handles: number
    /** The display asks for the body's whole height: the frame is given it meanwhile. */
    readonly fill: boolean
    /** The display says whether it asks for the body's whole height (a standing faceplate, an alerts-only display). */
    readonly onFill: (key: string, fill: boolean) => void
    /** The frame's page listens (or loaded): it can be shown without leaving a blank. */
    readonly onUp: (key: string) => void
    readonly onSelected?: (key: string, requestId: string, applied: boolean) => void
    /** The frame went away; its extent and readiness go with it. */
    readonly onDown: (key: string) => void
    readonly onExtent: (key: string, extent: DisplayExtent) => void
    readonly onZoomRequest: (key: string, request: DisplayFrameZoomRequest) => void
    readonly onProblem: (key: string, problem: string) => void
    /** The display asks for another to be opened after it. */
    readonly onOpen: (key: string, request: DisplayFrameOpen) => void
    /** The display's Back, to the one it was opened from. */
    readonly onBack: (key: string) => void
    /** The display asks for the live map to be framed on these bounds. */
    readonly onMap: (bounds: DisplayFrameMap['bounds']) => void
    /** Esc was pressed in the display and nothing in it used the key. */
    readonly onEscape?: () => void
    /** The page is out of sight (an external screen told to rate 0): the display is told it is hidden, so it stops sampling. */
    readonly paused?: boolean
  }

  let { entryKey, envelope, title, shown, zoom, kind, extent, back, focus, select, handles, fill, onFill, onUp, onSelected = () => {}, onDown, onExtent, onZoomRequest, onProblem, onOpen, onBack, onMap, onEscape = () => {}, paused = false }: Props = $props()

  // A frame's page is fixed for its life; a new envelope is a new entry. It takes the theme this page's address names.
  const source = untrack(() => `${embeddedViewPath(envelope)}${themeQuery(location.search)}${embeddedViewFragment(envelope)}`)
  const key = untrack(() => entryKey)

  let frame = $state<HTMLIFrameElement | null>(null)
  let layer = $state<HTMLElement | null>(null)
  let ready = $state(false)
  let layerWidth = $state(0)
  let layerHeight = $state(0)

  const windowGeometry = $derived(displayFrameGeometry({
    kind,
    zoom,
    body: { width: layerWidth, height: layerHeight },
    extent,
    envelopeHeight: envelope.height,
    fill,
  }))
  // The geometry last given to the frame; a hidden frame keeps it until it is shown again.
  let presented: DisplayFrameGeometry | null = null
  const geometry = $derived.by(() => {
    presented = presentedFrameGeometry(presented, windowGeometry, shown)
    return presented
  })

  // The part of the frame a person sees, in its own px: the layer's scrolled view of the scaled frame, clear of the
  // window's resize handles over the body's left, right and bottom edges.
  const visibleRoom = (): DisplayFrameRoom | null => {
    if (layer === null) return null
    const left = layer.scrollLeft + handles
    const top = layer.scrollTop
    const right = Math.min(layer.scrollLeft + layer.clientWidth - handles, geometry.boxWidth)
    const bottom = Math.min(layer.scrollTop + layer.clientHeight - handles, geometry.boxHeight)
    return { x: left / zoom, y: top / zoom, width: Math.max(0, right - left) / zoom, height: Math.max(0, bottom - top) / zoom }
  }

  const present = (): void => {
    const target = frame?.contentWindow
    if (!target) return
    const visible = visibleRoom()
    const presentation: DisplayFramePresentation = { type: 'world:display-frame', shown: shown && !paused, zoom, ...(back === null ? {} : { back }), ...(visible === null ? {} : { visible }) }
    target.postMessage(presentation, location.origin)
  }

  // The frame hears every change of what it is shown at, and of the part a person sees, once it listens.
  $effect(() => {
    void shown
    void paused
    void zoom
    void back
    void handles
    void geometry.boxWidth
    void geometry.boxHeight
    void layerWidth
    void layerHeight
    if (ready) untrack(present)
  })
  // A scroll of the window's body moves what a person sees: told once a frame.
  let scrolled = 0
  const scroll = (): void => {
    if (scrolled !== 0) return
    scrolled = requestAnimationFrame(() => { scrolled = 0; if (ready) present() })
  }

  // The keys move into the frame once per request, when it is shown and its page listens.
  let focused = 0
  $effect(() => {
    if (focus === 0 || focus === focused || !shown || !ready || frame === null) return
    focused = focus
    frame.focus()
  })

  // The display selects an element once per request, when it is shown and its page listens.
  let selected = 0
  $effect(() => {
    if (select === null || select.sequence === selected || !shown || !ready || !frame?.contentWindow) return
    selected = select.sequence
    const message: DisplayFrameSelect = { type: 'world:display-select', requestId: String(select.sequence), objectId: select.objectId, elementId: select.elementId }
    frame.contentWindow.postMessage(message, location.origin)
  })

  const toExtent = (message: DisplayFrameExtent): DisplayExtent => ({
    kind: message.kind,
    minWidth: message.minWidth,
    width: message.width,
    height: message.height,
    ...(message.fit === undefined ? {} : { fit: message.fit }),
  })

  runOnMount(() => {
    const receive = (event: MessageEvent): void => {
      if (event.origin !== location.origin || frame === null || event.source !== frame.contentWindow) return
      const message = parseDisplayFrameMessage(event.data)
      if (message === null) {
        const type = typeof event.data === 'object' && event.data !== null ? (event.data as { readonly type?: unknown }).type : undefined
        if (typeof type === 'string' && type.startsWith('world:display')) onProblem(key, `The display sent an unreadable ${type} message.`)
        return
      }
      if (message.type === 'world:display-selected') {
        if (select && String(select.sequence) === message.requestId && select.objectId === message.objectId && select.elementId === message.elementId) onSelected(key, message.requestId, message.applied)
        return
      }
      if (message.type === 'world:display-frame-ready') {
        // A first ready is answered by the effect below; a page that starts listening again is answered here.
        if (ready) present()
        else ready = true
        onUp(key)
        return
      }
      if (message.type === 'world:display-extent') {
        onExtent(key, toExtent(message))
        return
      }
      if (message.type === 'world:display-open') {
        onOpen(key, message)
        return
      }
      if (message.type === 'world:display-back') {
        onBack(key)
        return
      }
      if (message.type === 'world:display-escape') {
        onEscape()
        return
      }
      if (message.type === 'world:display-map') {
        onMap(message.bounds)
        return
      }
      if (message.type === 'world:display-fill') {
        onFill(key, message.fill)
        return
      }
      onZoomRequest(key, message)
    }
    // The content box: an advice layer that starts to scroll loses its scrollbar's width.
    const observer = new ResizeObserver(entries => {
      const box = entries[0]?.contentRect
      if (!box) return
      layerWidth = box.width
      layerHeight = box.height
    })
    if (layer) observer.observe(layer)
    layer?.addEventListener('scroll', scroll, { passive: true })
    window.addEventListener('message', receive)
    return () => {
      observer.disconnect()
      layer?.removeEventListener('scroll', scroll)
      cancelAnimationFrame(scrolled)
      window.removeEventListener('message', receive)
      onFill(key, false)
      onDown(key)
    }
  })
</script>

<div
  class="display-frame-layer"
  class:scrolls={geometry.bodyScrolls}
  class:hidden={!shown}
  aria-hidden={!shown}
  bind:this={layer}
>
  <!-- Created once the layer has a size, so the page first lays out for real room; never re-created after. -->
  {#if frame !== null || (layerWidth > 0 && layerHeight > 0)}
    <div class="display-frame-box" style:width="{geometry.boxWidth}px" style:height="{geometry.boxHeight}px">
      <!-- The chat page may hold camera permission for biometrics; a display never gets it. -->
      <iframe
        bind:this={frame}
        class="display-frame"
        src={source}
        {title}
        allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'"
        referrerpolicy="same-origin"
        style:width="{geometry.frameWidth}px"
        style:height="{geometry.frameHeight}px"
        style:transform="scale({zoom})"
        onload={() => onUp(key)}
      ></iframe>
    </div>
  {/if}
</div>
