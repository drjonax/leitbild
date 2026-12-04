<script lang="ts">
  import { runOnMount } from '../svelte-lifecycle.svelte.ts'
  import { reloadForRelease } from './page-release.ts'
  import { holdNotice, noticeShowsAt, releaseStale, type NoticePlacement } from './release-notice.svelte.ts'

  interface Props {
    /**
     * `inline` in the World status line's row, beside the clock; `corner` alone in the screen's lower-right corner,
     * beside the alarm sound's toggle and above the windows, where they fill the pane; `floating` where the page shows
     * neither (release-notice.svelte.ts NoticePlacement).
     */
    readonly placement: NoticePlacement
  }

  const { placement }: Props = $props()
  const shown = $derived(releaseStale() && noticeShowsAt(placement))

  runOnMount(() => holdNotice(placement))
</script>

{#if shown}
  <p class="update-notice {placement}" role="status">
    <span class="update-notice-text">Leitbild was updated. Reload to continue.</span>
    <button type="button" onclick={reloadForRelease}>Reload</button>
  </p>
{/if}

<style>
  /* The status line's chip (WorldStatusLine.svelte), with the one button it needs. */
  .update-notice {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 3px 4px 3px 9px;
    border: 1px solid color-mix(in srgb, var(--warning) 45%, var(--border));
    border-radius: 6px;
    background: color-mix(in srgb, var(--panel) 94%, transparent);
    box-shadow: 0 4px 14px rgba(16, 24, 40, 0.16);
    color: var(--text);
    font-size: 12px;
    line-height: 1.35;
    pointer-events: auto;
  }

  /* Beside the alarm sound's toggle (AlarmSoundButton.svelte: 29 px wide, 10 px from the corner), at its height. */
  .update-notice.corner {
    position: fixed;
    z-index: 95;
    right: 48px;
    bottom: 10px;
    max-width: calc(100vw - 60px);
  }

  .update-notice.floating {
    position: fixed;
    z-index: 40;
    left: 12px;
    bottom: 12px;
    max-width: calc(100vw - 24px);
  }

  .update-notice-text {
    font-weight: 600;
  }

  .update-notice button {
    padding: 2px 10px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-weight: 650;
    cursor: pointer;
  }
</style>
