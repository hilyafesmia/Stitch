/** Core engine types. The engine is pure TypeScript on typed arrays: no DOM, no browser APIs. */

export interface RGBAImage {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  data: Uint8Array | Uint8ClampedArray;
}

export interface FrameMeta {
  id: number;
  name: string;
  /** MIME type, e.g. image/png. */
  type: string;
  size: number;
  lastModified: number;
  width: number;
  height: number;
}

/** Compact per-row fingerprints of one frame (stage 1). */
export interface Fingerprint {
  width: number;
  height: number;
  /** FNV-1a hash of each row's RGB bytes. */
  exact: Uint32Array;
  /** Mean luminance in `bins` column bins per row: height × bins bytes. */
  profile: Uint8Array;
  /** Luminance variance of each row. */
  texture: Float32Array;
}

export interface Bands {
  /** Rows in the fixed top band (status bar, header). */
  top: number;
  /** Rows in the fixed bottom band (tab bar, home indicator). */
  bottom: number;
}

/** One verified vertical shift between two frames. */
export interface Candidate {
  /** Row r of B shows the same content as row r + dy of A. Positive: A is above B. */
  dy: number;
  /** Share of overlap rows that agree. */
  fit: number;
  /** Share of textured overlap rows that agree. */
  texFit: number;
  /** Number of textured rows that agree. */
  evidence: number;
  /** Overlap height in rows. */
  overlap: number;
  votes: number;
  fits: boolean;
  /** Bands this shift was verified with, when wider than the pair's (translucent bars, overlays). */
  bands?: Bands;
}

export type JoinStatus = 'ok' | 'ambiguous' | 'blank';

export interface PairMatch {
  a: number;
  b: number;
  /** Fitting candidates, best first. */
  candidates: Candidate[];
  status: JoinStatus;
  confidence: number;
  /** Bands used for this pair (group bands widened by what is static in these two frames). */
  bands: Bands;
}

export interface JoinLink {
  kind: 'join';
  dy: number;
  /** First row of the lower frame used in the output (its own row index). */
  seam: number;
  status: JoinStatus;
  confidence: number;
  /** Alternative shifts for "next fit", including the current one. */
  candidates: number[];
  /** True once the user has looked at a flagged join. */
  reviewed: boolean;
  note?: string;
  /** Bands this join was matched with, when wider than the result's. */
  bands?: Bands;
}

export interface GapLink {
  kind: 'gap';
  reviewed: boolean;
  reason: string;
}

export type Link = JoinLink | GapLink;

export interface Result {
  id: string;
  /** Frames from top to bottom. */
  frames: number[];
  /** links[i] connects frames[i] and frames[i + 1]. */
  links: Link[];
  bands: Bands;
  width: number;
  height: number;
}

export interface Plan {
  version: string;
  frames: FrameMeta[];
  results: Result[];
  duplicates: { id: number; of: number; reason: string }[];
  unmatched: { id: number; reason: string }[];
  unsupported: { name: string; reason: string }[];
  /** Matching tolerance used per group key (width×height). */
  tau: Record<string, number>;
}

/** A piece of the output image, in order from top to bottom. `after`: the link this piece follows. */
export type RowRange =
  | { frame: number; y0: number; y1: number; after?: number }
  | { fill: [number, number, number]; rows: number; after?: number };

export type PixelLoader = (id: number) => RGBAImage | Promise<RGBAImage>;
