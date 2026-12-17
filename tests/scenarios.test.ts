import { describe, expect, test } from 'vitest';
import { CaseBuilder, type SequenceSpec, type TruthFrame } from './generator/case';
import { evaluate, runEngine } from './harness';

/** The problems other stitchers fail on, one generated case each. */
async function run(name: string, spec: SequenceSpec, seed = 2) {
  const b = new CaseBuilder(name, seed);
  b.sequence(spec);
  const c = b.build();
  const { plan } = await runEngine(c);
  return { c, plan, stats: evaluate(c, plan) };
}

describe('scenarios', () => {
  test.each(['chat', 'feed', 'article', 'table', 'mixed'] as const)('%s: shuffled frames stitch exactly', async (content) => {
    const { plan, stats } = await run(content, { content, frames: 8 });
    expect(stats.problems).toEqual([]);
    expect(plan.results).toHaveLength(1);
    expect(stats.unflagged).toBe(7);
    expect(stats.composites).toBe(1);
  });

  test('dark mode', async () => {
    const { stats } = await run('dark', { content: 'chat', frames: 8, dark: true });
    expect(stats.problems).toEqual([]);
    expect(stats.unflagged).toBe(7);
  });

  test('status bar clock changes, sticky header and tab bar appear once', async () => {
    const { plan, stats } = await run('chrome', { content: 'feed', frames: 6 });
    const r = plan.results[0];
    expect(r.bands.top).toBeGreaterThan(0);
    expect(r.bands.bottom).toBeGreaterThan(0);
    // The composite check compares against header-once, footer-once truth.
    expect(stats.composites).toBe(1);
    expect(stats.badComposites).toBe(0);
  });

  test('header collapsing mid-sequence splits instead of forcing a stitch', async () => {
    const { plan, stats } = await run('collapse', { content: 'chat', frames: 8, chromeChange: { at: 4, chrome: { header: 0 } } });
    expect(stats.silentWrong).toBe(0);
    expect(plan.results.length).toBeGreaterThanOrEqual(2);
    expect(stats.badComposites).toBe(0);
  });

  test('keyboard opening splits the sequence', async () => {
    const { plan, stats } = await run('keyboard', { content: 'chat', frames: 8, chromeChange: { at: 4, chrome: { tab: 500 } } });
    expect(stats.silentWrong).toBe(0);
    expect(plan.results.length + plan.unmatched.length).toBeGreaterThanOrEqual(2);
  });

  test('repeated identical rows never produce a silent wrong join', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const { stats } = await run('settings', { content: 'settings', frames: 8 }, seed);
      expect(stats.silentWrong, stats.problems.join('\n')).toBe(0);
      expect(stats.badComposites).toBe(0);
    }
  });

  test('large blank overlap is flagged or split, never guessed', async () => {
    const { stats } = await run('blank', { content: 'article', frames: 8, blankRun: 900 });
    expect(stats.silentWrong).toBe(0);
    expect(stats.wrongGaps).toBe(0);
  });

  test('missing screenshot: gap from file metadata, shown for review', async () => {
    const { plan, stats } = await run('gap', { content: 'feed', frames: 8, skip: [4], step: [0.6, 0.8] });
    expect(stats.silentWrong).toBe(0);
    expect(stats.gaps).toBe(1);
    expect(stats.wrongGaps).toBe(0);
    const gap = plan.results[0].links.find((l) => l.kind === 'gap')!;
    expect(gap.reviewed).toBe(false);
  });

  test('missing screenshot without metadata: two separate results', async () => {
    const { plan, stats } = await run('gap-nometa', { content: 'feed', frames: 8, skip: [4], step: [0.6, 0.8], noMetadata: true });
    expect(stats.gaps).toBe(0);
    expect(plan.results).toHaveLength(2);
    expect(stats.problems).toEqual([]);
  });

  test('changed element inside the overlap (timestamp ticking)', async () => {
    const { stats } = await run('changing', { content: 'chat', frames: 8, changing: true });
    expect(stats.silentWrong).toBe(0);
    expect(stats.unflagged).toBe(7);
  });

  test.each([60, 75, 90])('JPEG recompression at quality %i', async (q) => {
    const { plan, stats } = await run(`jpeg${q}`, { content: 'mixed', frames: 8, jpeg: q });
    expect(stats.problems).toEqual([]);
    expect(stats.unflagged).toBe(7);
    expect(plan.tau['590x1278']).toBeGreaterThanOrEqual(3);
  });

  test('small scroll steps (frame 1 overlaps frame 3)', async () => {
    const { stats } = await run('small', { content: 'chat', frames: 10, step: [0.12, 0.3] });
    expect(stats.problems).toEqual([]);
    expect(stats.unflagged).toBe(9);
  });

  test('shuffled batch: two sequences, another size, duplicates and an unrelated image', async () => {
    const b = new CaseBuilder('batch', 3);
    const s1 = b.sequence({ content: 'chat', frames: 6 });
    b.sequence({ content: 'article', frames: 5, dark: true });
    b.sequence({ content: 'feed', frames: 4, width: 640, height: 1386 });
    b.duplicate(s1[2]);
    b.duplicate(s1[4]);
    b.unrelated();
    const c = b.build();
    const { plan } = await runEngine(c);
    const stats = evaluate(c, plan);
    expect(stats.problems).toEqual([]);
    expect(plan.results).toHaveLength(3);
    expect(plan.duplicates).toHaveLength(2);
    const unrelated = [...c.truth.entries()].find(([, t]) => 'unrelated' in t)![0];
    expect(plan.unmatched.map((u) => u.id)).toEqual([unrelated]);
  });

  // Telegram, iMessage and others blur the content behind the header and input bar, so the "fixed"
  // bars differ in every frame; a floating button sits just above the input bar.
  const translucent = { header: 128, tab: 128, translucent: true, floating: true };

  test.each([
    ['chat', true],
    ['chat', false],
    ['feed', true],
    ['feed', false],
  ] as const)('translucent bars (%s, dark %s): content behind the bars is not a mismatch', async (content, dark) => {
    for (const seed of [1, 2, 3, 4]) {
      const { plan, stats } = await run('translucent', { content, dark, frames: 6, step: [0.3, 0.55], chrome: translucent }, seed);
      expect(stats.problems, `seed ${seed}`).toEqual([]);
      expect(plan.results, `seed ${seed}`).toHaveLength(1);
      expect(stats.unflagged, `seed ${seed}`).toBe(5);
      expect(stats.badComposites).toBe(0);
    }
  });

  // Static chrome that changes splits the sequence. Behind translucent bars the content itself is
  // what matches, so a keyboard frame can join at its true shift; since its frosted keyboard can't
  // match anything, it can only end a chain unflagged, which is how that screenshot looked.
  test('translucent bars with the keyboard opening: content shifts always true', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const b = new CaseBuilder('translucent-kb', seed);
      b.sequence({ content: 'chat', frames: 8, step: [0.3, 0.55], chrome: translucent, chromeChange: { at: 4, chrome: { tab: 500 } } });
      const c = b.build();
      const { plan } = await runEngine(c);
      for (const r of plan.results)
        r.links.forEach((l, i) => {
          const a = c.truth.get(r.frames[i]) as TruthFrame;
          const t = c.truth.get(r.frames[i + 1]) as TruthFrame;
          if (l.kind !== 'join' || l.status !== 'ok') return;
          expect(l.dy, `seed ${seed}`).toBe(t.scroll - a.scroll);
          if (a.part === 1) expect.fail(`seed ${seed}: keyboard frame joined unflagged mid-chain`);
        });
    }
  });

  test('a single screenshot is its own result', async () => {
    const { plan } = await run('single', { content: 'chat', frames: 1 });
    expect(plan.results).toHaveLength(1);
    expect(plan.results[0].frames).toHaveLength(1);
  });
});
