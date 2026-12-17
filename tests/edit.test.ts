import { describe, expect, test } from 'vitest';
import { insertFrames, markReviewed, mergeResults, moveFrame, pendingReview, removeFrame, setJoinDy, splitAt } from '../src/engine/edit';
import { FrameCache } from '../src/engine/seam';
import { CaseBuilder } from './generator/case';
import { evaluate, runEngine } from './harness';

async function setup(frames = 6) {
  const b = new CaseBuilder('edit', 11);
  b.sequence({ content: 'chat', frames });
  const c = b.build();
  const { plan, fps } = await runEngine(c);
  const cache = new FrameCache((id) => c.frames[id].img);
  return { c, plan, fps, cache, r: plan.results[0] };
}

describe('review edits', () => {
  test('split at a join makes two results', async () => {
    const { plan, r } = await setup();
    const frames = [...r.frames];
    splitAt(plan, r.id, 2);
    expect(plan.results.map((x) => x.frames)).toEqual([frames.slice(0, 3), frames.slice(3)]);
  });

  test('next fit changes the shift and re-places the seam', async () => {
    const { plan, fps, cache, r } = await setup();
    const l = r.links[1];
    if (l.kind !== 'join') throw new Error('expected join');
    const before = l.dy;
    await setJoinDy(plan, fps, cache, r.id, 1, before + 10);
    expect(l.dy).toBe(before + 10);
    expect(l.seam).toBeGreaterThanOrEqual(r.bands.top);
    expect(l.reviewed).toBe(true);
  });

  test('moving a frame out of order and back restores a correct result', async () => {
    const { c, plan, fps, cache, r } = await setup();
    await moveFrame(plan, fps, cache, r.id, 1, 4);
    expect(evaluate(c, plan).unflaggedCorrect).toBeLessThan(5);
    await moveFrame(plan, fps, cache, r.id, 4, 1);
    const s = evaluate(c, plan);
    expect(s.silentWrong).toBe(0);
    expect(s.unflaggedCorrect).toBe(5);
    expect(s.badComposites).toBe(0);
  });

  test('remove a middle frame relinks its neighbours; add it back', async () => {
    const { c, plan, fps, cache, r } = await setup(7);
    const f = r.frames[3];
    await removeFrame(plan, fps, cache, r.id, 3);
    expect(plan.unmatched.map((u) => u.id)).toContain(f);
    expect(r.frames).not.toContain(f);
    await insertFrames(plan, fps, cache, r.id, [f], 3);
    expect(plan.unmatched.map((u) => u.id)).not.toContain(f);
    const s = evaluate(c, plan);
    expect(s.problems).toEqual([]);
    expect(s.unflagged).toBe(6);
  });

  test('merge two results split earlier', async () => {
    const { c, plan, fps, cache, r } = await setup();
    splitAt(plan, r.id, 2);
    const [up, low] = plan.results;
    await mergeResults(plan, fps, cache, up.id, low.id);
    expect(plan.results).toHaveLength(1);
    const s = evaluate(c, plan);
    expect(s.problems).toEqual([]);
  });

  test('flagged links are pending until reviewed', async () => {
    const b = new CaseBuilder('pending', 4);
    b.sequence({ content: 'feed', frames: 6, skip: [3], step: [0.6, 0.8] });
    const c = b.build();
    const { plan } = await runEngine(c);
    const r = plan.results[0];
    const pending = pendingReview(r);
    expect(pending.length).toBe(1);
    markReviewed(plan, r.id, pending[0]);
    expect(pendingReview(r)).toEqual([]);
  });
});
