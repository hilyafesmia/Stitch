import { bandChange, CONFIG } from './config';
import { median } from './bands';
import type { Bands, FrameMeta, JoinLink, Link, PairMatch } from './types';

interface TreeEdge {
  to: number;
  /** pos(to) − pos(from). */
  dy: number;
  ok: boolean;
}

export interface Chain {
  frames: number[];
  links: Link[];
  /** Fixed bands for this chain, once measured. */
  bands?: Bands;
}

export interface OrderOutput {
  chains: Chain[];
  /** Frames with no overlap to anything in a group of 2+. */
  singles: number[];
  duplicates: { id: number; of: number; reason: string }[];
}

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Fitting shifts of a pair, expressed as pos(to) − pos(from). */
export function directedCandidates(m: PairMatch | undefined, from: number): { dy: number; evidence: number; fit: number }[] {
  if (!m) return [];
  const sign = m.a === from ? 1 : -1;
  return m.candidates.map((c) => ({ dy: sign * c.dy, evidence: c.evidence, fit: c.fit }));
}

class UnionFind {
  parent = new Map<number, number>();
  find(x: number): number {
    let p = this.parent.get(x) ?? x;
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    this.parent.set(ra, rb);
    return true;
  }
}

/**
 * Stage 4: frame positions from overlaps, never from file order.
 *
 * Confident overlaps build rigid chains (a maximum spanning tree per component). Ambiguous overlaps
 * never interleave frames: they may only connect the end of one chain to the start of another, and
 * every such join is flagged for review.
 */
export function buildOrder(ids: number[], matches: PairMatch[]): OrderOutput {
  const byPair = new Map<string, PairMatch>();
  for (const m of matches) byPair.set(pairKey(m.a, m.b), m);
  const okMatches = matches.filter((m) => m.status === 'ok');

  const sorted = [...okMatches].sort((p, q) => q.confidence - p.confidence || q.candidates[0].evidence - p.candidates[0].evidence);
  const uf = new UnionFind();
  const adj = new Map<number, TreeEdge[]>(ids.map((id) => [id, []]));
  const inTree = new Set<string>();
  for (const m of sorted) {
    if (!uf.union(m.a, m.b)) continue;
    const dy = m.candidates[0].dy;
    adj.get(m.a)!.push({ to: m.b, dy, ok: true });
    adj.get(m.b)!.push({ to: m.a, dy: -dy, ok: true });
    inTree.add(pairKey(m.a, m.b));
  }

  const pos = new Map<number, number>();
  const components: number[][] = [];
  for (const root of ids) {
    if (pos.has(root)) continue;
    const comp: number[] = [root];
    pos.set(root, 0);
    for (let i = 0; i < comp.length; i++) {
      const u = comp[i];
      for (const e of adj.get(u)!) {
        if (pos.has(e.to)) continue;
        pos.set(e.to, pos.get(u)! + e.dy);
        comp.push(e.to);
      }
    }
    components.push(comp);
  }

  // Every other confident overlap inside a chain must agree with the positions (transitive check).
  const suspects: [number, number][] = [];
  for (const m of okMatches) {
    if (inTree.has(pairKey(m.a, m.b))) continue;
    const implied = pos.get(m.b)! - pos.get(m.a)!;
    if (!m.candidates.some((c) => Math.abs(c.dy - implied) <= CONFIG.consistencyPx)) suspects.push([m.a, m.b]);
  }

  const duplicates: { id: number; of: number; reason: string }[] = [];
  let chains: Chain[] = [];
  for (const comp of components) {
    comp.sort((p, q) => pos.get(p)! - pos.get(q)! || p - q);
    const frames: number[] = [];
    for (const id of comp) {
      const last = frames[frames.length - 1];
      if (last !== undefined && pos.get(id)! - pos.get(last)! < CONFIG.duplicateDy) {
        duplicates.push({ id, of: last, reason: 'Shows the same part of the page' });
      } else frames.push(id);
    }
    const index = new Map(frames.map((id, i) => [id, i]));
    const links: JoinLink[] = [];
    for (let i = 0; i + 1 < frames.length; i++) {
      const A = frames[i];
      const B = frames[i + 1];
      const dyPos = pos.get(B)! - pos.get(A)!;
      const direct = directedCandidates(byPair.get(pairKey(A, B)), A);
      const hit = direct.find((c) => Math.abs(c.dy - dyPos) <= CONFIG.consistencyPx);
      const suspect = suspects.some(([x, y]) => {
        const ix = index.get(x);
        const iy = index.get(y);
        if (ix === undefined || iy === undefined) return false;
        return Math.min(ix, iy) <= i && i < Math.max(ix, iy);
      });
      const ok = !!hit && !suspect;
      const m = byPair.get(pairKey(A, B));
      links.push({
        kind: 'join',
        dy: hit ? hit.dy : dyPos,
        seam: -1,
        bands: m?.bands,
        status: ok ? 'ok' : 'ambiguous',
        confidence: ok ? (m?.status === 'ok' ? m.confidence : 0.9) : 0.3,
        candidates: [...new Set([hit ? hit.dy : dyPos, ...direct.filter((c) => c.dy > 0).map((c) => c.dy)])],
        reviewed: false,
        note: ok ? undefined : !hit ? 'Placed from neighbouring screenshots' : 'Other overlaps disagree',
      });
    }
    chains.push({ frames, links });
  }

  chains = linkChainEnds(chains, byPair);
  applyStepPrior(chains);
  const singles = chains.filter((c) => c.frames.length === 1).map((c) => c.frames[0]);
  return { chains: chains.filter((c) => c.frames.length > 1), singles, duplicates };
}

/** Joins chain ends through ambiguous overlaps, best fit first, never creating a cycle or a branch. */
function linkChainEnds(chains: Chain[], byPair: Map<string, PairMatch>): Chain[] {
  if (chains.length < 2) return chains;
  const options: { x: number; y: number; cands: { dy: number; evidence: number; fit: number }[]; bands?: Bands }[] = [];
  chains.forEach((X, xi) =>
    chains.forEach((Y, yi) => {
      if (xi === yi) return;
      const last = X.frames[X.frames.length - 1];
      const first = Y.frames[0];
      const m = byPair.get(pairKey(last, first));
      const cands = directedCandidates(m, last).filter((c) => c.dy > 0);
      if (cands.length) options.push({ x: xi, y: yi, cands, bands: m?.bands });
    }),
  );
  options.sort((p, q) => q.cands[0].fit - p.cands[0].fit || q.cands[0].evidence - p.cands[0].evidence);
  const next = new Map<number, { y: number; link: JoinLink }>();
  const hasPrev = new Set<number>();
  const uf = new UnionFind();
  for (const o of options) {
    if (next.has(o.x) || hasPrev.has(o.y) || !uf.union(o.x, o.y)) continue;
    const blank = Math.max(...o.cands.map((c) => c.evidence)) < CONFIG.minEvidence / 3 && o.cands.length > 1;
    next.set(o.x, {
      y: o.y,
      link: {
        kind: 'join',
        dy: o.cands[0].dy,
        seam: -1,
        bands: o.bands,
        status: blank ? 'blank' : 'ambiguous',
        confidence: 0.2,
        candidates: o.cands.map((c) => c.dy),
        reviewed: false,
        note: blank ? 'Overlap is almost blank' : o.cands.length > 1 ? 'Several shifts fit' : 'Weak overlap',
      },
    });
    hasPrev.add(o.y);
  }
  const out: Chain[] = [];
  chains.forEach((_, start) => {
    if (hasPrev.has(start)) return;
    let cur: Chain = { frames: [...chains[start].frames], links: [...chains[start].links] };
    let k = start;
    while (next.has(k)) {
      const n = next.get(k)!;
      cur = { frames: [...cur.frames, ...chains[n.y].frames], links: [...cur.links, n.link, ...chains[n.y].links] };
      k = n.y;
    }
    out.push(cur);
  });
  return out;
}

/** For still-ambiguous joins, prefer the candidate closest to the sequence's usual scroll step. */
function applyStepPrior(chains: Chain[]): void {
  for (const c of chains) {
    const joins = c.links.filter((l): l is JoinLink => l.kind === 'join');
    const steps = joins.filter((l) => l.status === 'ok').map((l) => l.dy);
    if (!steps.length) continue;
    const step = median(steps);
    for (const l of joins) {
      if (l.status === 'ok' || l.candidates.length < 2 || l.note !== 'Several shifts fit') continue;
      l.candidates.sort((p, q) => Math.abs(p - step) - Math.abs(q - step));
      l.dy = l.candidates[0];
    }
  }
}

function trailingNumber(name: string): number | null {
  const m = /(\d+)(?!.*\d)/.exec(name.replace(/\.[a-z0-9]+$/i, ''));
  return m ? Number(m[1]) : null;
}

interface ChainInfo {
  chain: Chain;
  tMin: number;
  tMax: number;
  tDir: number;
  nMin: number | null;
  nMax: number | null;
  nDir: number;
}

function direction(xs: number[]): number {
  let up = true;
  let down = true;
  for (let i = 1; i < xs.length; i++) {
    if (!(xs[i] > xs[i - 1])) up = false;
    if (!(xs[i] < xs[i - 1])) down = false;
  }
  return up ? 1 : down ? -1 : 0;
}

/**
 * Chains in the same group are joined with a gap only when file metadata agrees on an order:
 * timestamps a few minutes apart in a consistent order, or sequential file names.
 */
export function joinChainsWithGaps(chains: Chain[], meta: Map<number, FrameMeta>): Chain[] {
  if (chains.length < 2) return chains;
  const infos: ChainInfo[] = chains.map((chain) => {
    const ts = chain.frames.map((id) => meta.get(id)!.lastModified);
    const ns = chain.frames.map((id) => trailingNumber(meta.get(id)!.name));
    const hasNums = ns.every((n) => n !== null);
    return {
      chain,
      tMin: Math.min(...ts),
      tMax: Math.max(...ts),
      tDir: direction(ts),
      nMin: hasNums ? Math.min(...(ns as number[])) : null,
      nMax: hasNums ? Math.max(...(ns as number[])) : null,
      nDir: hasNums ? direction(ns as number[]) : 0,
    };
  });

  // Order chains by capture order (time, else file number), then decide each neighbouring pair.
  const follows = (x: ChainInfo, y: ChainInfo): 1 | -1 | 0 => {
    // 1: y goes below x; -1: y goes above x; 0: no evidence.
    const bx = x.chain.bands;
    const by = y.chain.bands;
    const lim = bandChange(meta.get(x.chain.frames[0])!.height);
    if (bx && by && (Math.abs(bx.top - by.top) > lim || Math.abs(bx.bottom - by.bottom) > lim)) return 0;
    if (x.tDir !== 0 && x.tDir === y.tDir && x.tMax < y.tMin && y.tMin - x.tMax < CONFIG.gapMaxMs) return x.tDir as 1 | -1;
    if (x.nMax !== null && y.nMin !== null && x.nDir !== 0 && x.nDir === y.nDir && x.nMax < y.nMin && y.nMin - x.nMax <= CONFIG.gapMaxNameStep)
      return x.nDir as 1 | -1;
    return 0;
  };
  infos.sort((p, q) => p.tMin - q.tMin || (p.nMin ?? 0) - (q.nMin ?? 0));
  const out: Chain[] = [];
  let cur: Chain = infos[0].chain;
  for (let i = 1; i < infos.length; i++) {
    const rel = follows(infos[i - 1], infos[i]);
    const next = infos[i].chain;
    const gap: Link = { kind: 'gap', reviewed: false, reason: 'No overlap; order taken from file times or names' };
    if (rel === 1) cur = { frames: [...cur.frames, ...next.frames], links: [...cur.links, gap, ...next.links], bands: cur.bands };
    else if (rel === -1) cur = { frames: [...next.frames, ...cur.frames], links: [...next.links, gap, ...cur.links], bands: cur.bands };
    else {
      out.push(cur);
      cur = next;
    }
  }
  out.push(cur);
  return out;
}
