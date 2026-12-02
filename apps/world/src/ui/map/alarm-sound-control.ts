import { mount, unmount } from 'svelte'
import type { IControl } from 'maplibre-gl'
import { Volume2, VolumeOff, VolumeX } from 'lucide-svelte'
import type { AlarmSoundView } from '../alarm-sound/alarm-sound.ts'
import { alarmSoundControlState } from '../alarm-sound/control-state.ts'

export interface AlarmSoundControl extends IControl {
  update(view: AlarmSoundView): void
}

const icons = { sounding: Volume2, muted: VolumeX, blocked: VolumeOff } as const

/**
 * The alarm sound's toggle on the map: one icon button in a MapLibre control
 * group, the lowest of the lower-right stack, just above the attribution, so
 * it stands in the map's corner. It is there only while an alarm sound is due
 * (alarm-sound.ts), sounding or held back, and as narrow as zoom, so the dock
 * and a fitted layout, which keep clear of the stack's width, never move for
 * it; the stack above it rises by its height while it stands.
 *
 * MapLibre puts a control added to a bottom corner above those already there,
 * so the group keeps itself directly above the attribution.
 */
export const createAlarmSoundControl = (options: { readonly initial: AlarmSoundView; readonly onPress: () => void }): AlarmSoundControl => {
  const container = document.createElement('div')
  container.className = 'maplibregl-ctrl maplibregl-ctrl-group alarm-sound-control'
  const button = document.createElement('button')
  button.type = 'button'
  button.addEventListener('click', () => options.onPress())
  container.append(button)
  let drawn: { readonly icon: keyof typeof icons; readonly component: ReturnType<typeof mount> } | null = null
  const render = (view: AlarmSoundView): void => {
    const state = alarmSoundControlState(view)
    container.style.display = state.visible ? '' : 'none'
    button.setAttribute('aria-label', state.label)
    button.title = state.title
    if (state.pressed === null) button.removeAttribute('aria-pressed')
    else button.setAttribute('aria-pressed', String(state.pressed))
    if (drawn?.icon === state.icon) return
    if (drawn !== null) void unmount(drawn.component)
    drawn = { icon: state.icon, component: mount(icons[state.icon], { target: button, props: { size: 16, 'aria-hidden': 'true' } }) }
  }
  render(options.initial)
  let corner: Element | null = null
  const keepAboveAttribution = (): void => {
    if (corner === null || container.parentElement !== corner) return
    const attribution = corner.querySelector(':scope > .maplibregl-ctrl-attrib')
    if (attribution === null) { if (corner.lastElementChild !== container) corner.append(container); return }
    if (attribution.previousElementSibling !== container) corner.insertBefore(container, attribution)
  }
  const stayLowest = new MutationObserver(keepAboveAttribution)
  return {
    onAdd: map => {
      corner = map.getContainer().querySelector('.maplibregl-ctrl-bottom-right')
      if (corner === null) throw new Error('The alarm sound control belongs to the map\'s lower-right control stack')
      stayLowest.observe(corner, { childList: true })
      return container
    },
    // MapLibre calls this from map.remove() and again from an owner's removeControl.
    onRemove: () => {
      if (corner === null) return
      stayLowest.disconnect()
      corner = null
      if (drawn !== null) void unmount(drawn.component)
      drawn = null
      container.remove()
    },
    update: render,
  }
}
