/// <reference lib="webworker" />
import { analyze } from '../engine/analyze';
import { VERSION } from '../engine/config';
import { findResult, insertFrames, markReviewed, mergeResults, moveFrame, removeFrame, setJoinDy, splitAt } from '../engine/edit';
import { fingerprint } from '../engine/fingerprint';
import { findIccpChunk, writePng } from '../engine/png';
import { compose, composedHeight, FrameCache, finalize } from '../engine/seam';
import type { Fingerprint, FrameMeta, Plan, RGBAImage } from '../engine/types';
import { zip } from '../engine/zip';
import type { Api, EditOp, ExportOptions, IngestResult, ProgressMessage, Request, Response } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const PREVIEW_WIDTH = 540;

let files: File[] = [];
let fps = new Map<number, Fingerprint>();
let plan: Plan | null = null;
let cache = new FrameCache(decodeById, 3);

function progress(stage: string, done: number, total: number): void {
  self.postMessage({ type: 'progress', stage, done, total } satisfies ProgressMessage);
}

async function bitmap(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

function pixels(bmp: ImageBitmap): RGBAImage {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas in this browser');
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { width: d.width, height: d.height, data: d.data };
}

/** Frames are decoded on demand and released right after use. */
async function decodeById(id: number): Promise<RGBAImage> {
  const bmp = await bitmap(files[id]);
  try {
    return pixels(bmp);
  } finally {
    bmp.close();
  }
}

async function preview(bmp: ImageBitmap): Promise<Blob> {
  const w = Math.min(PREVIEW_WIDTH, bmp.width);
  const h = Math.round((bmp.height * w) / bmp.width);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}

function requirePlan(): Plan {
  if (!plan) throw new Error('Nothing loaded yet');
  return plan;
}

const api: Api = {
  async ingest(input: File[]): Promise<IngestResult> {
    files = [];
    fps = new Map();
    cache = new FrameCache(decodeById, 3);
    const frames: FrameMeta[] = [];
    const unsupported: { name: string; reason: string }[] = [];
    const previews: Record<number, Blob> = {};
    for (let i = 0; i < input.length; i++) {
      progress('Reading', i, input.length);
      const f = input[i];
      let bmp: ImageBitmap;
      try {
        bmp = await bitmap(f);
      } catch {
        unsupported.push({ name: f.name, reason: f.type ? `This browser can't open ${f.type.replace('image/', '').toUpperCase()} images` : "Not an image this browser can open" });
        continue;
      }
      try {
        const id = files.length;
        const img = pixels(bmp);
        fps.set(id, fingerprint(img));
        previews[id] = await preview(bmp);
        files.push(f);
        frames.push({ id, name: f.name, type: f.type || 'image/png', size: f.size, lastModified: f.lastModified, width: bmp.width, height: bmp.height });
      } catch (e) {
        unsupported.push({ name: f.name, reason: e instanceof Error ? e.message : 'Could not read the image' });
      } finally {
        bmp.close();
      }
    }
    progress('Matching', 0, 1);
    plan = analyze(frames, fps, unsupported, (_s, d, t) => progress('Matching', d, t));
    await finalize(plan, fps, (id) => cache.get(id), (d, t) => progress('Placing seams', d, t));
    cache.clear();
    return { plan, previews };
  },

  async edit(op: EditOp): Promise<Plan> {
    const p = requirePlan();
    switch (op.type) {
      case 'setDy':
        await setJoinDy(p, fps, cache, op.result, op.link, op.dy);
        break;
      case 'review':
        markReviewed(p, op.result, op.link);
        break;
      case 'split':
        splitAt(p, op.result, op.link);
        break;
      case 'move':
        await moveFrame(p, fps, cache, op.result, op.from, op.to);
        break;
      case 'remove':
        await removeFrame(p, fps, cache, op.result, op.index);
        break;
      case 'insert':
        await insertFrames(p, fps, cache, op.result, op.frames, op.at);
        break;
      case 'merge':
        await mergeResults(p, fps, cache, op.upper, op.lower);
        break;
    }
    return p;
  },

  async exportPng(opts: ExportOptions): Promise<Blob> {
    const p = requirePlan();
    const r = findResult(p, opts.result);
    const ranges = compose(r, { removeBars: opts.removeBars });
    const height = composedHeight(ranges);
    // Keep the colour profile (e.g. Display P3) of the first PNG input.
    const first = files[r.frames[0]];
    const head = new Uint8Array(await first.slice(0, 1 << 20).arrayBuffer());
    const iccp = findIccpChunk(head);
    const exportCache = new FrameCache(decodeById, 1);
    const parts = await writePng({
      width: r.width,
      height,
      ranges,
      loader: (id) => exportCache.get(id),
      iccp,
      progress: (d, t) => progress('Writing PNG', d, t),
    });
    exportCache.clear();
    return new Blob(parts as BlobPart[], { type: 'image/png' });
  },

  async debugBundle(): Promise<Blob> {
    const p = requirePlan();
    const entries = [];
    const list: { id: number; name: string; path: string }[] = [];
    for (let id = 0; id < files.length; id++) {
      const path = `files/${id}-${files[id].name.replace(/[^\w.-]+/g, '_')}`;
      list.push({ id, name: files[id].name, path });
      entries.push({ name: path, data: new Uint8Array(await files[id].arrayBuffer()) });
    }
    const bundle = { version: VERSION, savedAt: new Date().toISOString(), plan: p, files: list };
    entries.unshift({ name: 'bundle.json', data: new TextEncoder().encode(JSON.stringify(bundle, null, 2)) });
    return new Blob(zip(entries) as BlobPart[], { type: 'application/zip' });
  },
};

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, method, args } = e.data;
  try {
    const fn = api[method] as (...a: unknown[]) => Promise<unknown>;
    const value = await fn(...args);
    self.postMessage({ id, ok: true, value } satisfies Response);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Response);
  }
};
