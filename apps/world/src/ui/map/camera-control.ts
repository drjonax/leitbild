import { mount, unmount } from 'svelte'
import type { IControl } from 'maplibre-gl'
import { Focus, Moon, Sun } from 'lucide-svelte'
import type { RunViewActionId, RunViewButton } from '../run-view-actions.ts'

export interface CameraControl extends IControl {
  update(buttons: ReadonlyArray<RunViewButton>): void
}

const icons = { sun: Sun, moon: Moon, focus: Focus } as const
const order: ReadonlyArray<RunViewActionId> = ['theme', 'fit-selected']

/**
 * The map's view group: one row of icon buttons in a MapLibre control
 * group, showing the buttons its owner lists (`runViewButtons`): the switch
 * between light and dark mode and, with a selection on the map, Fit
 * selection. A button that cannot act stays focusable and says why in its
 * hover text.
 *
 * The control keeps the footprint of both buttons while it shows one, so the
 * dock and a fitted layout, which both keep clear of the control stack, stay
 * where they are when a selection comes and goes.
 *
 * MapLibre puts a control added to a bottom corner above those already there,
 * and the 3D switch is added later, with the layouts. The row therefore keeps
 * itself the top of its corner, so 3D stays directly above zoom.
 */
export const createCameraControl = (options: { readonly initial: ReadonlyArray<RunViewButton>; readonly onAction: (id: RunViewActionId) => void }): CameraControl => {
  const container = document.createElement('div')
  container.className = 'maplibregl-ctrl maplibregl-ctrl-group camera-control'
  const row = document.createElement('div')
  row.className = 'camera-control-row'
  container.append(row)
  let shown = new Map(options.initial.map(button => [button.id, button]))
  const elements = new Map(order.map(id => {
    const button = document.createElement('button')
    button.type = 'button'
    button.addEventListener('click', () => { if (shown.get(id)?.disabledReason === null) options.onAction(id) })
    return [id, button] as const
  }))
  const drawn = new Map<RunViewActionId, { readonly name: RunViewButton['icon']; readonly icon: Record<string, unknown> }>()
  const render = (): void => {
    let previous: HTMLButtonElement | null = null
    for (const id of order) {
      const button = elements.get(id)!, state = shown.get(id)
      if (state === undefined) { button.remove(); continue }
      // The picture follows the button's state (the theme switch shows the mode a press changes to); the button itself stays, so focus does.
      const picture = drawn.get(id)
      if (picture?.name !== state.icon) {
        if (picture !== undefined) void unmount(picture.icon)
        drawn.set(id, { name: state.icon, icon: mount(icons[state.icon], { target: button, props: { size: 16, 'aria-hidden': 'true' } }) })
      }
      button.setAttribute('aria-label', state.label)
      button.title = state.disabledReason === null ? state.label : `${state.label} · ${state.disabledReason}`
      if (state.disabledReason === null) button.removeAttribute('aria-disabled')
      else button.setAttribute('aria-disabled', 'true')
      // A button already in its place is left there: moving it would drop keyboard focus.
      const expected: Element | null = previous === null ? row.firstElementChild : previous.nextElementSibling
      if (expected !== button) row.insertBefore(button, expected)
      previous = button
    }
  }
  render()
  let corner: Element | null = null
  const stayOnTop = new MutationObserver(() => { if (corner !== null && container.parentElement === corner && corner.firstElementChild !== container) corner.prepend(container) })
  return {
    onAdd: map => {
      corner = map.getContainer().querySelector('.maplibregl-ctrl-bottom-right')
      if (corner === null) throw new Error('The camera control belongs to the map\'s lower-right control stack')
      stayOnTop.observe(corner, { childList: true })
      return container
    },
    // MapLibre calls this from map.remove() and again from an owner's removeControl.
    onRemove: () => {
      if (corner === null) return
      stayOnTop.disconnect()
      corner = null
      for (const picture of drawn.values()) void unmount(picture.icon)
      drawn.clear()
      container.remove()
    },
    update: buttons => { shown = new Map(buttons.map(button => [button.id, button])); render() },
  }
}
