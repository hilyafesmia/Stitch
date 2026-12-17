import { bandChange, CONFIG, minEvidence, VERSION } from './config';
import { estimateBands, maxBands, median, pairBands, refineBandsForJoin } from './bands';
import { findDuplicates, groupBySize, groupKey, isLossy } from './group';
import { edgeTrim, matchPair, measureNoise, RowIndex, verify, vote } from './match';
import { buildOrder, joinChainsWithGaps, type Chain } from './order';
import type { Bands, Fingerprint, FrameMeta, PairMatch, Plan, Result } from './types';

export type Progress = (stage: string, done: number, total: number) => void;

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Stage 3 for every pair. Each pair uses the group bands widened by what is static in both frames. */
type TauFor = (a: number, b: number) => number;

function allPairs(ids: number[], fps: Map<number, Fingerprint>, bands: Bands, tauFor: TauFor, trim?: Bands): PairMatch[] {
  const index = new Map(ids.map((id) => [id, new RowIndex(fps.get(id)!, bands)]));
  const out: PairMatch[] = [];
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const a = fps.get(ids[i])!;
      const b = fps.get(ids[j])!;
      const tau = tauFor(ids[i], ids[j]);
      const pb = maxBands(bands, pairBands(a, b, tau));
      const m = matchPair(index.get(ids[i])!, index.get(ids[j])!, pb, tau, ids[i], ids[j], trim);
      if (m) out.push(m);
    }
  return out;
}

/** Bands of one join after refinement: rows explained by the shift belong to the scrolling area. */
function joinBands(chain: Chain, i: number, dy: number, fps: Map<number, Fingerprint>, matches: Map<string, PairMatch>, group: Bands, tauFor: TauFor): Bands {
  const a = chain.frames[i];
  const b = chain.frames[i + 1];
  const tau = tauFor(a, b);
  const start = matches.get(pairKey(a, b))?.bands ?? maxBands(group, pairBands(fps.get(a)!, fps.get(b)!, tau));
  return refineBandsForJoin(fps.get(a)!, fps.get(b)!, dy, start, tau);
}

/**
 * Bands are measured per join. Where they change (keyboard opened, banner appeared, header
 * collapsed), the chain splits instead of forcing one stitch.
 */
function splitOnBandChange(
  chains: Chain[],
  fps: Map<number, Fingerprint>,
  matches: Map<string, PairMatch>,
  group: Bands,
  tau: TauFor,
  translucent?: { slack: number },
): { chains: Chain[]; singles: number[] } {
  const out: Chain[] = [];
  const singles: number[] = [];
  for (const c of chains) {
    const lim = Math.max(translucent?.slack ?? 0, bandChange(fps.get(c.frames[0])!.height));
    const near = (p: Bands, q: Bands) => Math.abs(p.top - q.top) <= lim && Math.abs(p.bottom - q.bottom) <= lim;
    let seg: Chain = { frames: [c.frames[0]], links: [] };
    let segBands: Bands[] = [];
    const close = () => {
      if (seg.frames.length === 1) singles.push(seg.frames[0]);
      else out.push({ ...seg, bands: { top: median(segBands.map((b) => b.top)), bottom: median(segBands.map((b) => b.bottom)) } });
    };
    c.links.forEach((l, i) => {
      // Translucent bars: a join's bands are what it needed to fit. Shrinking them to the rows that
      // happen to agree would make a half-hidden floating button look like a band change.
      const jb =
        l.kind !== 'join'
          ? null
          : translucent
            ? maxBands(group, matches.get(pairKey(c.frames[i], c.frames[i + 1]))?.bands ?? group)
            : joinBands(c, i, l.dy, fps, matches, group, tau);
      const prev = segBands[segBands.length - 1];
      if (jb && prev && !near(jb, prev)) {
        close();
        seg = { frames: [c.frames[i + 1]], links: [] };
        segBands = [];
        return;
      }
      if (jb) segBands.push(jb);
      seg.frames.push(c.frames[i + 1]);
      seg.links.push(l);
    });
    close();
  }
  return { chains: out, singles };
}

/**
 * Translucent bars: when most frames found no partner, the "fixed" bars may not be static at all
 * (content blurred behind them). Look for runs of disagreeing rows at the overlap edges of each
 * pair's best shift; the median over pairs that then fit becomes the group's bands.
 */
function discoverTranslucentBars(ids: number[], fps: Map<number, Fingerprint>, bands: Bands, tauFor: TauFor): Bands | null {
  const h = fps.get(ids[0])!.height;
  const zone = Math.round(h * CONFIG.chromeZoneFraction);
  const limit = { top: zone, bottom: zone };
  const index = new Map(ids.map((id) => [id, new RowIndex(fps.get(id)!, bands)]));
  const tops: number[] = [];
  const bottoms: number[] = [];
  let tried = 0;
  for (let i = 0; i < ids.length && tried < 200; i++)
    for (let j = i + 1; j < ids.length && tried < 200; j++, tried++) {
      const a = fps.get(ids[i])!;
      const b = fps.get(ids[j])!;
      const tau = tauFor(ids[i], ids[j]);
      for (const v of vote(index.get(ids[i])!, b, bands).slice(0, 2)) {
        const tb = edgeTrim(a, b, bands, v.dy, tau, limit);
        const c = verify(a, b, tb, v.dy, tau, v.votes);
        if (c.fits && c.evidence >= minEvidence(h)) {
          tops.push(tb.top);
          bottoms.push(tb.bottom);
          break;
        }
      }
    }
  if (tops.length < Math.min(2, ids.length - 1)) return null;
  // A pair can only under-measure fixed chrome (content that happens to look like the overlay), so
  // take an upper quantile rather than the median: a floating button is often half hidden.
  const found = { top: Math.max(bands.top, quantile(tops, 0.75)), bottom: Math.max(bands.bottom, quantile(bottoms, 0.75)) };
  return found.top > bands.top || found.bottom > bands.bottom ? found : null;
}

function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((p, r) => p - r);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
}

/** Lossy inputs: raise the noise threshold from the noise measured on likely-correct shifts. */
function calibrateTau(ids: number[], lossy: Set<number>, fps: Map<number, Fingerprint>, bands: Bands): number {
  const noise: number[] = [];
  const sample = ids.slice(0, 16);
  for (let i = 0; i < sample.length; i++) {
    const ia = new RowIndex(fps.get(sample[i])!, bands);
    for (let j = i + 1; j < sample.length; j++) {
      if (!lossy.has(sample[i]) && !lossy.has(sample[j])) continue;
      const b = fps.get(sample[j])!;
      const top = vote(ia, b, bands)[0];
      if (!top) continue;
      const n = measureNoise(ia.fp, b, bands, top.dy);
      if (Number.isFinite(n)) noise.push(n);
    }
  }
  if (!noise.length) return CONFIG.tau;
  noise.sort((p, q) => p - q);
  const level = noise[Math.floor(noise.length * 0.25)];
  return Math.min(CONFIG.tauMax, Math.max(CONFIG.tau, Math.ceil(level * 2 + 1)));
}

/** Stage 2 refinement from confident joins: the median over joins, so one odd pair can't move a band. */
function refineBands(chains: Chain[], fps: Map<number, Fingerprint>, matches: Map<string, PairMatch>, bands: Bands, tau: TauFor): Bands {
  const tops: number[] = [];
  const bottoms: number[] = [];
  for (const c of chains)
    c.links.forEach((l, i) => {
      if (l.kind !== 'join' || l.status !== 'ok') return;
      const r = joinBands(c, i, l.dy, fps, matches, bands, tau);
      tops.push(r.top);
      bottoms.push(r.bottom);
    });
  if (!tops.length) return bands;
  return { top: median(tops), bottom: median(bottoms) };
}

export interface GroupAnalysis {
  key: string;
  tau: number;
  bands: Bands;
  chains: Chain[];
  singles: number[];
  duplicates: { id: number; of: number; reason: string }[];
}

export function analyzeGroup(frames: FrameMeta[], fps: Map<number, Fingerprint>): GroupAnalysis {
  const key = groupKey(frames[0]);
  const lossySet = new Set(frames.filter((f) => isLossy(f.type)).map((f) => f.id));
  const lossy = lossySet.size > 0;
  let tau: number = CONFIG.tau;
  const dup = findDuplicates(frames, fps, lossy ? CONFIG.tauMax : tau);
  const ids = dup.kept.map((f) => f.id);
  const meta = new Map(frames.map((f) => [f.id, f]));
  if (ids.length === 1) {
    return { key, tau, bands: { top: 0, bottom: 0 }, chains: [{ frames: ids, links: [] }], singles: [], duplicates: dup.duplicates };
  }
  const list = ids.map((id) => fps.get(id)!);
  let bands = estimateBands(list, tau);
  if (lossy) {
    tau = calibrateTau(ids, lossySet, fps, bands);
    bands = estimateBands(list, tau);
  }
  // Lossless pairs keep the strict threshold even in a group with some lossy frames.
  const tauFor: TauFor = (a, b) => (lossySet.has(a) || lossySet.has(b) ? tau : CONFIG.tau);
  let matches = allPairs(ids, fps, bands, tauFor);
  let byPair = new Map(matches.map((m) => [pairKey(m.a, m.b), m]));
  let order = buildOrder(ids, matches);
  // Most frames left alone: the bars may be translucent rather than static.
  if (order.singles.length * 3 > ids.length) {
    const bars = discoverTranslucentBars(ids, fps, bands, tauFor);
    if (bars) {
      bands = bars;
      const h = list[0].height;
      const slack = Math.round(h * CONFIG.trimSlackFraction);
      const trim = { top: bands.top + slack, bottom: bands.bottom + slack };
      const again = allPairs(ids, fps, bands, tauFor, trim);
      const reorder = buildOrder(ids, again);
      if (reorder.singles.length < order.singles.length) {
        matches = again;
        byPair = new Map(matches.map((m) => [pairKey(m.a, m.b), m]));
        order = reorder;
        // Translucent bars aren't static, so refinement against zero shift doesn't apply.
        // Their blurred edges vary by frame, so only a change bigger than the trim slack splits.
        const split = splitOnBandChange(order.chains, fps, byPair, bands, tauFor, { slack });
        const chains = joinChainsWithGaps(split.chains, meta);
        return { key, tau, bands, chains, singles: [...order.singles, ...split.singles], duplicates: [...dup.duplicates, ...order.duplicates] };
      }
    }
  }
  const refined = refineBands(order.chains, fps, byPair, bands, tauFor);
  // Blank rows can make the first estimate swallow content; match again with the refined bands.
  if (refined.top < bands.top || refined.bottom < bands.bottom) {
    bands = { top: Math.min(bands.top, refined.top), bottom: Math.min(bands.bottom, refined.bottom) };
    matches = allPairs(ids, fps, bands, tauFor);
    byPair = new Map(matches.map((m) => [pairKey(m.a, m.b), m]));
    order = buildOrder(ids, matches);
  }
  const split = splitOnBandChange(order.chains, fps, byPair, bands, tauFor);
  const chains = joinChainsWithGaps(split.chains, meta);
  return { key, tau, bands, chains, singles: [...order.singles, ...split.singles], duplicates: [...dup.duplicates, ...order.duplicates] };
}

/** Stages 1–4 from fingerprints alone. Seams and full-resolution checks follow in `finalize`. */
export function analyze(
  frames: FrameMeta[],
  fps: Map<number, Fingerprint>,
  unsupported: { name: string; reason: string }[] = [],
  progress?: Progress,
): Plan {
  const plan: Plan = { version: VERSION, frames, results: [], duplicates: [], unmatched: [], unsupported, tau: {} };
  const groups = [...groupBySize(frames).values()];
  groups.forEach((g, gi) => {
    progress?.('matching', gi, groups.length);
    const r = analyzeGroup(g, fps);
    plan.tau[r.key] = r.tau;
    plan.duplicates.push(...r.duplicates);
    for (const id of r.singles) plan.unmatched.push({ id, reason: 'No overlap with any other screenshot of this size' });
    r.chains.forEach((c, ci) => {
      plan.results.push(makeResult(`${r.key}-${ci}`, c, c.bands ?? r.bands, g[0]));
    });
  });
  progress?.('matching', groups.length, groups.length);
  return plan;
}

export function makeResult(id: string, c: Chain, bands: Bands, size: { width: number; height: number }): Result {
  return { id, frames: c.frames, links: c.links, bands: { ...bands }, width: size.width, height: size.height };
}
