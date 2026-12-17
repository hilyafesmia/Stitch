import { analyze } from '../src/engine/analyze';
import { fingerprint } from '../src/engine/fingerprint';
import { compose, finalize } from '../src/engine/seam';
import type { Fingerprint, Plan, Result, RGBAImage } from '../src/engine/types';
import type { GenCase, TruthFrame } from './generator/case';

export async function runEngine(c: GenCase): Promise<{ plan: Plan; fps: Map<number, Fingerprint>; ms: number }> {
  const t0 = performance.now();
  const fps = new Map(c.frames.map((f) => [f.meta.id, fingerprint(f.img)]));
  const plan = analyze(
    c.frames.map((f) => f.meta),
    fps,
  );
  await finalize(plan, fps, (id) => c.frames[id].img);
  return { plan, fps, ms: performance.now() - t0 };
}

export function renderResult(r: Result, frames: { img: RGBAImage }[]): RGBAImage {
  const ranges = compose(r);
  const rows = ranges.reduce((n, g) => n + ('fill' in g ? g.rows : g.y1 - g.y0), 0);
  const w = r.width;
  const data = new Uint8Array(w * rows * 4);
  let y = 0;
  for (const g of ranges) {
    if ('fill' in g) {
      for (let k = 0; k < g.rows * w; k++) data.set([...g.fill, 255], (y * w + k) * 4);
      y += g.rows;
    } else {
      data.set(frames[g.frame].img.data.subarray(g.y0 * w * 4, g.y1 * w * 4), y * w * 4);
      y += g.y1 - g.y0;
    }
  }
  return { width: w, height: rows, data };
}

/** Rows whose mean absolute difference exceeds `tol`; Infinity when heights differ. */
export function badRows(a: RGBAImage, b: RGBAImage, tol: number): number {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  const w = a.width;
  let bad = 0;
  for (let y = 0; y < a.height; y++) {
    let s = 0;
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4)
      s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (s / (3 * w) > tol) bad++;
  }
  return bad;
}

export interface Stats {
  joins: number;
  /** Unflagged joins (status ok). */
  unflagged: number;
  unflaggedCorrect: number;
  /** Wrong joins with status ok: the release gate is zero. */
  silentWrong: number;
  flagged: number;
  flaggedCorrect: number;
  gaps: number;
  wrongGaps: number;
  /** Results with only confident joins whose output differs from the truth. */
  badComposites: number;
  composites: number;
  problems: string[];
}

export function emptyStats(): Stats {
  return { joins: 0, unflagged: 0, unflaggedCorrect: 0, silentWrong: 0, flagged: 0, flaggedCorrect: 0, gaps: 0, wrongGaps: 0, badComposites: 0, composites: 0, problems: [] };
}

export function addStats(a: Stats, b: Stats): Stats {
  const out = emptyStats();
  for (const k of Object.keys(out) as (keyof Stats)[]) {
    if (k === 'problems') out.problems = [...a.problems, ...b.problems];
    else (out[k] as number) = (a[k] as number) + (b[k] as number);
  }
  return out;
}

function tf(c: GenCase, id: number): TruthFrame | null {
  const t = c.truth.get(id)!;
  if ('seq' in t) return t;
  if ('duplicateOf' in t) return tf(c, t.duplicateOf);
  return null;
}

export function evaluate(c: GenCase, plan: Plan): Stats {
  const s = emptyStats();
  const lossy = c.frames.some((f) => f.meta.type === 'image/jpeg');
  for (const r of plan.results) {
    let allOk = r.links.length > 0;
    let sameTruthPart = true;
    r.links.forEach((l, i) => {
      const a = tf(c, r.frames[i]);
      const b = tf(c, r.frames[i + 1]);
      const sameSeq = !!a && !!b && a.seq === b.seq && a.part === b.part;
      if (!sameSeq) sameTruthPart = false;
      if (l.kind === 'gap') {
        s.gaps++;
        allOk = false;
        if (!a || !b || a.seq !== b.seq || b.scroll <= a.scroll) {
          s.wrongGaps++;
          s.problems.push(`${c.name}: wrong gap ${r.frames[i]}→${r.frames[i + 1]}`);
        }
        return;
      }
      s.joins++;
      const correct = sameSeq && b!.scroll - a!.scroll === l.dy;
      if (l.status === 'ok') {
        s.unflagged++;
        if (correct) s.unflaggedCorrect++;
        else {
          s.silentWrong++;
          s.problems.push(
            `${c.name}: SILENT WRONG ${r.frames[i]}→${r.frames[i + 1]} dy=${l.dy} truth=${a && b ? `${a.seq}/${a.part}:${b.scroll - a.scroll}` : 'unrelated'}`,
          );
        }
      } else {
        allOk = false;
        s.flagged++;
        if (correct) s.flaggedCorrect++;
      }
    });
    if (allOk && sameTruthPart) {
      s.composites++;
      const got = renderResult(r, c.frames);
      const want = c.expected(r.frames[0], r.frames[r.frames.length - 1]);
      const bad = badRows(got, want, lossy ? 12 : 0);
      const allowed = lossy ? Math.ceil(want.height * 0.01) : 0;
      if (bad > allowed) {
        s.badComposites++;
        s.problems.push(`${c.name}: composite of ${r.id} differs (${bad} rows, ${got.height} vs ${want.height})`);
      }
    }
  }
  return s;
}
