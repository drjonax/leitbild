<script lang="ts">
  import { runOnMount } from '../svelte-lifecycle.svelte.ts'
  import { holdInlineNotice, inlineNoticeShown, releaseStale, reloadForRelease } from './page-release.svelte.ts'

  interface Props {
    /** `inline` in the World status line's row, beside the clock; `floating` where the page shows no status line. */
    readonly placement: 'inline' | 'floating'
  }

  const { placement }: Props = $props()
  const shown = $derived(releaseStale() && (placement === 'inline' || !inlineNoticeShown()))

  runOnMount(() => (placement === 'inline' ? holdInlineNotice() : undefined))
</script>

{#if shown}
  <p class="update-notice" class:floating={placement === 'floating'} role="status">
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
