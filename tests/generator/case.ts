import jpeg from 'jpeg-js';
import type { FrameMeta, RGBAImage } from '../../src/engine/types';
import { buildPage, DARK, LIGHT, type Content, type Page, type Theme } from './page';
import { glyphs, rng, Target, words, type RGB } from './raster';

/** Fixed screen chrome: status bar + header on top, tab bar + home indicator at the bottom. */
export interface Chrome {
  status: number;
  header: number;
  tab: number;
  /** Floating button drawn over the content at a fixed screen position. */
  floating?: boolean;
  /** Bars are see-through: content scrolls underneath and shows through blurred and tinted. */
  translucent?: boolean;
}

export interface SequenceSpec {
  width?: number;
  height?: number;
  content?: Content;
  dark?: boolean;
  frames: number;
  /** Scroll step as a share of the scrolling area: [min, max]. */
  step?: [number, number];
  chrome?: Partial<Chrome>;
  /** From this capture on, the chrome changes (keyboard opens, header collapses). */
  chromeChange?: { at: number; chrome: Partial<Chrome> };
  jpeg?: number;
  blankRun?: number;
  changing?: boolean;
  /** Frames with the same lastModified and unhelpful names. */
  noMetadata?: boolean;
  /** Drop the capture at this index (a missing screenshot leaves a gap). */
  skip?: number[];
}

export interface TruthFrame {
  seq: number;
  /** Page row shown at the top of the scrolling area. */
  scroll: number;
  /** Sub-sequence when chrome changes mid-way: frames in different parts must never be joined. */
  part: number;
}

export interface GenCase {
  name: string;
  frames: { meta: FrameMeta; img: RGBAImage }[];
  truth: Map<number, TruthFrame | { unrelated: true } | { duplicateOf: number }>;
  /** Renders the correct output for frames of one sequence part, given its first and last frame. */
  expected(firstId: number, lastId: number): RGBAImage;
  /** Cases that contain ambiguity by construction (excluded from the flag-rate gate). */
  ambiguous: boolean;
}

interface SeqState {
  spec: SequenceSpec;
  page: Page;
  theme: Theme;
  w: number;
  h: number;
  scale: number;
}

const DEFAULT_CHROME = (h: number): Chrome => ({
  status: Math.round(h * 0.022),
  header: Math.round(h * 0.045),
  tab: Math.round(h * 0.06),
});

function chromeFor(st: SeqState, captureIndex: number): Chrome {
  const base = { ...DEFAULT_CHROME(st.h), ...st.spec.chrome };
  const ch = st.spec.chromeChange;
  return ch && captureIndex >= ch.at ? { ...base, ...ch.chrome } : base;
}

function renderFrame(st: SeqState, scroll: number, capture: number, clock: number): RGBAImage {
  const { w, h, theme: th, scale: s } = st;
  const ch = chromeFor(st, capture);
  const t = new Target(w, h);
  const top = ch.status + ch.header;
  const bottom = ch.tab;
  // Scrolling content (under the bars too, when they are see-through).
  if (ch.translucent) st.page.render(t, scroll - top, 0, h, capture);
  else st.page.render(t, scroll, top, h - top - bottom, capture);
  // Status bar with a clock that changes every capture.
  t.window(0, 0, h);
  if (ch.translucent) frost(t, 0, top, th.card, 6 * s);
  else t.rect(0, 0, w, top, th.card);
  const sy = Math.max(0, Math.round((ch.status - 7 * s * 0.8) / 2));
  glyphs(t, 8 * s, sy, [clock % 10, 60, (clock * 3) % 10, (clock * 7) % 10], Math.max(1, Math.round(s * 0.8)), th.text);
  t.rect(w - 30 * s, sy, 20 * s, 6 * s, th.text);
  // Header with title.
  if (ch.header > 0) {
    glyphs(t, w / 2 - 30 * s, ch.status + Math.round((ch.header - 7 * s) / 2), st.page === null ? [] : TITLE, s, th.text);
    t.rect(0, top - 1, w, 1, th.divider);
  }
  // Tab bar and home indicator.
  if (ch.translucent) frost(t, h - bottom, h, th.card, 6 * s);
  else t.rect(0, h - bottom, w, bottom, th.card);
  t.rect(0, h - bottom, w, 1, th.divider);
  for (let k = 0; k < 4; k++) t.round(((k + 0.5) * w) / 4 - 6 * s, h - bottom + 6 * s, 12 * s, 12 * s, 3 * s, k === 0 ? th.accent : th.muted);
  t.round(w / 2 - 40 * s, h - 5 * s, 80 * s, 2 * s, s, th.text);
  if (ch.floating) t.round(w - 40 * s, h - bottom - 40 * s, 30 * s, 30 * s, 15 * s, th.accent);
  return { width: w, height: h, data: t.data };
}

/** Frosted glass: a horizontal box blur of what is underneath, mostly covered by a tint. */
function frost(t: Target, y0: number, y1: number, tint: RGB, radius: number): void {
  const w = t.width;
  const row = new Float64Array(w * 3);
  for (let y = y0; y < y1; y++) {
    const o = y * w * 4;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let x = -radius; x <= radius; x++) acc += t.data[o + Math.max(0, Math.min(w - 1, x)) * 4 + c];
      for (let x = 0; x < w; x++) {
        row[x * 3 + c] = acc / (2 * radius + 1);
        acc += t.data[o + Math.min(w - 1, x + radius + 1) * 4 + c] - t.data[o + Math.max(0, x - radius) * 4 + c];
      }
    }
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) t.data[o + x * 4 + c] = Math.round(0.35 * row[x * 3 + c] + 0.65 * tint[c]);
  }
}

const TITLE = words(rng(7), 60 * 3, 1).slice(0, 8);

function jpegRoundTrip(img: RGBAImage, quality: number): RGBAImage {
  const enc = jpeg.encode({ width: img.width, height: img.height, data: Buffer.from(img.data) }, quality);
  const dec = jpeg.decode(enc.data, { useTArray: true, formatAsRGBA: true });
  return { width: dec.width, height: dec.height, data: dec.data };
}

export class CaseBuilder {
  private r: () => number;
  private seqs: SeqState[] = [];
  private pending: { img: RGBAImage; meta: Omit<FrameMeta, 'id'>; truth: GenCase['truth'] extends Map<number, infer T> ? T : never; dupOf?: number }[] = [];
  ambiguous = false;

  constructor(
    readonly name: string,
    readonly seed: number,
  ) {
    this.r = rng(seed);
  }

  sequence(spec: SequenceSpec): number[] {
    const w = spec.width ?? 590;
    const h = spec.height ?? 1278;
    const scale = Math.max(1, Math.round(w / 200));
    const seqIndex = this.seqs.length;
    const chrome = DEFAULT_CHROME(h);
    const S = h - chrome.status - chrome.header - chrome.tab;
    const [lo, hi] = spec.step ?? [0.35, 0.8];
    const steps: number[] = [0];
    for (let i = 1; i < spec.frames; i++) steps.push(steps[i - 1] + Math.round(S * (lo + this.r() * (hi - lo))));
    const page = buildPage({
      width: w,
      height: steps[steps.length - 1] + h + 200,
      content: spec.content ?? 'chat',
      theme: spec.dark ? DARK : LIGHT,
      scale,
      seed: this.seed * 31 + seqIndex,
      blankRun: spec.blankRun,
      changing: spec.changing,
    });
    const st: SeqState = { spec, page, theme: spec.dark ? DARK : LIGHT, w, h, scale };
    this.seqs.push(st);
    const t0 = 1_700_000_000_000 + seqIndex * 3_600_000 + Math.floor(this.r() * 1000) * 1000;
    const start = this.pending.length;
    for (let i = 0; i < spec.frames; i++) {
      if (spec.skip?.includes(i)) continue;
      let img = renderFrame(st, steps[i], i, i + seqIndex * 13);
      if (spec.jpeg) img = jpegRoundTrip(img, spec.jpeg);
      const part = spec.chromeChange && i >= spec.chromeChange.at ? 1 : 0;
      this.pending.push({
        img,
        meta: {
          name: spec.noMetadata ? `screenshot-${Math.floor(this.r() * 1e6).toString(36)}.png` : `IMG_${2000 + seqIndex * 100 + i}.${spec.jpeg ? 'jpg' : 'png'}`,
          type: spec.jpeg ? 'image/jpeg' : 'image/png',
          size: img.data.length,
          lastModified: spec.noMetadata ? 1_700_000_000_000 : t0 + i * 4000,
          width: w,
          height: h,
        },
        truth: { seq: seqIndex, scroll: steps[i], part },
      });
    }
    return Array.from({ length: this.pending.length - start }, (_, k) => start + k);
  }

  /** The same screenshot again (taken twice). */
  duplicate(pendingIndex: number): void {
    const src = this.pending[pendingIndex];
    this.pending.push({ ...src, meta: { ...src.meta, name: src.meta.name.replace('.', '_copy.'), lastModified: src.meta.lastModified + 1000 }, dupOf: pendingIndex });
  }

  /** An image with no relation to anything else in the batch. */
  unrelated(width = 590, height = 1278): void {
    const page = buildPage({ width, height: height * 2, content: 'feed', theme: LIGHT, scale: 3, seed: this.seed + 999 });
    const st: SeqState = { spec: { frames: 1 }, page, theme: DARK, w: width, h: height, scale: 3 };
    this.pending.push({
      img: renderFrame(st, 37, 0, 5),
      meta: { name: 'photo.png', type: 'image/png', size: 0, lastModified: 1_600_000_000_000, width, height },
      truth: { unrelated: true },
    });
  }

  build(shuffle = true): GenCase {
    const order = this.pending.map((_, i) => i);
    if (shuffle)
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(this.r() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    const idOf = new Map(order.map((p, id) => [p, id]));
    const frames = order.map((p, id) => ({ meta: { ...this.pending[p].meta, id }, img: this.pending[p].img }));
    const truth: GenCase['truth'] = new Map();
    order.forEach((p, id) => {
      const d = this.pending[p].dupOf;
      truth.set(id, d !== undefined ? { duplicateOf: idOf.get(d)! } : this.pending[p].truth);
    });
    const seqs = this.seqs;
    const expected = (firstId: number, lastId: number): RGBAImage => {
      const f = truth.get(firstId) as TruthFrame;
      const l = truth.get(lastId) as TruthFrame;
      const st = seqs[f.seq];
      const capF = frames[firstId];
      const capL = frames[lastId];
      const chF = chromeFor(st, f.part ? st.spec.chromeChange!.at : 0);
      const top = chF.status + chF.header;
      const bottom = chF.tab;
      const S = st.h - top - bottom;
      const rows = top + (l.scroll - f.scroll + S) + bottom;
      const t = new Target(st.w, rows);
      // Top band from the first frame, bottom band from the last, page in between.
      t.data.set(capF.img.data.subarray(0, top * st.w * 4), 0);
      t.data.set(capL.img.data.subarray((st.h - bottom) * st.w * 4), (rows - bottom) * st.w * 4);
      // Page content as captured: take rows from the frame that shows them (frames agree on overlaps).
      const members = [...truth.entries()]
        .filter(([, v]) => 'seq' in v && v.seq === f.seq && v.part === f.part && v.scroll >= f.scroll && v.scroll <= l.scroll)
        .sort((a, b) => (a[1] as TruthFrame).scroll - (b[1] as TruthFrame).scroll);
      for (const [id, v] of members) {
        const tv = v as TruthFrame;
        const off = top + (tv.scroll - f.scroll);
        t.data.set(frames[id].img.data.subarray(top * st.w * 4, (st.h - bottom) * st.w * 4), off * st.w * 4);
      }
      return { width: st.w, height: rows, data: t.data };
    };
    return { name: this.name, frames, truth, expected, ambiguous: this.ambiguous };
  }
}
