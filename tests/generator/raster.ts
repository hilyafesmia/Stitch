/** A tiny rasteriser on typed arrays: no browser, no image libraries. */

export type RGB = readonly [number, number, number];

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A drawing target that is a window onto a taller virtual page: page row `oy` lands on buffer row
 * `by0`, and nothing outside buffer rows [by0, by1) is touched.
 */
export class Target {
  oy = 0;
  by0 = 0;
  by1: number;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly data = new Uint8Array(width * height * 4),
  ) {
    this.by1 = height;
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
  }

  window(oy: number, by0: number, by1: number): this {
    this.oy = oy;
    this.by0 = by0;
    this.by1 = by1;
    return this;
  }

  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, Math.round(x));
    const x1 = Math.min(this.width, Math.round(x + w));
    const r0 = Math.max(this.by0, Math.round(y) - this.oy + this.by0);
    const r1 = Math.min(this.by1, Math.round(y + h) - this.oy + this.by0);
    for (let r = r0; r < r1; r++) {
      let i = (r * this.width + x0) * 4;
      for (let xx = x0; xx < x1; xx++, i += 4) {
        this.data[i] = c[0];
        this.data[i + 1] = c[1];
        this.data[i + 2] = c[2];
      }
    }
  }

  /** Rounded rectangle approximated with stepped corners. */
  round(x: number, y: number, w: number, h: number, radius: number, c: RGB): void {
    const rr = Math.min(radius, h / 2, w / 2);
    for (let k = 0; k < rr; k++) {
      const inset = rr - Math.round(Math.sqrt(rr * rr - (rr - k - 0.5) ** 2));
      this.rect(x + inset, y + k, w - 2 * inset, 1, c);
      this.rect(x + inset, y + h - k - 1, w - 2 * inset, 1, c);
    }
    this.rect(x, y + rr, w, h - 2 * rr, c);
  }
}

/** 64 pseudo-glyphs, 5×7 bitmaps, fixed for every test run. */
const GLYPHS: Uint8Array[] = (() => {
  const r = rng(12345);
  const out: Uint8Array[] = [];
  for (let g = 0; g < 64; g++) {
    const b = new Uint8Array(35);
    for (let i = 0; i < 35; i++) b[i] = r() < 0.42 ? 1 : 0;
    out.push(b);
  }
  return out;
})();

export const GLYPH_W = 5;
export const GLYPH_H = 7;

/** Draws a string of glyph indices. Returns the width drawn. */
export function glyphs(t: Target, x: number, y: number, codes: number[], scale: number, c: RGB): number {
  let cx = x;
  for (const code of codes) {
    if (code < 0) {
      cx += 4 * scale;
      continue;
    }
    const g = GLYPHS[code & 63];
    for (let gy = 0; gy < GLYPH_H; gy++)
      for (let gx = 0; gx < GLYPH_W; gx++) if (g[gy * GLYPH_W + gx]) t.rect(cx + gx * scale, y + gy * scale, scale, scale, c);
    cx += (GLYPH_W + 1) * scale;
  }
  return cx - x;
}

/** Random words that fit in `maxWidth`. */
export function words(r: () => number, maxWidth: number, scale: number): number[] {
  const out: number[] = [];
  let w = 0;
  const cw = (GLYPH_W + 1) * scale;
  for (;;) {
    const len = 2 + Math.floor(r() * 7);
    const add = (len + (out.length ? 1 : 0)) * cw;
    if (w + add > maxWidth) break;
    if (out.length) out.push(-1);
    for (let i = 0; i < len; i++) out.push(Math.floor(r() * 64));
    w += add;
  }
  return out;
}
