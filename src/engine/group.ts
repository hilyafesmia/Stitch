import { CONFIG } from './config';
import { rowDiff } from './fingerprint';
import type { Fingerprint, FrameMeta } from './types';

export function groupKey(m: { width: number; height: number }): string {
  return `${m.width}x${m.height}`;
}

/** Frames can only share a sequence when their pixel size matches exactly. */
export function groupBySize(frames: FrameMeta[]): Map<string, FrameMeta[]> {
  const groups = new Map<string, FrameMeta[]>();
  for (const f of frames) {
    const k = groupKey(f);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(f);
  }
  return groups;
}

export function isLossy(type: string): boolean {
  return !/png|bmp|gif/i.test(type);
}

/** Share of rows that match at zero shift, with an early exit once it can't reach `need`. */
export function zeroShiftAgreement(a: Fingerprint, b: Fingerprint, tau: number, need = 0): number {
  const h = a.height;
  const maxMiss = Math.floor(h * (1 - need));
  let miss = 0;
  for (let y = 0; y < h; y++) {
    if (rowDiff(a, y, b, y) >= tau) {
      miss++;
      if (need > 0 && miss > maxMiss) return 1 - miss / h;
    }
  }
  return 1 - miss / h;
}

/** Prefer lossless, then the earlier file. */
function keepRank(m: FrameMeta): [number, number, number] {
  return [isLossy(m.type) ? 1 : 0, m.lastModified, m.id];
}

function better(a: FrameMeta, b: FrameMeta): boolean {
  const ra = keepRank(a);
  const rb = keepRank(b);
  for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i];
  return false;
}

/** Screenshots taken twice. Returns kept frames and the duplicates. */
export function findDuplicates(
  frames: FrameMeta[],
  fps: Map<number, Fingerprint>,
  tau: number,
): { kept: FrameMeta[]; duplicates: { id: number; of: number; reason: string }[] } {
  const order = [...frames].sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
  const kept: FrameMeta[] = [];
  const duplicates: { id: number; of: number; reason: string }[] = [];
  for (const f of order) {
    const fp = fps.get(f.id)!;
    const twin = kept.find(
      (k) => zeroShiftAgreement(fps.get(k.id)!, fp, tau, CONFIG.duplicateRowFraction) >= CONFIG.duplicateRowFraction,
    );
    if (twin) duplicates.push({ id: f.id, of: twin.id, reason: `Same screen as ${twin.name}` });
    else kept.push(f);
  }
  kept.sort((a, b) => a.id - b.id);
  return { kept, duplicates };
}
