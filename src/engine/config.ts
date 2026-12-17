/** Every tunable threshold lives here, so real-world fixes are one-line changes. */
export const CONFIG = {
  /** Column bins per row profile. */
  bins: 32,
  /** Luminance variance above which a row counts as textured (has content). */
  textureThreshold: 6,
  /** Minimum overlap between two frames, in rows. */
  minOverlap: 48,
  /** Profile noise threshold (luminance levels) for lossless inputs. */
  tau: 3,
  /** Upper bound for the adaptive threshold on lossy inputs. */
  tauMax: 10,
  /** A shift fits when this share of overlap rows agree... */
  fitMin: 0.95,
  /** ...and this share of textured overlap rows agree. */
  texFitMin: 0.9,
  /** Fewer agreeing textured rows than this is weak evidence... */
  minEvidence: 24,
  /** ...or than this share of frame height, so the bar scales with resolution. */
  minEvidenceFraction: 0.02,
  /** Shifts kept from voting for verification. */
  topCandidates: 5,
  /** Hash buckets longer than this (repeated rows) cast no votes. */
  maxBucket: 64,
  /** A row is static when it matches in this share of frame pairs. */
  bandQuorum: 0.8,
  /** Fixed bands are capped at this share of frame height. */
  bandMaxFraction: 0.25,
  /** Bands measured on a single pair may be larger (a keyboard covers ~40% of the screen). */
  pairBandMaxFraction: 0.45,
  /** Clock and battery changes are tolerated in this top share of the screen. */
  statusZoneFraction: 0.06,
  /** Band heights changing by more than this between joins split the sequence. */
  bandChangePx: 4,
  /** Non-static runs shorter than this share of height don't end a band (ticking clock). */
  bandHoleFraction: 0.025,
  /** Frames matching at zero shift on this share of rows are duplicates. */
  duplicateRowFraction: 0.98,
  /** Frames whose positions differ by less than this are duplicates. */
  duplicateDy: 8,
  /** Tolerance for transitive checks, in px. */
  consistencyPx: 2,
  /** Chains whose timestamps are this close may be joined by a gap. */
  gapMaxMs: 5 * 60 * 1000,
  /** File-number distance that still counts as sequential names. */
  gapMaxNameStep: 3,
  /** Full-resolution row tolerance (mean RGB difference) when either frame is lossy. */
  lossyPixelTol: 10,
  /** Full-resolution check samples every Nth column. */
  confirmStep: 4,
  /** Seam cost: rows near overlap edges get a small penalty. */
  seamEdgeRows: 8,
  /** Seam cost: texture is summed over this many rows either side. */
  seamTextureRadius: 4,
  /** Gap divider height as a share of width. */
  dividerFraction: 0.02,
} as const;

export function minEvidence(height: number): number {
  return Math.max(CONFIG.minEvidence, Math.round(height * CONFIG.minEvidenceFraction));
}

export const VERSION = '0.1.0';
