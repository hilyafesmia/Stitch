<script lang="ts">
  import { compose } from '../engine/seam';
  import type { Link, Result } from '../engine/types';

  /**
   * The stitched result drawn as stacked slices of the frame previews, never one giant image.
   * Each slice crops its preview with CSS, so it scales to any width.
   */
  let {
    result,
    previews,
    markers = false,
    onmarker,
  }: {
    result: Result;
    previews: Record<number, string>;
    markers?: boolean;
    onmarker?: (link: number) => void;
  } = $props();

  const ranges = $derived(compose(result));

  function kind(l: Link): 'none' | 'amber' | 'checked' | 'grey' | 'gap' {
    if (l.kind === 'gap') return 'gap';
    if (l.status === 'ambiguous') return l.reviewed ? 'checked' : 'amber';
    if (l.status === 'blank') return 'grey';
    return 'none';
  }

  function label(l: Link): string {
    if (l.kind === 'gap') return l.reviewed ? 'Gap kept' : 'Gap: check';
    if (l.status === 'ambiguous') return l.reviewed ? 'Checked' : 'Check this join';
    if (l.status === 'blank') return 'Blank overlap';
    return '';
  }
</script>

<div class="stack" style:--w={result.width}>
  {#each ranges as g, k (k)}
    {@const rows = 'fill' in g ? g.rows : g.y1 - g.y0}
    <div class="slice" class:fill={'fill' in g} style:aspect-ratio="{result.width} / {rows}" data-link={g.after}>
      {#if !('fill' in g)}
        <div class="crop">
          <img src={previews[g.frame]} alt="" draggable="false" style:top="{(-g.y0 / rows) * 100}%" style:height="{(result.height / rows) * 100}%" />
        </div>
      {/if}
      {#if markers && g.after !== undefined}
        {@const l = result.links[g.after]}
        {@const k2 = kind(l)}
        {#if k2 !== 'none'}
          <button class="marker {k2}" onclick={() => onmarker?.(g.after!)}>{label(l)}</button>
        {:else}
          <span class="tick" aria-hidden="true"></span>
        {/if}
      {/if}
    </div>
  {/each}
</div>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    width: 100%;
    background: var(--card);
  }
  .slice {
    position: relative;
    width: 100%;
    flex: none;
  }
  .crop {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .slice.fill {
    background: repeating-linear-gradient(90deg, var(--line) 0 10px, transparent 10px 16px);
    min-height: 6px;
  }
  img {
    position: absolute;
    left: 0;
    width: 100%;
    user-select: none;
    -webkit-user-select: none;
    pointer-events: none;
  }
  .marker {
    position: absolute;
    top: 0;
    right: 8px;
    transform: translateY(-50%);
    z-index: 2;
    font-size: 13px;
    font-weight: 600;
    padding: 6px 12px;
    min-height: 32px;
    border-radius: 999px;
    box-shadow: var(--shadow);
    white-space: nowrap;
  }
  .stack {
    overflow: hidden;
  }
  .marker::before {
    content: '';
    position: absolute;
    right: 100%;
    top: 50%;
    width: 100vw;
    max-width: 640px;
    border-top: 2px solid currentColor;
    opacity: 0.55;
    pointer-events: none;
  }
  .marker.amber {
    background: var(--amber);
    color: #fff;
  }
  .marker.amber::before {
    border-top-color: var(--amber);
  }
  .marker.checked,
  .marker.grey {
    background: var(--grey-bg);
    color: var(--ink-2);
  }
  .marker.checked::before,
  .marker.grey::before {
    border-top-style: dotted;
  }
  .marker.gap {
    background: var(--card);
    color: var(--ink);
    border: 1.5px dashed var(--ink-3);
  }
  .marker.gap::before {
    display: none;
  }
  .tick {
    position: absolute;
    top: 0;
    right: 0;
    width: 10px;
    border-top: 2px solid var(--accent);
    opacity: 0.6;
  }
</style>
