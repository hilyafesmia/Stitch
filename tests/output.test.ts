import { PNG } from 'pngjs';
import { describe, expect, test } from 'vitest';
import { compose, composedHeight } from '../src/engine/seam';
import { findIccpChunk, pngChunk, PNG_SIGNATURE, writePng } from '../src/engine/png';
import { unzip, zip } from '../src/engine/zip';
import { CaseBuilder } from './generator/case';
import { badRows, renderResult, runEngine } from './harness';

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('streaming PNG writer', () => {
  test('output decodes to exactly the composed image', async () => {
    const b = new CaseBuilder('png', 9);
    b.sequence({ content: 'mixed', frames: 5 });
    const c = b.build();
    const { plan } = await runEngine(c);
    const r = plan.results[0];
    const ranges = compose(r);
    const parts = await writePng({ width: r.width, height: composedHeight(ranges), ranges, loader: (id) => c.frames[id].img });
    const png = PNG.sync.read(Buffer.from(concat(parts)));
    const want = renderResult(r, c.frames);
    expect(png.width).toBe(want.width);
    expect(png.height).toBe(want.height);
    expect(badRows({ width: png.width, height: png.height, data: png.data }, want, 0)).toBe(0);
  });

  test('gap dividers and the remove-bars option', async () => {
    const b = new CaseBuilder('gap-png', 4);
    b.sequence({ content: 'feed', frames: 6, skip: [3], step: [0.6, 0.8] });
    const c = b.build();
    const { plan } = await runEngine(c);
    const r = plan.results[0];
    expect(r.links.some((l) => l.kind === 'gap')).toBe(true);
    const full = compose(r);
    const bare = compose(r, { removeBars: true });
    expect(full.some((g) => 'fill' in g)).toBe(true);
    expect(composedHeight(full) - composedHeight(bare)).toBe(r.bands.top + r.bands.bottom);
    const parts = await writePng({ width: r.width, height: composedHeight(bare), ranges: bare, loader: (id) => c.frames[id].img });
    const png = PNG.sync.read(Buffer.from(concat(parts)));
    expect(png.height).toBe(composedHeight(bare));
  });

  test('colour profile (iCCP) is found and carried over', async () => {
    const iccp = pngChunk('iCCP', new Uint8Array([80, 51, 0, 0, 120, 156, 3, 0, 0, 0, 0, 1]));
    const ihdr = pngChunk('IHDR', new Uint8Array(13));
    const file = concat([PNG_SIGNATURE, ihdr, iccp, pngChunk('IEND', new Uint8Array(0))]);
    const found = findIccpChunk(file);
    expect(found).toEqual(iccp);
    const img = { width: 4, height: 2, data: new Uint8Array(32).fill(200) };
    const parts = await writePng({ width: 4, height: 2, ranges: [{ frame: 0, y0: 0, y1: 2 }], loader: () => img, iccp: found });
    const out = concat(parts);
    expect(findIccpChunk(out)).toEqual(iccp);
  });
});

describe('zip', () => {
  test('round trip', () => {
    const entries = [
      { name: 'plan.json', data: new TextEncoder().encode('{"a":1}') },
      { name: 'files/IMG_1.png', data: new Uint8Array([1, 2, 3, 4, 5]) },
    ];
    const back = unzip(concat(zip(entries)));
    expect(back.map((e) => e.name)).toEqual(['plan.json', 'files/IMG_1.png']);
    expect([...back[1].data]).toEqual([1, 2, 3, 4, 5]);
  });
});
