<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { Plan } from '../engine/types';
  import { deliver, missingFeatures, StitchClient, stamp } from './client';
  import Results from './Results.svelte';
  import Review from './Review.svelte';

  type Screen = 'pick' | 'working' | 'results' | 'review';

  const missing = missingFeatures();
  const client = missing.length ? null : new StitchClient();

  let screen = $state<Screen>('pick');
  let plan = $state<Plan | null>(null);
  let previews = $state<Record<number, string>>({});
  let progress = $state({ stage: 'Reading', done: 0, total: 1 });
  let reviewId = $state<string | null>(null);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  let input: HTMLInputElement | undefined = $state();

  if (client) client.onProgress = (p) => (progress = { stage: p.stage, done: p.done, total: Math.max(1, p.total) });

  function clearPreviews() {
    for (const u of Object.values(previews)) URL.revokeObjectURL(u);
    previews = {};
  }
  onDestroy(clearPreviews);

  async function start(files: File[]) {
    if (!client) return;
    const images = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|heic|heif|webp)$/i.test(f.name));
    if (!images.length) {
      error = 'Those files are not images. Choose screenshots (PNG, JPEG, HEIC or WebP).';
      return;
    }
    error = null;
    clearPreviews();
    screen = 'working';
    progress = { stage: 'Reading', done: 0, total: images.length };
    try {
      const res = await client.call('ingest', images);
      previews = Object.fromEntries(Object.entries(res.previews).map(([id, b]) => [id, URL.createObjectURL(b)]));
      plan = res.plan;
      if (res.plan.results.length === 1 && res.plan.results[0].frames.length > 1) {
        reviewId = res.plan.results[0].id;
        screen = 'review';
      } else screen = 'results';
    } catch (e) {
      if (e instanceof Error && e.message === 'Cancelled') screen = 'pick';
      else {
        error = e instanceof Error ? e.message : String(e);
        screen = 'pick';
      }
    }
  }

  function pick(e: Event) {
    const files = [...((e.currentTarget as HTMLInputElement).files ?? [])];
    (e.currentTarget as HTMLInputElement).value = '';
    if (files.length) start(files);
  }

  function drop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length && screen !== 'working') start(files);
  }

  function paste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length && screen !== 'working') start(files);
  }

  function cancel() {
    client?.cancel();
    screen = 'pick';
  }

  function restart() {
    plan = null;
    reviewId = null;
    clearPreviews();
    screen = 'pick';
  }

  async function bundle() {
    if (!client) return;
    try {
      const blob = await client.call('debugBundle');
      await deliver(blob, `stitch-debug-${stamp()}.zip`);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  const pct = $derived(Math.round((100 * progress.done) / progress.total));
</script>

<svelte:window
  ondragover={(e) => {
    e.preventDefault();
    if (screen !== 'working') dragging = true;
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dragging = false;
  }}
  ondrop={drop}
  onpaste={paste}
/>

{#if missing.length}
  <main class="pick">
    <h1 class="logo">Stitch</h1>
    <p class="lede">This browser is missing features Stitch needs ({missing.join(', ')}). It works in recent Safari (iOS 16.4 or later), Chrome, Edge and Firefox.</p>
  </main>
{:else if screen === 'pick'}
  <main class="pick" class:dragging>
    <div class="hero">
      <svg class="mark" viewBox="0 0 64 96" aria-hidden="true">
        <rect x="2" y="2" width="60" height="44" rx="8" />
        <rect x="2" y="50" width="60" height="44" rx="8" />
        <path d="M2 48h60" />
      </svg>
      <h1 class="logo">Stitch</h1>
      <p class="lede">Turn a run of scroll screenshots into one tall image, with no repeated headers and no visible seams.</p>
    </div>
    <div class="actions">
      <button class="btn primary block big" onclick={() => input?.click()}>Choose screenshots</button>
      <input bind:this={input} type="file" accept="image/*" multiple hidden onchange={pick} />
      <p class="small muted center">Your screenshots stay on this device. Nothing is uploaded.</p>
      <p class="small muted center desktop">You can also drop files here or paste them.</p>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </div>
    <ul class="how small muted">
      <li><b>Any order.</b> Order comes from what overlaps, not from file names.</li>
      <li><b>Mixed batches.</b> Several conversations, duplicates and stray photos are sorted out.</li>
      <li><b>No silent guesses.</b> If a join is uncertain, you see it before you export.</li>
    </ul>
  </main>
{:else if screen === 'working'}
  <main class="working" aria-live="polite">
    <p class="stage">{progress.stage}…</p>
    <div class="bar" role="progressbar" aria-valuenow={pct} aria-valuemin="0" aria-valuemax="100"><span style:width="{pct}%"></span></div>
    <p class="small muted mono">{progress.done} / {progress.total}</p>
    <button class="btn ghost" onclick={cancel}>Cancel</button>
  </main>
{:else if screen === 'results' && plan}
  <Results {plan} {previews} onopen={(id) => ((reviewId = id), (screen = 'review'))} onrestart={restart} onbundle={bundle} />
{:else if screen === 'review' && plan && reviewId && client}
  <Review
    {client}
    {plan}
    {previews}
    resultId={reviewId}
    onplan={(p) => (plan = p)}
    onback={() => (screen = 'results')}
    onbundle={bundle}
    onswitch={(id) => (reviewId = id)}
  />
{/if}

{#if dragging && screen !== 'working'}
  <div class="dropzone" aria-hidden="true">Drop screenshots to stitch</div>
{/if}

<style>
  .pick {
    max-width: 480px;
    margin: 0 auto;
    min-height: 100dvh;
    padding: calc(40px + env(safe-area-inset-top)) 24px calc(32px + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 32px;
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 6vh;
  }
  .mark {
    width: 36px;
    fill: none;
    stroke: var(--accent);
    stroke-width: 4;
  }
  .mark path {
    stroke-dasharray: 6 5;
  }
  .logo {
    font-size: 40px;
    letter-spacing: -0.02em;
    margin: 0;
    line-height: 1;
  }
  .lede {
    font-size: 19px;
    color: var(--ink-2);
    margin: 0;
    max-width: 30ch;
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .big {
    min-height: 60px;
    font-size: 18px;
  }
  .center {
    text-align: center;
    margin: 0;
  }
  .desktop {
    display: none;
  }
  @media (pointer: fine) {
    .desktop {
      display: block;
    }
  }
  .error {
    color: var(--danger);
    margin: 0;
    text-align: center;
  }
  .how {
    list-style: none;
    padding: 0;
    margin: auto 0 0;
    display: grid;
    gap: 10px;
    border-top: 1px solid var(--line);
    padding-top: 20px;
  }
  .how b {
    color: var(--ink);
  }
  .working {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 24px;
  }
  .stage {
    font-size: 20px;
    font-weight: 600;
    margin: 0;
  }
  .bar {
    width: min(320px, 80vw);
    height: 6px;
    border-radius: 3px;
    background: var(--grey-bg);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.2s ease;
  }
  .working p {
    margin: 0;
  }
  .dropzone {
    position: fixed;
    inset: 12px;
    border: 2px dashed var(--accent);
    border-radius: 20px;
    background: color-mix(in srgb, var(--paper) 85%, transparent);
    display: grid;
    place-items: center;
    font-size: 20px;
    font-weight: 600;
    color: var(--accent);
    z-index: 50;
    pointer-events: none;
  }
</style>
