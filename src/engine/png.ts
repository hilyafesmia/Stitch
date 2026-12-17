import type { PixelLoader, RowRange } from './types';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0xffffffff): number {
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

const enc = new TextEncoder();

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff;
  dv.setUint32(8 + data.length, crc >>> 0);
  return out;
}

export const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** Returns the raw iCCP chunk (with header and CRC) of a PNG file, if present, to keep colours (Display P3). */
export function findIccpChunk(file: Uint8Array): Uint8Array | null {
  if (file.length < 8 || !PNG_SIGNATURE.every((b, i) => file[i] === b)) return null;
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let p = 8;
  while (p + 12 <= file.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(file[p + 4], file[p + 5], file[p + 6], file[p + 7]);
    if (type === 'iCCP') return file.slice(p, p + 12 + len);
    if (type === 'IDAT' || type === 'IEND') return null;
    p += 12 + len;
  }
  return null;
}

let tmpBuf = new Uint8Array(0);

/** Picks the PNG filter per row by smallest sum of absolute values (the standard heuristic). */
function filterRow(cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  const cand = [0, 1, 2, 3, 4];
  let bestType = 0;
  let bestSum = Infinity;
  if (tmpBuf.length < n) tmpBuf = new Uint8Array(n);
  const tmp = tmpBuf;
  for (const type of cand) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v: number;
      switch (type) {
        case 0: v = cur[i]; break;
        case 1: v = cur[i] - a; break;
        case 2: v = cur[i] - b; break;
        case 3: v = cur[i] - ((a + b) >> 1); break;
        default: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = cur[i] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      }
      v &= 0xff;
      tmp[i] = v;
      sum += v < 128 ? v : 256 - v;
      if (sum >= bestSum) break;
    }
    if (sum < bestSum) {
      bestSum = sum;
      bestType = type;
      out[0] = type;
      out.set(tmp.subarray(0, n), 1);
    }
  }
  out[0] = bestType;
}

export interface PngOptions {
  width: number;
  height: number;
  ranges: RowRange[];
  loader: PixelLoader;
  /** Release a frame's pixels once its range is written. */
  release?: (id: number) => void;
  iccp?: Uint8Array | null;
  progress?: (rowsDone: number, rows: number) => void;
}

/**
 * Streams rows straight into a zlib compressor (CompressionStream('deflate')), so output height is
 * limited only by memory for the compressed file. Returns the PNG as a list of chunks.
 */
export async function writePng(opts: PngOptions): Promise<Uint8Array[]> {
  const { width: w, height: h, ranges } = opts;
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  const parts: Uint8Array[] = [PNG_SIGNATURE, pngChunk('IHDR', ihdr)];
  if (opts.iccp) parts.push(opts.iccp);

  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const idat: Uint8Array[] = [];
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      idat.push(pngChunk('IDAT', value));
    }
  })();

  const bpp = 3;
  const stride = w * bpp;
  let prev: Uint8Array | null = null;
  let cur: Uint8Array = new Uint8Array(stride);
  let spare: Uint8Array = new Uint8Array(stride);
  const batchRows = 64;
  let batch = new Uint8Array((stride + 1) * batchRows);
  let inBatch = 0;
  let rows = 0;
  const flush = async () => {
    if (!inBatch) return;
    await writer.write(batch.subarray(0, inBatch * (stride + 1)));
    batch = new Uint8Array((stride + 1) * batchRows);
    inBatch = 0;
  };
  const emit = async () => {
    filterRow(cur, prev, bpp, batch.subarray(inBatch * (stride + 1), (inBatch + 1) * (stride + 1)));
    inBatch++;
    rows++;
    const t = spare;
    spare = prev ?? new Uint8Array(stride);
    prev = cur;
    cur = t;
    if (inBatch === batchRows) await flush();
    if (rows % 512 === 0) opts.progress?.(rows, h);
  };

  for (const g of ranges) {
    if ('fill' in g) {
      for (let k = 0; k < g.rows; k++) {
        for (let x = 0; x < w; x++) cur.set(g.fill, x * 3);
        await emit();
      }
      continue;
    }
    const img = await opts.loader(g.frame);
    const d = img.data;
    for (let y = g.y0; y < g.y1; y++) {
      let i = y * w * 4;
      for (let x = 0, o = 0; x < w; x++, i += 4, o += 3) {
        cur[o] = d[i];
        cur[o + 1] = d[i + 1];
        cur[o + 2] = d[i + 2];
      }
      await emit();
    }
    opts.release?.(g.frame);
  }
  await flush();
  await writer.close();
  await pump;
  parts.push(...idat, pngChunk('IEND', new Uint8Array(0)));
  opts.progress?.(h, h);
  return parts;
}
