import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { describe, expect, test } from 'vitest';
import { analyze } from '../src/engine/analyze';
import { fingerprint } from '../src/engine/fingerprint';
import { finalize } from '../src/engine/seam';
import type { FrameMeta, Plan, Result, RGBAImage } from '../src/engine/types';

/** Regression cases from real use (see tests/cases/README.md). */
const dir = join(import.meta.dirname, 'cases');
const cases = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];

interface Bundle {
  version: string;
  plan: Plan;
  files: { id: number; name: string; path: string }[];
}

function decode(buf: Buffer, type: string): RGBAImage | null {
  if (/png/.test(type)) {
    const p = PNG.sync.read(buf);
    return { width: p.width, height: p.height, data: p.data };
  }
  if (/jpe?g/.test(type)) {
    const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
    return { width: j.width, height: j.height, data: j.data };
  }
  return null;
}

/** A result described by file names, so ids don't matter. */
function signature(r: Result, frames: FrameMeta[]): string {
  const name = (id: number) => frames[id].name;
  return r.frames.map((f, i) => (i === 0 ? name(f) : `${r.links[i - 1].kind === 'join' ? `+${(r.links[i - 1] as { dy: number }).dy}` : '|gap|'} ${name(f)}`)).join(' ');
}

describe.skipIf(cases.length === 0)('regression cases', () => {
  test.each(cases)('%s', async (name) => {
    const caseDir = join(dir, name);
    const bundle: Bundle = JSON.parse(readFileSync(join(caseDir, 'bundle.json'), 'utf8'));
    const metas: FrameMeta[] = [];
    const imgs: RGBAImage[] = [];
    for (const f of bundle.files) {
      const meta = bundle.plan.frames[f.id];
      const img = decode(readFileSync(join(caseDir, f.path)), meta.type);
      if (!img) throw new Error(`${f.name}: ${meta.type} can't be decoded in Node; convert it to PNG in the case folder`);
      metas.push({ ...meta, id: metas.length });
      imgs.push(img);
    }
    const fps = new Map(imgs.map((img, id) => [id, fingerprint(img)]));
    const plan = analyze(metas, fps);
    await finalize(plan, fps, (id) => imgs[id]);
    const got = plan.results.map((r) => signature(r, plan.frames)).sort();
    const want = bundle.plan.results.map((r) => signature(r, bundle.plan.frames)).sort();
    expect(got).toEqual(want);
  });
});
