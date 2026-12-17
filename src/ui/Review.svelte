<script lang="ts">
  import { pendingReview } from '../engine/edit';
  import { compose, composedHeight } from '../engine/seam';
  import type { JoinLink, Plan } from '../engine/types';
  import type { EditOp } from '../worker/protocol';
  import { deliver, stamp, type StitchClient } from './client';
  import Sheet from './Sheet.svelte';
  import Stitched from './Stitched.svelte';

  let {
    client,
    plan,
    previews,
    resultId,
    onplan,
    onback,
    onbundle,
    onswitch,
  }: {
    client: StitchClient;
    plan: Plan;
    previews: Record<number, string>;
    resultId: string;
    onplan: (p: Plan) => void;
    onback: () => void;
    onbundle: () => void;
    onswitch: (id: string) => void;
  } = $props();

  const result = $derived(plan.results.find((r) => r.id === resultId));
  const pending = $derived(result ? pendingReview(result) : []);
  const outHeight = $derived(result ? composedHeight(compose(result)) : 0);

  let linkSheet = $state<number | null>(null);
  let selected = $state<number | null>(null);
  let addOpen = $state(false);
  let exportOpen = $state(false);
  let menuOpen = $state(false);
  let removeBars = $state(false);
  let busy = $state<string | null>(null);
  let message = $state<string | null>(null);

  const sheetLink = $derived(result && linkSheet !== null ? result.links[linkSheet] : null);

  async function edit(op: EditOp, label = 'Updating') {
    busy = label;
    message = null;
    try {
      const p = await client.call('edit', op);
      onplan(p);
      if (!p.results.some((r) => r.id === resultId)) {
        const next = p.results.find((r) => r.id.startsWith(resultId)) ?? p.results[0];
        if (next) onswitch(next.id);
        else onback();
      }
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  function openLink(i: number) {
    linkSheet = i;
    document.querySelector(`[data-link="${i}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function fit(l: JoinLink, step: 1 | -1) {
    const c = l.candidates;
    const k = c.indexOf(l.dy);
    const dy = c[(k + step + c.length) % c.length];
    edit({ type: 'setDy', result: resultId, link: linkSheet!, dy }, 'Trying the next fit');
  }

  async function review(i: number) {
    await edit({ type: 'review', result: resultId, link: i });
    linkSheet = null;
    const rest = pending.filter((p) => p !== i);
    if (rest.length) setTimeout(() => openLink(rest[0]), 150);
  }

  async function split(i: number) {
    linkSheet = null;
    await edit({ type: 'split', result: resultId, link: i }, 'Splitting');
  }

  async function move(step: -1 | 1) {
    if (selected === null || !result) return;
    const to = selected + step;
    if (to < 0 || to >= result.frames.length) return;
    await edit({ type: 'move', result: resultId, from: selected, to }, 'Re-matching');
    selected = to;
  }

  async function remove() {
    if (selected === null) return;
    const i = selected;
    selected = null;
    await edit({ type: 'remove', result: resultId, index: i }, 'Re-matching');
  }

  async function insert(frame: number) {
    if (!result) return;
    addOpen = false;
    const at = selected === null ? result.frames.length : selected + 1;
    await edit({ type: 'insert', result: resultId, frames: [frame], at }, 'Matching');
  }

  async function attach(lower: string) {
    addOpen = false;
    await edit({ type: 'merge', upper: resultId, lower }, 'Matching');
  }

  async function exportPng() {
    busy = 'Writing PNG';
    message = null;
    try {
      const blob = await client.call('exportPng', { result: resultId, removeBars });
      const how = await deliver(blob, `stitch-${stamp()}.png`);
      exportOpen = false;
      if (how === 'downloaded') message = 'Saved to your downloads.';
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    } finally {
      busy = null;
    }
  }

  const others = $derived(plan.results.filter((r) => r.id !== resultId && result && r.width === result.width && r.height === result.height));
  const unmatched = $derived(plan.unmatched.filter((u) => result && plan.frames[u.id].width === result.width && plan.frames[u.id].height === result.height));
</script>

{#if result}
  <div class="page">
    <header>
      <button class="btn ghost back" onclick={onback} aria-label="Back to results">‹ Results</button>
      <div class="title">
        <b>{result.frames.length} screenshots</b>
        <span class="small muted mono">{result.width}×{outHeight}</span>
      </div>
      <button class="btn ghost" onclick={() => (menuOpen = true)} aria-label="More">⋯</button>
    </header>

    <div class="canvas">
      <Stitched {result} {previews} markers onmarker={openLink} />
    </div>

    <div class="dock">
      {#if message}<p class="msg small" role="status">{message}</p>{/if}
      <div class="strip" role="listbox" aria-label="Screenshots in order">
        {#each result.frames as f, i (f)}
          {#if i > 0}
            {@const l = result.links[i - 1]}
            <span class="joint" class:flag={pending.includes(i - 1)} class:gap={l.kind === 'gap'} aria-hidden="true"></span>
          {/if}
          <button class="frame" class:sel={selected === i} role="option" aria-selected={selected === i} onclick={() => (selected = selected === i ? null : i)}>
            <img src={previews[f]} alt={plan.frames[f].name} />
            <span class="n">{i + 1}</span>
          </button>
        {/each}
        <button class="frame add" onclick={() => (addOpen = true)} aria-label="Add a screenshot">+</button>
      </div>
      {#if selected !== null}
        <div class="tools">
          <button class="btn" disabled={selected === 0} onclick={() => move(-1)}>Move up</button>
          <button class="btn" disabled={selected === result.frames.length - 1} onclick={() => move(1)}>Move down</button>
          <button class="btn ghost danger" onclick={remove}>Remove</button>
        </div>
      {:else if pending.length}
        <button class="btn amber block" onclick={() => openLink(pending[0])}>Check {pending.length} {pending.length === 1 ? 'join' : 'joins'} before export</button>
      {:else}
        <button class="btn primary block" onclick={() => (exportOpen = true)}>Export</button>
      {/if}
    </div>
  </div>

  <Sheet open={sheetLink !== null} title={sheetLink?.kind === 'gap' ? 'Gap between screenshots' : 'Check this join'} onclose={() => (linkSheet = null)}>
    {#if sheetLink && linkSheet !== null}
      {#if sheetLink.kind === 'gap'}
        <p class="muted">These screenshots don't overlap. {sheetLink.reason}. Keep them in one image with a divider, or split them into two images.</p>
        <div class="col">
          <button class="btn primary block" onclick={() => review(linkSheet!)}>Keep gap</button>
          <button class="btn block" onclick={() => split(linkSheet!)}>Split here</button>
        </div>
      {:else}
        <p class="muted">
          {sheetLink.note ? `${sheetLink.note}.` : 'This join is uncertain.'} Look at the line in the image: if text is cut, doubled or missing, try another fit.
        </p>
        {#if sheetLink.candidates.length > 1}
          <div class="row">
            <button class="btn" onclick={() => fit(sheetLink as JoinLink, -1)}>Previous fit</button>
            <span class="small muted mono">{sheetLink.candidates.indexOf(sheetLink.dy) + 1} of {sheetLink.candidates.length}</span>
            <button class="btn" onclick={() => fit(sheetLink as JoinLink, 1)}>Next fit</button>
          </div>
        {/if}
        <div class="col">
          <button class="btn primary block" onclick={() => review(linkSheet!)}>Looks right</button>
          <button class="btn block" onclick={() => split(linkSheet!)}>Split here</button>
        </div>
      {/if}
    {/if}
  </Sheet>

  <Sheet open={addOpen} title="Add to this image" onclose={() => (addOpen = false)}>
    {#if !unmatched.length && !others.length}
      <p class="muted">There is nothing of the same size to add.</p>
    {/if}
    {#if unmatched.length}
      <p class="small muted">{selected === null ? 'Added at the end.' : `Added after screenshot ${selected + 1}.`} Stitch finds the best fit, and you can check it.</p>
      <div class="picks">
        {#each unmatched as u (u.id)}
          <button class="pick" onclick={() => insert(u.id)}>
            <img src={previews[u.id]} alt="" />
            <span class="small">{plan.frames[u.id].name}</span>
          </button>
        {/each}
      </div>
    {/if}
    {#if others.length}
      <p class="small muted">Attach another result below this one:</p>
      <div class="picks">
        {#each others as o (o.id)}
          <button class="pick" onclick={() => attach(o.id)}>
            <img src={previews[o.frames[0]]} alt="" />
            <span class="small">{o.frames.length} screenshots</span>
          </button>
        {/each}
      </div>
    {/if}
  </Sheet>

  <Sheet open={exportOpen} title="Export" onclose={() => (exportOpen = false)}>
    <label class="toggle">
      <input type="checkbox" bind:checked={removeBars} />
      <span>Remove status and tab bars</span>
    </label>
    <p class="small muted">PNG, {result.width} px wide, full quality.</p>
    <button class="btn primary block" onclick={exportPng}>Save image</button>
  </Sheet>

  <Sheet open={menuOpen} title="More" onclose={() => (menuOpen = false)}>
    <p class="small muted">A debug bundle saves the original screenshots and this plan as a ZIP on your device, to reproduce a bad stitch. Nothing is sent anywhere.</p>
    <button class="btn block" onclick={() => ((menuOpen = false), onbundle())}>Save debug bundle</button>
  </Sheet>

  {#if busy}
    <div class="busy" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span>{busy}…</div>
  {/if}
{/if}

<style>
  .page {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: calc(6px + env(safe-area-inset-top)) 8px 6px;
    background: color-mix(in srgb, var(--paper) 92%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--line);
  }
  .back {
    padding: 0 12px;
  }
  .title {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.2;
  }
  .canvas {
    flex: 1;
    width: 100%;
    max-width: 560px;
    margin: 16px auto 0;
    padding: 0 16px 230px;
  }
  .canvas :global(.stack) {
    border-radius: 12px;
    box-shadow: var(--shadow);
  }
  .dock {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 20;
    background: var(--card);
    border-top: 1px solid var(--line);
    padding: 10px 16px calc(12px + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .dock > * {
    width: 100%;
    max-width: 560px;
    margin: 0 auto;
  }
  .msg {
    margin: 0 auto;
    color: var(--ink-2);
  }
  .strip {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    padding: 4px 2px;
    scrollbar-width: none;
  }
  .frame {
    position: relative;
    flex: none;
    width: 44px;
    height: 88px;
    border-radius: 8px;
    overflow: hidden;
    background: var(--grey-bg);
    outline: 2px solid transparent;
    outline-offset: 1px;
  }
  .frame img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
  }
  .frame.sel {
    outline-color: var(--accent);
  }
  .frame .n {
    position: absolute;
    left: 3px;
    bottom: 3px;
    font-size: 11px;
    font-weight: 700;
    background: var(--card);
    border-radius: 4px;
    padding: 0 4px;
  }
  .frame.add {
    font-size: 24px;
    color: var(--ink-2);
    border: 1.5px dashed var(--line);
    background: transparent;
  }
  .joint {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--line);
  }
  .joint.flag {
    background: var(--amber);
  }
  .joint.gap {
    width: 10px;
    height: 0;
    border-radius: 0;
    border-top: 2px dashed var(--ink-3);
    background: none;
  }
  .tools {
    display: flex;
    gap: 8px;
  }
  .tools .btn {
    flex: 1;
    padding: 0 8px;
  }
  .danger {
    color: var(--danger);
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 12px 0;
  }
  .col {
    display: grid;
    gap: 8px;
    margin-top: 12px;
  }
  .picks {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    gap: 10px;
    margin-bottom: 12px;
  }
  .pick {
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: left;
  }
  .pick img {
    width: 100%;
    aspect-ratio: 1 / 2;
    object-fit: cover;
    object-position: top;
    border-radius: 8px;
    background: var(--grey-bg);
  }
  .pick span {
    word-break: break-all;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    font-weight: 500;
  }
  .toggle input {
    width: 22px;
    height: 22px;
    accent-color: var(--accent);
  }
  .busy {
    position: fixed;
    left: 50%;
    top: calc(64px + env(safe-area-inset-top));
    transform: translateX(-50%);
    z-index: 60;
    display: flex;
    align-items: center;
    gap: 10px;
    background: var(--ink);
    color: var(--paper);
    padding: 10px 16px;
    border-radius: 999px;
    font-size: 14px;
    font-weight: 600;
  }
  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
