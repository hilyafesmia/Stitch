<script lang="ts">
  import { pendingReview } from '../engine/edit';
  import { compose, composedHeight } from '../engine/seam';
  import type { Plan, Result } from '../engine/types';
  import Stitched from './Stitched.svelte';

  let {
    plan,
    previews,
    onopen,
    onrestart,
    onbundle,
  }: {
    plan: Plan;
    previews: Record<number, string>;
    onopen: (id: string) => void;
    onrestart: () => void;
    onbundle: () => void;
  } = $props();

  const name = (id: number) => plan.frames[id]?.name ?? `#${id}`;
  const height = (r: Result) => composedHeight(compose(r));
</script>

<main>
  <header>
    <h1>{plan.results.length === 1 ? '1 result' : `${plan.results.length} results`}</h1>
    <button class="btn ghost" onclick={onrestart}>Start over</button>
  </header>

  {#if plan.results.length === 0}
    <p class="empty muted">No screenshots could be stitched. The list below says why for each file.</p>
  {/if}

  <div class="cards">
    {#each plan.results as r (r.id)}
      {@const pending = pendingReview(r).length}
      <button class="card" onclick={() => onopen(r.id)}>
        <div class="thumb">
          <Stitched result={r} {previews} />
        </div>
        <div class="meta">
          <span>{r.frames.length} {r.frames.length === 1 ? 'screenshot' : 'screenshots'} · <span class="mono">{r.width}×{height(r)}</span></span>
          {#if pending}
            <span class="badge amber">{pending} {pending === 1 ? 'join' : 'joins'} to check</span>
          {:else}
            <span class="badge ok">Ready</span>
          {/if}
        </div>
      </button>
    {/each}
  </div>

  {#if plan.duplicates.length || plan.unmatched.length || plan.unsupported.length}
    <section class="tray">
      <h2>Not in a result</h2>
      <ul>
        {#each plan.duplicates as d (d.id)}
          <li><span class="file">{name(d.id)}</span><span class="why">Duplicate: {d.reason}</span></li>
        {/each}
        {#each plan.unmatched as u (u.id)}
          <li><span class="file">{name(u.id)}</span><span class="why">{u.reason}</span></li>
        {/each}
        {#each plan.unsupported as u, i (i)}
          <li><span class="file">{u.name}</span><span class="why">{u.reason}</span></li>
        {/each}
      </ul>
      <p class="small muted">You can add an unmatched screenshot to a result from its review screen.</p>
    </section>
  {/if}

  <footer>
    <button class="btn ghost small" onclick={onbundle}>Save debug bundle</button>
  </footer>
</main>

<style>
  main {
    max-width: 960px;
    margin: 0 auto;
    padding: calc(16px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom));
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }
  h1 {
    font-size: 24px;
    margin: 0;
  }
  .empty {
    margin: 24px 0;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 16px;
  }
  .card {
    display: flex;
    flex-direction: column;
    text-align: left;
    background: var(--card);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    overflow: hidden;
  }
  .thumb {
    max-height: 380px;
    overflow: hidden;
    position: relative;
    -webkit-mask-image: linear-gradient(#000 75%, transparent);
    mask-image: linear-gradient(#000 75%, transparent);
  }
  .meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 12px 14px;
    font-size: 14px;
  }
  .badge {
    font-size: 13px;
    font-weight: 600;
    padding: 3px 10px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .badge.ok {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .badge.amber {
    color: var(--amber);
    background: var(--amber-bg);
  }
  .tray {
    margin-top: 28px;
    border-top: 1px solid var(--line);
    padding-top: 16px;
  }
  .tray h2 {
    font-size: 16px;
    margin: 0 0 8px;
  }
  .tray ul {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 8px;
  }
  .tray li {
    display: flex;
    flex-direction: column;
    font-size: 14px;
  }
  .file {
    font-family: var(--mono);
    font-size: 13px;
    word-break: break-all;
  }
  .why {
    color: var(--ink-2);
  }
  footer {
    margin-top: 28px;
    display: flex;
    justify-content: center;
  }
</style>
