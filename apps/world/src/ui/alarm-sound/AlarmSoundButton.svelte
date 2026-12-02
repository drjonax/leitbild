<script lang="ts">
  import { Volume2, VolumeOff, VolumeX } from 'lucide-svelte'
  import type { AlarmSoundView } from './alarm-sound.ts'
  import { alarmSoundControlState } from './control-state.ts'

  // The alarm sound's toggle on a screen without the map in sight (a display, the dashboard or a procedure window
  // filling the pane): the map's control (map/alarm-sound-control.ts) drawn alike, alone in the screen's lower-right
  // corner, above the windows, while an alarm sound is due.
  let { view, onPress }: { view: AlarmSoundView; onPress: () => void } = $props()
  const state = $derived(alarmSoundControlState(view))
  const icons = { sounding: Volume2, muted: VolumeX, blocked: VolumeOff } as const
  const Icon = $derived(icons[state.icon])
</script>

{#if state.visible}
  <div class="alarm-sound-corner" data-map-ui>
    <button type="button" aria-label={state.label} aria-pressed={state.pressed ?? undefined} title={state.title} onclick={onPress}>
      <Icon size={16} aria-hidden="true" />
    </button>
  </div>
{/if}

<style>
  /* MapLibre's control group, as the map draws its own: white in both themes, its ink the navigation icons'. */
  .alarm-sound-corner {
    position: fixed;
    right: 10px;
    bottom: 10px;
    z-index: 95;
    border-radius: 4px;
    background: #fff;
    box-shadow: 0 0 0 2px rgb(0 0 0 / 10%);
    opacity: 0.6;
    transition: opacity 120ms ease;
  }

  .alarm-sound-corner:hover,
  .alarm-sound-corner:focus-within {
    opacity: 1;
  }

  button {
    display: grid;
    place-items: center;
    width: 29px;
    height: 29px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    color: #333;
    background: transparent;
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid #0096ff;
    outline-offset: 0;
  }
</style>
