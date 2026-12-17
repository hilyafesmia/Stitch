import { CONFIG } from './config';
import { rowDiff } from './fingerprint';
import type { Bands, Fingerprint } from './types';

/** Pairs of frames to compare for static rows. All pairs for small groups, near neighbours otherwise. */
function framePairs(n: number): [number, number][] {
  const pairs: [number, number][] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) if (n <= 10 || j - i <= 3) pairs.push([i, j]);
  return pairs;
}

/**
 * Stage 2 initial estimate: a row is static when it is identical at the same y in most frame pairs.
 * The top band is the run of static rows from y = 0, tolerating short holes (a ticking clock);
 * the bottom band likewise from the last row up.
 */
export function estimateBands(fps: Fingerprint[], tau: number): Bands {
  if (fps.length < 2) return { top: 0, bottom: 0 };
  const h = fps[0].height;
  const pairs = framePairs(fps.length);
  const cap = Math.floor(h * CONFIG.bandMaxFraction);
  const hole = Math.max(8, Math.round(h * CONFIG.bandHoleFraction));

  const isStatic = (y: number): boolean => {
    let ok = 0;
    for (const [i, j] of pairs) if (rowDiff(fps[i], y, fps[j], y) < tau) ok++;
    return ok >= pairs.length * CONFIG.bandQuorum;
  };

  const run = (start: number, step: 1 | -1): number => {
    let end = 0; // rows in the band so far
    let miss = 0;
    for (let k = 0; k < cap; k++) {
      const y = start + step * k;
      if (isStatic(y)) {
        end = k + 1;
        miss = 0;
      } else if (++miss > hole) break;
    }
    return end;
  };

  return { top: run(0, 1), bottom: run(h - 1, -1) };
}

/**
 * Stage 2 refinement for one join (A above B by dy): rows near a band edge that are explained by
 * the shift move to the scrolling area. Blank rows (fit both) move too, so no content is dropped.
 */
export function refineBandsForJoin(a: Fingerprint, b: Fingerprint, dy: number, bands: Bands, tau: number): Bands {
  const h = a.height;
  let top = bands.top;
  // Top band rows of B against A shifted by dy.
  for (let y = bands.top - 1; y >= 0; y--) {
    const ya = y + dy;
    if (ya >= h - bands.bottom) break;
    const fitsDy = rowDiff(a, ya, b, y) < tau;
    if (!fitsDy) break;
    top = y;
  }
  let bottom = bands.bottom;
  // Bottom band rows of A against B shifted by dy.
  for (let y = h - bands.bottom; y < h; y++) {
    const yb = y - dy;
    if (yb < top) break;
    const fitsDy = rowDiff(a, y, b, yb) < tau;
    if (!fitsDy) break;
    bottom = h - y - 1;
  }
  return { top, bottom };
}

/**
 * Fixed bands of one pair: rows identical at the same y in both frames, from the top and from the
 * bottom. Holes are tolerated only in the status-bar zone (a ticking clock), so the run can't creep
 * through coincidentally blank content.
 */
export function pairBands(a: Fingerprint, b: Fingerprint, tau: number): Bands {
  const h = a.height;
  const cap = Math.floor(h * CONFIG.pairBandMaxFraction);
  const statusZone = Math.round(h * CONFIG.statusZoneFraction);
  let top = 0;
  for (let y = 0; y < cap; y++) {
    if (rowDiff(a, y, b, y) < tau) top = y + 1;
    else if (y >= statusZone) break;
  }
  let bottom = 0;
  for (let k = 0; k < cap; k++) {
    const y = h - 1 - k;
    if (rowDiff(a, y, b, y) < tau) bottom = k + 1;
    else break;
  }
  return { top, bottom };
}

export function maxBands(p: Bands, q: Bands): Bands {
  return { top: Math.max(p.top, q.top), bottom: Math.max(p.bottom, q.bottom) };
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
