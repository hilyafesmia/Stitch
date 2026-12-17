<script lang="ts">
  import type { Snippet } from 'svelte';

  let { open, title, onclose, children }: { open: boolean; title: string; onclose: () => void; children: Snippet } = $props();

  function key(e: KeyboardEvent) {
    if (open && e.key === 'Escape') onclose();
  }
</script>

<svelte:window onkeydown={key} />

{#if open}
  <div class="backdrop" role="presentation" onclick={onclose}></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
    <div class="grip" aria-hidden="true"></div>
    <h2>{title}</h2>
    {@render children()}
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(20, 19, 17, 0.38);
    z-index: 40;
    animation: fade 0.15s ease;
  }
  .sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 41;
    max-width: 560px;
    margin: 0 auto;
    background: var(--card);
    border-radius: 20px 20px 0 0;
    padding: 8px 20px calc(20px + env(safe-area-inset-bottom));
    box-shadow: 0 -10px 40px -10px rgba(0, 0, 0, 0.35);
    animation: rise 0.2s ease;
    max-height: 85vh;
    overflow: auto;
  }
  .grip {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    margin: 0 auto 12px;
  }
  h2 {
    font-size: 18px;
    margin: 0 0 8px;
  }
  @keyframes rise {
    from {
      transform: translateY(24px);
      opacity: 0;
    }
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
</style>
