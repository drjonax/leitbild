<script lang="ts">
  import { reloadForRelease } from '../release/page-release.ts'
  import { releaseStale } from '../release/release-notice.svelte.ts'

  // An embed page that watches its own release says here that it must reload (ui/release/). It is part of the embed's
  // entry, so it shows even when a chunk of the view could not be loaded; plain HTML in OpenBridge tokens, as the
  // embed's other chips (Dashboard.svelte), for the same reason.
  const stale = $derived(releaseStale())
</script>

{#if stale}
  <p class="update-notice" role="status">
    <span>Leitbild was updated. Reload to continue.</span>
    <button type="button" onclick={reloadForRelease}>Reload</button>
  </p>
{/if}

<style>
  .update-notice {
    position: fixed;
    z-index: 10;
    left: 8px;
    bottom: 8px;
    max-width: calc(100vw - 16px);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 4px 4px 4px 10px;
    border: 1px solid var(--border-outline-color);
    border-radius: 4px;
    background: var(--container-section-color);
    color: var(--element-active-color);
    font-weight: 600;
  }

  button {
    height: 24px;
    padding: 0 10px;
    border: 1px solid var(--border-outline-color);
    border-radius: 3px;
    background: var(--container-background-color);
    color: var(--element-active-color);
    font: inherit;
    cursor: pointer;
  }

  button:hover { background: var(--flat-hover-background-color); }
  button:focus-visible { outline: 2px solid var(--border-focus-color); outline-offset: -2px; }
</style>
