import { describe, expect, test } from 'vitest';
import { CaseBuilder } from './generator/case';
import { rng } from './generator/raster';
import { addStats, emptyStats, evaluate, runEngine, type Stats } from './harness';

/**
 * Release gates, run by `npm test` and by CI before every deploy:
 *   - silent wrong stitches: 0
 *   - exact order and dy on ≥ 99% of unflagged joins
 *   - flag rate under 5% on cases without built-in ambiguity
 *   - a 30-frame sequence processes in under 3 s
 */

const CONTENTS = ['chat', 'feed', 'article', 'table', 'mixed'] as const;

function randomCase(seed: number, hard: boolean) {
  const r = rng(seed * 7919);
  const b = new CaseBuilder(`random-${hard ? 'hard' : 'plain'}-${seed}`, seed);
  const seqs = 1 + Math.floor(r() * 2);
  for (let s = 0; s < seqs; s++) {
    b.sequence({
      content: hard && r() < 0.4 ? 'settings' : CONTENTS[Math.floor(r() * CONTENTS.length)],
      dark: r() < 0.3,
      frames: 3 + Math.floor(r() * 8),
      step: r() < 0.3 ? [0.15, 0.4] : [0.35, 0.85],
      jpeg: r() < 0.25 ? 60 + Math.floor(r() * 31) : undefined,
      changing: r() < 0.2,
      blankRun: hard && r() < 0.3 ? 600 : undefined,
      skip: hard && r() < 0.3 ? [2] : undefined,
    });
  }
  if (r() < 0.3) b.unrelated();
  return b.build();
}

describe('release gates', () => {
  let plain: Stats = emptyStats();
  let hard: Stats = emptyStats();

  test('plain cases', async () => {
    for (let seed = 1; seed <= 24; seed++) {
      const c = randomCase(seed, false);
      const { plan } = await runEngine(c);
      plain = addStats(plain, evaluate(c, plan));
    }
    expect(plain.silentWrong, plain.problems.join('\n')).toBe(0);
    expect(plain.unflaggedCorrect / plain.unflagged).toBeGreaterThanOrEqual(0.99);
    expect(plain.flagged / plain.joins, `flagged ${plain.flagged} of ${plain.joins}`).toBeLessThan(0.05);
    expect(plain.badComposites, plain.problems.join('\n')).toBe(0);
  });

  test('hard cases (repeated rows, blank overlaps, missing screenshots)', async () => {
    for (let seed = 101; seed <= 124; seed++) {
      const c = randomCase(seed, true);
      const { plan } = await runEngine(c);
      hard = addStats(hard, evaluate(c, plan));
    }
    expect(hard.silentWrong, hard.problems.join('\n')).toBe(0);
    expect(hard.wrongGaps, hard.problems.join('\n')).toBe(0);
    expect(hard.unflaggedCorrect / hard.unflagged).toBeGreaterThanOrEqual(0.99);
    expect(hard.badComposites, hard.problems.join('\n')).toBe(0);
  });

  test('30 iPhone-sized frames process in under 3 seconds', async () => {
    const b = new CaseBuilder('perf', 42);
    b.sequence({ content: 'mixed', frames: 30, width: 1179, height: 2556 });
    const c = b.build();
    const { plan, ms } = await runEngine(c);
    const s = evaluate(c, plan);
    process.stderr.write(`30 frames at 1179×2556: ${Math.round(ms)} ms\n`);
    expect(s.silentWrong).toBe(0);
    expect(s.unflagged).toBe(29);
    expect(ms).toBeLessThan(3000);
  });

  test('55 frames complete', async () => {
    const b = new CaseBuilder('long', 43);
    b.sequence({ content: 'chat', frames: 55 });
    const c = b.build();
    const { plan } = await runEngine(c);
    const s = evaluate(c, plan);
    expect(s.problems).toEqual([]);
    expect(plan.results).toHaveLength(1);
    expect(s.unflagged).toBe(54);
  });

  test('summary', () => {
    process.stderr.write(`plain: ${JSON.stringify({ ...plain, problems: undefined })}\nhard: ${JSON.stringify({ ...hard, problems: undefined })}\n`);
  });
});
