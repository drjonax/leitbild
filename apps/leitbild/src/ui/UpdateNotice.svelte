<script lang="ts">
  import { chunkFailed, reloadAfterChunkFailure } from './chunk-failure-page.svelte.ts'

  // A chunk of the page failed to load (chunk-failure.ts). Part of the entry, so it shows when the page's other code
  // cannot be loaded.
  const stale = $derived(chunkFailed())
</script>

{#if stale}
  <p class="update-notice" role="status">
    <span>Leitbild was updated. Reload to continue.</span>
    <button type="button" onclick={reloadAfterChunkFailure}>Reload</button>
  </p>
{/if}

<style>
  .update-notice {
    position: fixed;
    z-index: 1000;
    left: 12px;
    bottom: 12px;
    max-width: calc(100vw - 24px);
    display: inline-flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--lb-line-strong);
    border-radius: 8px;
    background: var(--lb-surface);
    color: var(--lb-ink);
    font: 600 13px/1.35 var(--lb-font);
    box-shadow: 0 4px 14px rgba(22, 35, 26, 0.16);
  }

  button {
    padding: 4px 12px;
    border: 1px solid var(--lb-brand-700);
    border-radius: 6px;
    background: var(--lb-brand-700);
    color: var(--lb-on-dark);
    font: inherit;
    cursor: pointer;
  }

  button:focus-visible { outline: 2px solid var(--lb-focus); outline-offset: 2px; }
</style>
