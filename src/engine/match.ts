import { CONFIG, minEvidence, trimGap } from './config';
import { isTextured, profileKey, rowDiff } from './fingerprint';
import type { Bands, Candidate, Fingerprint, JoinStatus, PairMatch } from './types';

/** Hash index of a frame's textured scrolling-area rows, reused across all pairs it takes part in. */
export class RowIndex {
  readonly map = new Map<number, number[]>();
  private periods: number[] | null = null;
  constructor(
    readonly fp: Fingerprint,
    readonly bands: Bands,
  ) {
    const h = fp.height;
    for (let y = bands.top; y < h - bands.bottom; y++) {
      if (!isTextured(fp, y)) continue;
      const k = profileKey(fp, y);
      let list = this.map.get(k);
      if (!list) this.map.set(k, (list = []));
      list.push(y);
    }
  }

  /** Shifts at which this frame looks like itself (repeated rows, list items, bubbles). */
  selfPeriods(): number[] {
    if (!this.periods) {
      this.periods = vote(this, this.fp, this.bands, true)
        .filter((v) => Math.abs(v.dy) > CONFIG.consistencyPx)
        .sort((p, q) => q.votes - p.votes)
        .slice(0, 6)
        .map((v) => v.dy);
    }
    return this.periods;
  }
}

/** Overlap of B rows for a signed shift: B row y ↔ A row y + dy. */
export function overlapRange(h: number, bands: Bands, dy: number): [number, number] {
  const lo = Math.max(bands.top, bands.top - dy);
  const hi = Math.min(h - bands.bottom, h - bands.bottom - dy);
  return [lo, hi];
}

/** Step 2: judge a shift on the whole overlap, never a window. */
export function verify(a: Fingerprint, b: Fingerprint, bands: Bands, dy: number, tau: number, votes = 0): Candidate {
  const [lo, hi] = overlapRange(a.height, bands, dy);
  const n = Math.max(0, hi - lo);
  let agree = 0;
  let tex = 0;
  let texAgree = 0;
  // Early exit once the fit can no longer be reached.
  const maxMiss = n * (1 - CONFIG.fitMin);
  let miss = 0;
  for (let y = lo; y < hi; y++) {
    const ok = rowDiff(a, y + dy, b, y) < tau;
    const t = isTextured(a, y + dy) || isTextured(b, y);
    if (ok) agree++;
    else if (++miss > maxMiss + 1 && votes >= 0) {
      return { dy, fit: agree / n, texFit: 0, evidence: texAgree, overlap: n, votes, fits: false };
    }
    if (t) {
      tex++;
      if (ok) texAgree++;
    }
  }
  const fit = n ? agree / n : 0;
  const texFit = tex ? texAgree / tex : 1;
  const fits = n >= CONFIG.minOverlap && fit >= CONFIG.fitMin && texFit >= CONFIG.texFitMin;
  return { dy, fit, texFit, evidence: texAgree, overlap: n, votes, fits };
}

/** Like verify but without early exit: used when the user forces a join. */
export function measure(a: Fingerprint, b: Fingerprint, bands: Bands, dy: number, tau: number): Candidate {
  return verify(a, b, bands, dy, tau, -1);
}

/** Step 1: candidate shifts by voting. Positive dy: A above B; negative: B above A. */
export function vote(ia: RowIndex, b: Fingerprint, bands: Bands, self = false): { dy: number; votes: number }[] {
  const h = b.height;
  const S = h - bands.top - bands.bottom;
  const maxDy = S - CONFIG.minOverlap;
  if (maxDy < 1) return [];
  const votes = new Float32Array(2 * maxDy + 1);
  for (let y = bands.top; y < h - bands.bottom; y++) {
    if (!isTextured(b, y)) continue;
    const list = ia.map.get(profileKey(b, y));
    if (!list || list.length > CONFIG.maxBucket || (self && list.length < 2)) continue;
    const w = 1 / list.length;
    for (const ya of list) {
      if (ya < bands.top || ya >= h - bands.bottom) continue;
      const dy = ya - y;
      if (dy === 0 || dy > maxDy || dy < -maxDy) continue;
      votes[dy + maxDy] += w;
    }
  }
  // Peaks only (a shift and its ±2 neighbours share votes on smooth content).
  const peaks: { dy: number; votes: number; density: number }[] = [];
  for (let i = 0; i < votes.length; i++) {
    const v = votes[i];
    if (v < 2) continue;
    let peak = true;
    for (let k = Math.max(0, i - 2); k <= Math.min(votes.length - 1, i + 2); k++)
      if (votes[k] > v || (votes[k] === v && k < i)) peak = false;
    if (!peak) continue;
    const dy = i - maxDy;
    peaks.push({ dy, votes: v, density: v / (S - Math.abs(dy)) });
  }
  // Raw votes favour small shifts (big overlaps) on repeated rows; votes per overlap row favour
  // the true shift when its overlap is small. Keep the best of both.
  const byVotes = [...peaks].sort((p, q) => q.votes - p.votes).slice(0, CONFIG.topCandidates);
  const byDensity = [...peaks].sort((p, q) => q.density - p.density).slice(0, CONFIG.topCandidates);
  const seen = new Set<number>();
  const out: { dy: number; votes: number }[] = [];
  for (const p of [...byVotes, ...byDensity]) {
    if (seen.has(p.dy)) continue;
    seen.add(p.dy);
    out.push({ dy: p.dy, votes: p.votes });
  }
  return out;
}

export function rankCandidates(cs: Candidate[]): Candidate[] {
  return [...cs].sort((p, q) => q.fit - p.fit || q.texFit - p.texFit || q.evidence - p.evidence || q.votes - p.votes);
}

/** Confidence is the weakest of fit, evidence and margin, each normalised to 0..1. */
export function judge(cands: Candidate[], height: number): { status: JoinStatus; confidence: number } {
  const best = cands[0];
  const need = minEvidence(height);
  const others = cands.filter((c) => Math.abs(c.dy - best.dy) > CONFIG.consistencyPx);
  const fitScore = Math.min(1, Math.max(0, (best.fit - 0.9) / (1 - 0.9)));
  const evidenceScore = Math.min(1, best.evidence / (2 * need));
  const marginScore = others.length ? Math.max(0, Math.min(0.5, best.fit - others[0].fit) ) : 1;
  const confidence = Math.min(fitScore, evidenceScore, marginScore);
  const weakEvidence = best.evidence < need;
  let status: JoinStatus = 'ok';
  if (weakEvidence || others.length) status = 'ambiguous';
  return { status, confidence };
}

/**
 * Bars that are not static (translucent headers and input bars with content blurred behind them,
 * a floating date pill) show up at a shift as runs of disagreeing rows at the overlap's edges.
 * Returns the bands that exclude those runs, never larger than `limit`.
 */
export function edgeTrim(a: Fingerprint, b: Fingerprint, bands: Bands, dy: number, tau: number, limit: Bands): Bands {
  const h = a.height;
  const [lo, hi] = overlapRange(h, bands, dy);
  const fail = (y: number) => rowDiff(a, y + dy, b, y) >= tau;
  const gap = trimGap(h);
  // Top edge: B rows when A is above (dy > 0), A rows (y + dy) when B is above.
  let top = bands.top;
  let last = -1;
  for (let y = lo; y < hi; y++) {
    if (y + 1 + Math.min(0, dy) > limit.top) break;
    if (fail(y)) last = y;
    else if (y - (last >= 0 ? last : lo - 1) > gap) break;
  }
  if (last >= 0) top = Math.max(top, last + 1 + Math.min(0, dy));
  // Bottom edge: A rows (y + dy) when A is above, B rows when B is above.
  let bottom = bands.bottom;
  let first = -1;
  for (let y = hi - 1; y >= lo; y--) {
    if (h - (y + Math.max(0, dy)) > limit.bottom) break;
    if (fail(y)) first = y;
    else if ((first >= 0 ? first : hi) - y > gap) break;
  }
  if (first >= 0) bottom = Math.max(bottom, h - (first + Math.max(0, dy)));
  return { top, bottom };
}

/** Verify a shift; if it fails only at the edges and trimming is allowed, verify again without them. */
export function verifyTrimmed(a: Fingerprint, b: Fingerprint, bands: Bands, dy: number, tau: number, votes: number, limit?: Bands): Candidate {
  const c = verify(a, b, bands, dy, tau, votes);
  if (c.fits || !limit) return c;
  const tb = edgeTrim(a, b, bands, dy, tau, limit);
  if (tb.top === bands.top && tb.bottom === bands.bottom) return c;
  const c2 = verify(a, b, tb, dy, tau, votes);
  return c2.fits && c2.evidence >= minEvidence(a.height) ? { ...c2, bands: tb } : c;
}

/** Stage 3 for one unordered pair; both orders are covered by the sign of dy. */
export function matchPair(
  ia: RowIndex,
  ib: RowIndex,
  bands: Bands,
  tau: number,
  aId: number,
  bId: number,
  trimLimit?: Bands,
): PairMatch | null {
  const a = ia.fp;
  const b = ib.fp;
  const voted = vote(ia, b, bands);
  const fitting: Candidate[] = [];
  const tried = new Set<number>();
  const tryShift = (dy: number, votes: number) => {
    if (tried.has(dy)) return;
    tried.add(dy);
    const c = verifyTrimmed(a, b, bands, dy, tau, votes, trimLimit);
    if (c.fits) fitting.push(c);
  };
  for (const v of voted) tryShift(v.dy, v.votes);
  if (!fitting.length) return null;
  // Margin: if the content repeats with some period, the best shift moved by that period may fit
  // too. Those alternatives rarely win a vote, so test them explicitly.
  const best = rankCandidates(fitting)[0];
  for (const d of new Set([...ia.selfPeriods(), ...ib.selfPeriods()])) {
    tryShift(best.dy + d, 0);
    tryShift(best.dy - d, 0);
  }
  const candidates = rankCandidates(fitting);
  const { status, confidence } = judge(candidates, a.height);
  return { a: aId, b: bId, candidates, status, confidence, bands: candidates[0].bands ?? bands };
}

/** Noise level on lossy inputs, measured on the best-voted shift of a few pairs. */
export function measureNoise(a: Fingerprint, b: Fingerprint, bands: Bands, dy: number): number {
  const [lo, hi] = overlapRange(a.height, bands, dy);
  const ds: number[] = [];
  for (let y = lo; y < hi; y++) if (isTextured(b, y)) ds.push(rowDiff(a, y + dy, b, y));
  if (ds.length < minEvidence(a.height)) return Infinity;
  ds.sort((p, q) => p - q);
  return ds[Math.floor(ds.length * 0.75)];
}
