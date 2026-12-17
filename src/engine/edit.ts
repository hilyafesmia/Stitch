import { CONFIG } from './config';
import { judge, rankCandidates, RowIndex, verifyTrimmed, vote } from './match';
import { FrameCache, pairInfo, placeSeams } from './seam';
import type { Bands, Fingerprint, Link, Plan, Result } from './types';

/**
 * Review edits. Each edit changes the plan in place and re-runs only the joins it touches.
 */

export function findResult(plan: Plan, id: string): Result {
  const r = plan.results.find((x) => x.id === id);
  if (!r) throw new Error(`No result ${id}`);
  return r;
}

/** A join the user asked for (A directly above B): best positive shift, fitting or not. */
export function forcedJoin(a: Fingerprint, b: Fingerprint, bands: Bands, tau: number): Link {
  const voted = vote(new RowIndex(a, bands), b, bands).filter((v) => v.dy > 0).slice(0, 8);
  const slack = Math.round(a.height * CONFIG.trimSlackFraction);
  const limit = { top: bands.top + slack, bottom: bands.bottom + slack };
  const measured = rankCandidates(voted.map((v) => ({ ...verifyTrimmed(a, b, bands, v.dy, tau, -1, limit), votes: v.votes })));
  if (!measured.length) return { kind: 'gap', reviewed: false, reason: "These screenshots don't overlap" };
  const fitting = measured.filter((c) => c.fits);
  if (fitting.length) {
    const { status, confidence } = judge(fitting, a.height);
    return {
      kind: 'join',
      dy: fitting[0].dy,
      seam: -1,
      status,
      confidence,
      candidates: fitting.map((c) => c.dy),
      reviewed: false,
      note: status === 'ok' ? undefined : 'Several shifts fit',
      bands: fitting[0].bands,
    };
  }
  return {
    kind: 'join',
    dy: measured[0].dy,
    seam: -1,
    status: 'ambiguous',
    confidence: 0,
    candidates: measured.map((c) => c.dy),
    reviewed: false,
    note: 'Forced: no shift fits the whole overlap',
  };
}

function relink(plan: Plan, r: Result, fps: Map<number, Fingerprint>, i: number): void {
  const { tau } = pairInfo(plan, r, r.frames[i], r.frames[i + 1]);
  r.links[i] = forcedJoin(fps.get(r.frames[i])!, fps.get(r.frames[i + 1])!, r.bands, tau);
}

async function reseam(plan: Plan, r: Result, fps: Map<number, Fingerprint>, cache: FrameCache, from: number): Promise<void> {
  for (let i = Math.max(0, from); i < r.links.length; i++) {
    const l = r.links[i];
    if (l.kind === 'join') l.seam = -1;
    // Later seams only change when the chain constraint forces them; placeSeams checks that.
    if (i > from + 1) break;
  }
  await placeSeams(plan, r, fps, cache, Math.max(0, from));
}

/** "Next fit" / "Previous fit": use another verified shift for a join. */
export async function setJoinDy(plan: Plan, fps: Map<number, Fingerprint>, cache: FrameCache, id: string, i: number, dy: number): Promise<void> {
  const r = findResult(plan, id);
  const l = r.links[i];
  if (l.kind !== 'join') return;
  l.dy = dy;
  l.reviewed = true;
  l.seam = -1;
  await reseam(plan, r, fps, cache, i);
}

export function markReviewed(plan: Plan, id: string, i: number): void {
  const l = findResult(plan, id).links[i];
  if (l) l.reviewed = true;
}

/** "Split here": one result becomes two. */
export function splitAt(plan: Plan, id: string, i: number): void {
  const r = findResult(plan, id);
  const k = plan.results.indexOf(r);
  const upper: Result = { ...r, id: `${r.id}a`, frames: r.frames.slice(0, i + 1), links: r.links.slice(0, i) };
  const lower: Result = { ...r, id: `${r.id}b`, frames: r.frames.slice(i + 1), links: r.links.slice(i + 1) };
  plan.results.splice(k, 1, upper, lower);
}

/** Reorder: move a frame within a result; joins between frames that are no longer neighbours are redone. */
export async function moveFrame(plan: Plan, fps: Map<number, Fingerprint>, cache: FrameCache, id: string, from: number, to: number): Promise<void> {
  const r = findResult(plan, id);
  if (from === to || to < 0 || to >= r.frames.length) return;
  const old = new Map<string, Link>();
  r.links.forEach((l, i) => old.set(`${r.frames[i]}>${r.frames[i + 1]}`, l));
  const [f] = r.frames.splice(from, 1);
  r.frames.splice(to, 0, f);
  r.links = [];
  for (let i = 0; i + 1 < r.frames.length; i++) {
    const kept = old.get(`${r.frames[i]}>${r.frames[i + 1]}`);
    if (kept) r.links.push(kept);
    else {
      r.links.push({ kind: 'gap', reviewed: false, reason: '' });
      relink(plan, r, fps, i);
    }
  }
  await placeSeamsAll(plan, r, fps, cache);
}

async function placeSeamsAll(plan: Plan, r: Result, fps: Map<number, Fingerprint>, cache: FrameCache): Promise<void> {
  for (const l of r.links) if (l.kind === 'join') l.seam = -1;
  for (let i = 0; i < r.links.length; i++) await placeSeams(plan, r, fps, cache, i);
}

/** Take a frame out of a result; it goes to the unmatched tray. */
export async function removeFrame(plan: Plan, fps: Map<number, Fingerprint>, cache: FrameCache, id: string, index: number): Promise<void> {
  const r = findResult(plan, id);
  const [f] = r.frames.splice(index, 1);
  plan.unmatched.push({ id: f, reason: 'Removed during review' });
  if (r.frames.length <= 1) {
    plan.results.splice(plan.results.indexOf(r), 1);
    if (r.frames.length === 1) plan.unmatched.push({ id: r.frames[0], reason: 'Left alone after review' });
    return;
  }
  if (index === 0) r.links.splice(0, 1);
  else if (index === r.frames.length) r.links.splice(index - 1, 1);
  else {
    r.links.splice(index - 1, 2, r.links[index - 1]);
    relink(plan, r, fps, index - 1);
  }
  await placeSeamsAll(plan, r, fps, cache);
}

/** "Link these": put an unmatched frame (or another result's frames) into a result at a position. */
export async function insertFrames(
  plan: Plan,
  fps: Map<number, Fingerprint>,
  cache: FrameCache,
  id: string,
  frames: number[],
  at: number,
): Promise<void> {
  const r = findResult(plan, id);
  for (const f of frames) {
    const u = plan.unmatched.findIndex((x) => x.id === f);
    if (u >= 0) plan.unmatched.splice(u, 1);
    for (const other of plan.results) {
      if (other === r) continue;
      const k = other.frames.indexOf(f);
      if (k >= 0) {
        other.frames.splice(k, 1);
        other.links.splice(Math.max(0, k - 1), 1);
      }
    }
  }
  plan.results = plan.results.filter((x) => x.frames.length > 0);
  r.frames.splice(at, 0, ...frames);
  r.links = [];
  // Recompute every link around the insertion; others are recomputed too, which is cheap on fingerprints.
  for (let i = 0; i + 1 < r.frames.length; i++) r.links.push({ kind: 'gap', reviewed: false, reason: '' });
  for (let i = 0; i + 1 < r.frames.length; i++) relink(plan, r, fps, i);
  await placeSeamsAll(plan, r, fps, cache);
}

/** Put the lower result directly below the upper one, forcing a join between them. */
export async function mergeResults(plan: Plan, fps: Map<number, Fingerprint>, cache: FrameCache, upperId: string, lowerId: string): Promise<void> {
  const up = findResult(plan, upperId);
  const low = findResult(plan, lowerId);
  if (up.width !== low.width || up.height !== low.height) throw new Error('Screenshots of different sizes cannot be joined');
  const i = up.frames.length - 1;
  up.frames.push(...low.frames);
  up.links.push({ kind: 'gap', reviewed: false, reason: '' }, ...low.links);
  plan.results.splice(plan.results.indexOf(low), 1);
  relink(plan, up, fps, i);
  const l = up.links[i];
  l.reviewed = l.kind === 'join' && l.status === 'ok';
  await placeSeamsAll(plan, up, fps, cache);
}

/** Links the user must look at before export. */
export function pendingReview(r: Result): number[] {
  const out: number[] = [];
  r.links.forEach((l, i) => {
    if (l.reviewed) return;
    if (l.kind === 'gap' || l.status === 'ambiguous') out.push(i);
  });
  return out;
}

