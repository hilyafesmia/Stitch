# Stitch

Stitch turns phone scroll screenshots into one tall image. It works out which screenshots belong
together and in what order, then joins them with invisible seams. Everything runs in your browser,
and your screenshots never leave your device.

**Use it:** https://hilyafesmia.github.io/stitch/

Stitch is built to be correct. It produces an exact stitch, or it shows you exactly where it is
unsure before you export:

- **Order comes from the pixels.** Upload order and file names don't matter.
- **No repeated chrome.** The status bar, sticky headers and tab bars are detected and appear once.
- **No silent wrong stitches.** Ambiguous joins (repeated rows, blank overlaps) and gaps are marked
  for review, and export waits until you've looked at them.
- **Invisible seams.** Joins are pixel-exact hard cuts placed in background gaps, never through text.
- **Mixed batches.** Several sequences, duplicates and unrelated images are sorted out.
- **Any height.** PNG export streams rows straight into the compressor, so there is no canvas size limit.

## How it works

The engine (`src/engine/`) is pure TypeScript on typed arrays. It runs in a Web Worker in the
browser and in Node for tests.

1. **Ingest** (`fingerprint.ts`, `group.ts`): per-row fingerprints (hash, 32-bin luminance
   profile, texture), grouping by exact pixel size, duplicate detection.
2. **Fixed bands** (`bands.ts`): static rows at the top and bottom, measured across the group and
   per pair, then refined from the matched shift. The sequence splits where bands change, for
   example when a keyboard opens or a header collapses.
3. **Matching** (`match.ts`): candidate shifts by voting, verified on the whole overlap. A shift
   that fits only because content repeats is marked ambiguous.
4. **Ordering** (`order.ts`): confident overlaps form rigid chains through a spanning tree, with
   transitive checks. Ambiguous overlaps can only join chain ends, and those joins are flagged. Gaps
   come from file times or names.
5. **Seams** (`seam.ts`): confirmation at full resolution, then the cheapest seam row: where both
   frames agree and the row is background.
6. **Export** (`png.ts`): a streaming PNG writer (`CompressionStream('deflate')`) that keeps the
   input's colour profile.

All thresholds live in `src/engine/config.ts`.

## Development

```sh
npm install
npm run dev      # http://localhost:5173/stitch/
npm test         # engine tests and release gates
npm run check    # type check
npm run build
```

Before launch, all tests run on generated screenshots (`tests/generator/`): chat, feeds, articles,
settings lists, tables, dark mode, clock changes, headers collapsing, keyboards, blank overlaps,
missing screenshots, changing elements, JPEG at quality 60–90, shuffled mixed batches and 55-frame
runs. The release gates (`tests/gates.test.ts`) run in CI before every deploy:

- zero silent wrong stitches
- exact order and shift on at least 99% of unflagged joins
- flag rate under 5% on cases without built-in ambiguity
- 30 iPhone-sized frames in under 3 seconds

### Regression cases from real use

If a stitch goes wrong, fix it in the review screen and choose **Save debug bundle**. Then run:

```sh
npm run add-case path/to/stitch-debug-*.zip my-case
```

The case is added to `tests/cases/` and runs with every `npm test`.

## Deploying

Each push to `main` runs the tests and deploys `dist/` to GitHub Pages using GitHub Actions. In the
repository settings, under **Pages → Source**, choose **GitHub Actions** once.

## Scope (v0.1)

Vertical scrolling only, with screenshots from one device at the same size, exported as PNG.
Floating-button masking, curved seams, WebP, JPEG and PDF export, split presets and offline mode are
planned for v0.2 and v0.3.
