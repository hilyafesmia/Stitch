import { CONFIG } from './config';
import type { Fingerprint, RGBAImage } from './types';

/** Stage 1: per-row fingerprints. About 37 bytes per row, so pixels can be released right after. */
export function fingerprint(img: RGBAImage): Fingerprint {
  const { width: w, height: h, data } = img;
  const B = CONFIG.bins;
  const profile = new Uint8Array(h * B);
  const exact = new Uint32Array(h);
  const texture = new Float32Array(h);

  const binOf = new Uint8Array(w);
  const binCount = new Uint32Array(B);
  for (let x = 0; x < w; x++) {
    const b = Math.min(B - 1, Math.floor((x * B) / w));
    binOf[x] = b;
    binCount[b]++;
  }
  const sums = new Uint32Array(B);

  for (let y = 0; y < h; y++) {
    sums.fill(0);
    let hash = 0x811c9dc5;
    let s = 0;
    let s2 = 0;
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      hash = Math.imul(hash ^ r, 0x01000193);
      hash = Math.imul(hash ^ g, 0x01000193);
      hash = Math.imul(hash ^ b, 0x01000193);
      const l = (r * 77 + g * 150 + b * 29) >> 8;
      sums[binOf[x]] += l;
      s += l;
      s2 += l * l;
    }
    exact[y] = hash >>> 0;
    const o = y * B;
    for (let k = 0; k < B; k++) profile[o + k] = Math.round(sums[k] / Math.max(1, binCount[k]));
    const mean = s / w;
    texture[y] = s2 / w - mean * mean;
  }
  return { width: w, height: h, exact, profile, texture };
}

/** Mean absolute difference between row ya of A and row yb of B. */
export function rowDiff(a: Fingerprint, ya: number, b: Fingerprint, yb: number): number {
  if (a.exact[ya] === b.exact[yb]) return 0;
  const B = CONFIG.bins;
  const pa = a.profile;
  const pb = b.profile;
  let oa = ya * B;
  let ob = yb * B;
  let d = 0;
  for (let k = 0; k < B; k++, oa++, ob++) {
    const v = pa[oa] - pb[ob];
    d += v < 0 ? -v : v;
  }
  return d / B;
}

export function isTextured(fp: Fingerprint, y: number): boolean {
  return fp.texture[y] > CONFIG.textureThreshold;
}

/** Hash of a row's profile quantised to 4 bits per bin, for voting. */
export function profileKey(fp: Fingerprint, y: number): number {
  const B = CONFIG.bins;
  let hash = 0x811c9dc5;
  const o = y * B;
  for (let k = 0; k < B; k++) hash = Math.imul(hash ^ (fp.profile[o + k] >> 4), 0x01000193);
  return hash >>> 0;
}
