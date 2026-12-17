import { glyphs, rng, Target, words, type RGB } from './raster';

/** A tall virtual page, drawn lazily into whatever window a frame needs. */
export interface Item {
  y: number;
  h: number;
  /** `frame` lets an item change between captures (a GIF, "2 min ago"). */
  draw(t: Target, y: number, frame: number): void;
}

export class Page {
  items: Item[] = [];
  height = 0;
  constructor(
    readonly width: number,
    readonly bg: RGB,
  ) {}
  add(h: number, draw: Item['draw']): void {
    this.items.push({ y: this.height, h, draw });
    this.height += h;
  }
  space(h: number): void {
    this.height += h;
  }
  /** Draws page rows [py, py + rows) into buffer rows [by, by + rows). */
  render(t: Target, py: number, by: number, rows: number, frame: number): void {
    t.window(py, by, by + rows);
    t.rect(0, py, this.width, rows, this.bg);
    for (const it of this.items) if (it.y < py + rows && it.y + it.h > py) it.draw(t, it.y, frame);
  }
}

export interface Theme {
  bg: RGB;
  text: RGB;
  muted: RGB;
  accent: RGB;
  bubbleIn: RGB;
  bubbleOut: RGB;
  card: RGB;
  divider: RGB;
}

export const LIGHT: Theme = {
  bg: [255, 255, 255],
  text: [20, 20, 24],
  muted: [128, 128, 136],
  accent: [10, 122, 255],
  bubbleIn: [233, 233, 235],
  bubbleOut: [10, 132, 255],
  card: [246, 246, 248],
  divider: [218, 218, 222],
};

export const DARK: Theme = {
  bg: [0, 0, 0],
  text: [238, 238, 242],
  muted: [142, 142, 150],
  accent: [64, 156, 255],
  bubbleIn: [38, 38, 42],
  bubbleOut: [10, 132, 255],
  card: [28, 28, 30],
  divider: [56, 56, 60],
};

export type Content = 'chat' | 'feed' | 'article' | 'settings' | 'table' | 'mixed';

export interface PageOptions {
  width: number;
  height: number;
  content: Content;
  theme: Theme;
  scale: number;
  seed: number;
  /** Rows of a single background colour inserted somewhere in the middle. */
  blankRun?: number;
  /** An element whose text changes with every capture. */
  changing?: boolean;
}

/** Builds a page with enough content for `height` rows. */
export function buildPage(o: PageOptions): Page {
  const r = rng(o.seed);
  const p = new Page(o.width, o.theme.bg);
  const s = o.scale;
  const lineH = 10 * s;
  const pad = 6 * s;
  const W = o.width;
  const th = o.theme;

  const textBlock = (x: number, maxW: number, lines: number, c: RGB) => {
    const ls = Array.from({ length: lines }, (_, i) => words(r, i === lines - 1 ? maxW * (0.4 + r() * 0.6) : maxW, s));
    return (t: Target, y: number) => ls.forEach((codes, i) => glyphs(t, x, y + i * lineH, codes, s, c));
  };

  const chatBubble = () => {
    const out = r() < 0.45;
    const lines = 1 + Math.floor(r() * 4);
    const bw = Math.min(W * 0.72, W * (0.35 + r() * 0.4));
    const bh = lines * lineH + 2 * pad - 3 * s;
    const bx = out ? W - bw - pad : pad;
    const draw = textBlock(bx + pad, bw - 2 * pad, lines, out ? [255, 255, 255] : th.text);
    p.add(bh, (t, y) => {
      t.round(bx, y, bw, bh, 8 * s, out ? th.bubbleOut : th.bubbleIn);
      draw(t, y + pad);
    });
    p.space(2 * s + Math.floor(r() * 4 * s));
  };

  const dateDivider = () => {
    const codes = words(r, W * 0.3, s);
    p.space(4 * s);
    p.add(lineH, (t, y) => glyphs(t, W / 2 - (codes.length * 6 * s) / 2, y, codes, s, th.muted));
    p.space(4 * s);
  };

  const feedCard = () => {
    const imgH = 40 * s + Math.floor(r() * 40) * s;
    const ch = 20 * s + imgH + pad + 2 * lineH + 2 * s;
    const name = words(r, W * 0.4, s);
    const body = textBlock(pad * 2, W - 4 * pad, 2, th.text);
    const blocks = Array.from({ length: 14 }, () => [r(), r(), r(), r(), Math.floor(r() * 255), Math.floor(r() * 255), Math.floor(r() * 255)]);
    p.add(ch, (t, y) => {
      t.rect(0, y, W, ch, th.card);
      t.round(pad * 2, y + pad, 12 * s, 12 * s, 6 * s, th.accent);
      glyphs(t, pad * 2 + 16 * s, y + pad + 2 * s, name, s, th.text);
      const iy = y + 20 * s;
      t.rect(pad * 2, iy, W - 4 * pad, imgH, [90, 120, 150]);
      for (const [bx, by, bw, bh, cr, cg, cb] of blocks)
        t.rect(pad * 2 + bx * (W - 4 * pad) * 0.8, iy + by * imgH * 0.8, bw * (W - 4 * pad) * 0.3, bh * imgH * 0.3, [cr, cg, cb]);
      body(t, iy + imgH + pad);
    });
    p.add(s, (t, y) => t.rect(0, y, W, s, th.divider));
    p.space(4 * s);
  };

  const paragraph = () => {
    const lines = 2 + Math.floor(r() * 6);
    const draw = textBlock(pad * 2, W - 4 * pad, lines, th.text);
    p.add(lines * lineH, (t, y) => draw(t, y));
    p.space(6 * s);
  };

  const settingsRow = (label: number[]) => {
    const rh = 22 * s;
    p.add(rh, (t, y) => {
      t.round(pad * 2, y + 5 * s, 12 * s, 12 * s, 3 * s, th.accent);
      glyphs(t, pad * 2 + 18 * s, y + 7 * s, label, s, th.text);
      t.rect(W - pad * 3, y + 8 * s, 2 * s, 6 * s, th.muted);
      t.rect(pad * 2 + 18 * s, y + rh - s, W, s, th.divider);
    });
  };

  const tableRow = (i: number) => {
    const rh = 14 * s;
    const cols = 4;
    const cells = Array.from({ length: cols }, () => words(r, W / cols - 3 * pad, s).slice(0, 5));
    p.add(rh, (t, y) => {
      if (i % 2) t.rect(0, y, W, rh, th.card);
      cells.forEach((c, k) => glyphs(t, pad + (k * W) / cols, y + 3 * s, c, s, th.text));
      t.rect(0, y + rh - 1, W, 1, th.divider);
    });
  };

  const changing = () => {
    // "N min ago": changes with every capture.
    p.add(lineH, (t, y, frame) => glyphs(t, pad * 2, y, [frame % 64, (frame * 7) % 64, -1, 10, 11, 12], s, th.muted));
    p.space(4 * s);
  };

  p.space(4 * s);
  const repeated = words(r, W * 0.4, s);
  let k = 0;
  let blankDone = false;
  while (p.height < o.height) {
    if (o.blankRun && !blankDone && p.height > o.height * 0.4) {
      p.space(o.blankRun);
      blankDone = true;
    }
    if (o.changing && k % 9 === 4) changing();
    const kind = o.content === 'mixed' ? (['chat', 'feed', 'article', 'table'] as const)[Math.floor(r() * 4)] : o.content;
    switch (kind) {
      case 'chat':
        if (k % 15 === 0) dateDivider();
        chatBubble();
        break;
      case 'feed':
        feedCard();
        break;
      case 'article':
        paragraph();
        break;
      case 'settings':
        // Long runs of identical rows, broken by section headers.
        if (k % 12 === 0) {
          p.space(8 * s);
          const h = words(r, W * 0.5, s);
          p.add(lineH, (t, y) => glyphs(t, pad * 2, y, h, s, th.muted));
          p.space(3 * s);
        }
        settingsRow(k % 12 < 8 ? repeated : words(r, W * 0.5, s));
        break;
      case 'table':
        tableRow(k);
        break;
    }
    k++;
  }
  p.space(20 * s);
  return p;
}
