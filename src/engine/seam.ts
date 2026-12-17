import { CONFIG, trimGap } from './config';
import { isTextured } from './fingerprint';
import { isLossy } from './group';
import type { Fingerprint, JoinLink, PixelLoader, Plan, Result, RGBAImage, RowRange } from './types';

/** Keeps the last few decoded frames; sequences are walked in order, so two or three is enough. */
export class FrameCache {
  private items: { id: number; img: RGBAImage }[] = [];
  constructor(
    private loader: PixelLoader,
    private size = 3,
  ) {}
  async get(id: number): Promise<RGBAImage> {
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) {
      const [hit] = this.items.splice(i, 1);
      this.items.push(hit);
      return hit.img;
    }
    const img = await this.loader(id);
    this.items.push({ id, img });
    while (this.items.length > this.size) this.items.shift();
    return img;
  }
  clear(): void {
    this.items = [];
  }
}

interface RowStats {
  /** Mean absolute RGB difference. */
  mean: number;
  /** Sampled pixels that differ noticeably. */
  big: number;
}

function pixelRowDiff(A: RGBAImage, ya: number, B: RGBAImage, yb: number, step: number, bigAt: number): RowStats {
  const w = A.width;
  let ia = ya * w * 4;
  let ib = yb * w * 4;
  const da = A.data;
  const db = B.data;
  let sum = 0;
  let big = 0;
  let n = 0;
  const inc = step * 4;
  for (let x = 0; x < w; x += step, ia += inc, ib += inc) {
    const d = Math.abs(da[ia] - db[ib]) + Math.abs(da[ia + 1] - db[ib + 1]) + Math.abs(da[ia + 2] - db[ib + 2]);
    sum += d;
    if (d > bigAt) big++;
    n++;
  }
  return { mean: sum / (3 * n), big };
}

/** Tolerance for full-resolution comparisons: exact for lossless pairs, JPEG noise otherwise. */
function tolerances(lossy: boolean, _tau: number) {
  return lossy ? { rowMean: CONFIG.lossyPixelTol, bigAt: 150, bigShare: 0.02 } : { rowMean: 0.5, bigAt: 6, bigShare: 0 };
}

/** Step 3: re-check a shift on full pixels (every 4th column). */
export function confirmShift(A: RGBAImage, B: RGBAImage, fpB: Fingerprint, top: number, bottom: number, dy: number, lossy: boolean, tau: number): boolean {
  const h = A.height;
  const lo = top;
  const hi = h - bottom - dy;
  if (hi - lo < CONFIG.minOverlap) return false;
  const tol = tolerances(lossy, tau);
  const ok = new Uint8Array(hi - lo);
  for (let y = lo; y < hi; y++) ok[y - lo] = pixelRowDiff(A, y + dy, B, y, CONFIG.confirmStep, tol.bigAt).mean <= tol.rowMean ? 1 : 0;
  // The blurred halo of a translucent bar reaches a little past the bar: trim disagreeing runs at
  // the overlap edges, bounded by the same slack the profile matcher may use.
  const slack = Math.round(h * CONFIG.trimSlackFraction);
  const gap = trimGap(h);
  const trimEdge = (from: number, step: 1 | -1): number => {
    let last = -1;
    for (let k = 0, i = from; k < slack && i >= 0 && i < ok.length; k++, i += step) {
      if (!ok[i]) last = k;
      else if (k - last > gap) break;
    }
    return last + 1;
  };
  const t0 = trimEdge(0, 1);
  const t1 = trimEdge(ok.length - 1, -1);
  if (ok.length - t0 - t1 < CONFIG.minOverlap) return false;
  let agree = 0;
  let tex = 0;
  let texAgree = 0;
  for (let i = t0; i < ok.length - t1; i++) {
    if (ok[i]) agree++;
    if (isTextured(fpB, lo + i)) {
      tex++;
      if (ok[i]) texAgree++;
    }
  }
  const n = ok.length - t0 - t1;
  return agree / n >= CONFIG.fitMin && (tex === 0 || texAgree / tex >= CONFIG.texFitMin);
}

/**
 * Stage 5: choose the seam row for a join. Rows above come from A, rows from `seam` down come from B
 * (B's own row index). The cheapest row sits in a background gap where both frames agree.
 */
export function chooseSeam(
  A: RGBAImage,
  B: RGBAImage,
  fpB: Fingerprint,
  top: number,
  bottom: number,
  dy: number,
  minSeam: number,
  lossy: boolean,
  tau: number,
): number {
  const h = A.height;
  const lo = Math.max(top, minSeam);
  const hi = h - bottom - dy; // B rows [top, hi) overlap A rows [top + dy, h - bottom)
  if (hi <= lo) return Math.max(lo, Math.min(hi, h - bottom));
  const tol = tolerances(lossy, tau);
  const bigLimit = Math.floor(A.width * tol.bigShare);
  const bad = new Uint8Array(hi - lo);
  const diff = new Float32Array(hi - lo);
  for (let y = lo; y < hi; y++) {
    const s = pixelRowDiff(A, y + dy, B, y, 1, tol.bigAt);
    diff[y - lo] = s.mean;
    bad[y - lo] = s.mean > tol.rowMean || s.big > bigLimit ? 1 : 0;
  }
  const r = CONFIG.seamTextureRadius;
  let best = lo;
  let bestCost = Infinity;
  for (let y = lo; y < hi; y++) {
    // The cut sits between row y − 1 and row y: both must agree.
    const prevBad = y > lo ? bad[y - 1 - lo] : 0;
    let cost = (bad[y - lo] || prevBad ? 1e6 : 0) + diff[y - lo];
    for (let k = y - r; k <= y + r; k++) if (k >= 0 && k < h && isTextured(fpB, k)) cost += 10 + Math.min(1, fpB.texture[k] / 2000);
    if (y - lo < CONFIG.seamEdgeRows || hi - y < CONFIG.seamEdgeRows) cost += 5;
    if (y === lo && lo === top) cost += 5; // the very first row of the scroll area hugs the header shadow
    if (cost < bestCost) {
      bestCost = cost;
      best = y;
    }
  }
  return best;
}

/** Whether a join involves a lossy frame, and the profile threshold for it. */
export function pairInfo(plan: Plan, r: Result, a: number, b: number): { lossy: boolean; tau: number } {
  const lossy = isLossy(plan.frames[a].type) || isLossy(plan.frames[b].type);
  return { lossy, tau: lossy ? (plan.tau[`${r.width}x${r.height}`] ?? CONFIG.tau) : CONFIG.tau };
}

/** First row of frame i used in the output. */
function startRow(r: Result, i: number): number {
  const prev = r.links[i - 1];
  return i === 0 || !prev || prev.kind === 'gap' ? r.bands.top : prev.seam;
}

/** Seams from link k onward; later seams are only redone while the chain constraint needs it. */
export async function placeSeams(plan: Plan, r: Result, fps: Map<number, Fingerprint>, cache: FrameCache, from = 0): Promise<void> {
  for (let i = from; i < r.links.length; i++) {
    const l = r.links[i];
    if (l.kind !== 'join') {
      if (i > from) break;
      continue;
    }
    const { lossy, tau } = pairInfo(plan, r, r.frames[i], r.frames[i + 1]);
    const minSeam = startRow(r, i) - l.dy;
    if (i > from && l.seam >= minSeam && l.seam >= 0) break;
    const A = await cache.get(r.frames[i]);
    const B = await cache.get(r.frames[i + 1]);
    l.seam = chooseSeam(A, B, fps.get(r.frames[i + 1])!, r.bands.top, r.bands.bottom, l.dy, minSeam, lossy, tau);
  }
}

/** Full-resolution confirmation and seam placement for every join in the plan. */
export async function finalize(
  plan: Plan,
  fps: Map<number, Fingerprint>,
  loader: PixelLoader,
  progress?: (done: number, total: number) => void,
): Promise<void> {
  const cache = new FrameCache(loader, 3);
  const total = plan.results.reduce((n, r) => n + r.links.length, 0);
  let done = 0;
  for (const r of plan.results) {
    for (let i = 0; i < r.links.length; i++) {
      const l = r.links[i];
      progress?.(done++, total);
      if (l.kind !== 'join') continue;
      const { lossy, tau } = pairInfo(plan, r, r.frames[i], r.frames[i + 1]);
      const A = await cache.get(r.frames[i]);
      const B = await cache.get(r.frames[i + 1]);
      const fpB = fps.get(r.frames[i + 1])!;
      confirmJoin(l, A, B, fpB, l.bands ? { ...r, bands: { top: Math.max(r.bands.top, l.bands.top), bottom: Math.max(r.bands.bottom, l.bands.bottom) } } : r, lossy, tau);
      const minSeam = startRow(r, i) - l.dy;
      l.seam = chooseSeam(A, B, fpB, r.bands.top, r.bands.bottom, l.dy, minSeam, lossy, tau);
    }
  }
  progress?.(total, total);
  cache.clear();
}

function confirmJoin(l: JoinLink, A: RGBAImage, B: RGBAImage, fpB: Fingerprint, r: Result, lossy: boolean, tau: number): void {
  const order = [l.dy, ...l.candidates.filter((d) => d !== l.dy)];
  const ok = order.find((dy) => confirmShift(A, B, fpB, r.bands.top, r.bands.bottom, dy, lossy, tau));
  if (ok === undefined) {
    l.status = 'ambiguous';
    l.note = 'Not confirmed at full resolution';
    l.confidence = Math.min(l.confidence, 0.2);
  } else if (ok !== l.dy) {
    l.dy = ok;
    l.status = 'ambiguous';
    l.note = 'Corrected at full resolution';
    l.confidence = Math.min(l.confidence, 0.5);
  }
}

export interface ComposeOptions {
  removeBars?: boolean;
}

/** The output as row ranges from top to bottom; no intermediate image is ever built. */
export function compose(r: Result, opts: ComposeOptions = {}): RowRange[] {
  const { top, bottom } = r.bands;
  const h = r.height;
  const out: RowRange[] = [];
  // A link's marker rides on the next non-empty piece, so no join is ever hidden.
  let after: number | undefined;
  const push = (frame: number, y0: number, y1: number) => {
    if (y1 <= y0) return;
    out.push(after === undefined ? { frame, y0, y1 } : { frame, y0, y1, after });
    after = undefined;
  };
  const first = r.frames[0];
  const last = r.frames[r.frames.length - 1];
  if (!opts.removeBars) push(first, 0, top);
  let start = top;
  for (let i = 0; i < r.links.length; i++) {
    const l = r.links[i];
    const f = r.frames[i];
    if (l.kind === 'join') {
      push(f, start, l.seam + l.dy);
      after = i;
      start = l.seam;
    } else {
      push(f, start, h - bottom);
      out.push({ fill: [208, 208, 214], rows: Math.max(4, Math.round(r.width * CONFIG.dividerFraction)), after: i });
      after = undefined;
      start = top;
    }
  }
  push(last, start, h - bottom);
  if (!opts.removeBars) push(last, h - bottom, h);
  return out;
}

export function composedHeight(ranges: RowRange[]): number {
  return ranges.reduce((n, g) => n + ('fill' in g ? g.rows : g.y1 - g.y0), 0);
}
