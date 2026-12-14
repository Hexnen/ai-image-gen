# Generative depth maps: alignment check + registration (2026-11-29)

Trigger: Allen the Alien's portrait parallax looked shifted. His active map came from the generative engine
(GPT Image 2.5 Sunburst, low, 832×1248). The image model re-draws the figure, so the map does not sit on the picture
(head a bit bigger and moved, gaps between arms and torso in other places, hands elsewhere). The browser-engine map of
the same picture (DA3 Mono-Large) lines up.

Owner decisions: generative maps are checked automatically after generation and aligned when off. Update from the
owner the same day: **never reject**. When alignment is not good enough the map is still saved and applied, with a
clear warning carrying the measured misalignment, so the GM can choose another map. No automatic fallback to another map.

## Where it runs

`scripts/depth/run.mjs` → `alignGenerative()` → `scripts/depth/align.mjs` `alignDepth()`, for engine `generative` only
(sync run, "save again" from `_candidates/depth`, and therefore also batch results, which go through `recover`). It
works on the raw generative map BEFORE post-processing, so the guided filter / mask snap then follow the picture.

Reference ("where the picture's figure is"), best first:

1. the figure mask of this run (BiRefNet lite). Not available on the owner's RTX 3070 Ti (needs 17 storage buffers, the
   adapter has 16; plan.mjs skips it), so in practice:
2. the newest local-engine map (browser / ComfyUI) of the same image on disk (`referenceMapPath`, W6-R run names;
   generative maps are never a reference). Decoded through the canvas (8 bit, channel R; enough for the check);
3. a fresh run of the configured browser model, only when it needs no download (cached or loaded) and no model swap;
4. nothing: the picture's own edges (measure only, no warp).

Result in the sidecar (`align`: status, reference, referencePath, before/after metrics, global fit, field stats, ms),
in `res.notes` (`alignOk` / `aligned` / `alignWarn` / `alignUnchecked`, texts with the numbers in the depth window) and,
for `alignWarn`, a permanent `ui.notifications.warn` (seen by every caller: window, API, readiness, batch apply).

## Method

- Figure masks: Otsu threshold of each map (and of the reference map), or the BiRefNet mask (A ≥ 0.5).
- Global: scale x/y + shift from mask moments, then coordinate descent on the SSD of the blurred masks (the identity is
  also tried). Work size: long side 256 px.
- Non-rigid: multi-level demons (3 levels, 60/50/40 iterations, symmetric gradient, max step 0.5 px, update blur 1,
  field blur 2) on two channels: the blurred figure mask (weight 1) and, with a depth reference, the generative values
  quantile-mapped onto the reference's distribution (weight 0.5: belt, hands over the body).
- The full-size map is sampled once through global ∘ field (bilinear, clamped borders): values are moved, never invented.
- The warped version is kept only when its score (IoU − 10 × edge share) beats the original; the field is dropped (global
  only) when it folds on more than 0.5% of the grid.

## Metrics (measured at long side 512, distances reported in px of the full image)

- IoU of the two figure masks.
- Edge distance: symmetric mean (and p95) of the distance between the two silhouettes' boundaries; also as a share of
  the long side (`edge`). p95 is reported only: holes present in one mask only (the gap between Allen's arm and torso)
  keep it high even when the outline matches.
- Without a reference: `edgeHit` = share of the map's silhouette within 3 px (at 512) of a strong picture edge (Sobel
  above the 85th percentile and above 20% of the 99.5th).

## Thresholds and reasons (`ALIGN_LIMITS`)

| limit | value | why |
|---|---|---|
| okIoU / okEdge | 0.97 / 0.5% | lined up already, nothing warped. A correct map vs a figure mask: Atom Eve's browser map 0.990 / 0.11% (1.2 px); GPT maps measured against a cutout in gen-batch.mjs 0.975-0.984. Allen's generative map (0.939 / 1.35%) is clearly below. |
| goodIoU / goodEdge | 0.95 / 0.8% | aligned after the warp. Allen after: 0.985 / 0.69%; synthetic shift 3% / scale 1.08 / bend: ≥ 0.975 / ≤ 0.41%. A map of another figure (Eve's map on Allen's picture) only reaches 0.922 / 2.4% → warning. |
| maxFold | 0.5% | the field tears the map above this; seen at field blur 1 (1.1% folds), never at the chosen 2. |
| edgeHit | 0.5 | edge-only check, gross shifts only: correct maps 0.946 (Allen browser) and 0.641 (Eve browser), Allen generative 0.883 (not caught), 3% shift 0.387, wrong figure 0.374. |
| minSide | 32 px | below this nothing is measured (`unchecked`). |

These are calibrated on two real pictures (Allen, Atom Eve) and synthetic transforms; only Allen has a real generative
map in Data/ai-image-gen. More generative maps are needed to confirm the limits.

## Proof on Allen (dev/depth-align/allen/)

Raw generative map rebuilt from the kept paid picture (`_candidates/depth/...mx2d2xf3.png`) with the same post settings:
identical to the saved map (max difference 7.6e-6, quantisation). Reference: the browser map (DA3) on disk.

| | IoU | edge mean | edge p95 |
|---|---|---|---|
| saved generative map | 0.939 | 20.7 px (1.35%) | 132.8 px |
| global fit only | 0.973 | 14.5 px | |
| aligned (global + field) | 0.985 | 10.6 px (0.69%) | 123.7 px |

Global fit: kx 0.979, ky 0.978, dx −0.7%, dy −0.7% (the generated figure ~2% larger); field: max shift 5.1% of the long
side, no folds; 0.8-0.9 s in Node at 1024×1536. Status `aligned`.

Files (dev only; the owner's data in Data/ai-image-gen is NOT changed):
- `dev/depth-align/allen/overlay_before_after.png`: picture with silhouettes (green reference, red generative) before
  and after, plus the three maps.
- `dev/depth-align/xor.png`: mask disagreement before / after (green = reference only, red = generative only).
- `dev/depth-align/allen/parallax_compare.webm`: the picture displaced by the saved generative map / the aligned map /
  the browser map (simple displacement, not the module's shader).
- `dev/depth-align/allen/aligned_depth.png`: the aligned, post-processed 16-bit map (not applied).
- Applying it for real costs nothing: "save again" from the kept candidate (`api.depth.run({path, recover:
  {candidatePath}})` or the window's recover button) now runs the check and finds the browser map as reference.

Tools: `dev/depth-align/dump.py` (decode the files, read-only), `run.mjs` (align + post + encode), `overlay.py`,
`parallax.py`. Tests: `dev/test-depth-align.mjs` (15, mock provider, no network).

## Not verified

- Not run live in Foundry (browser decode of the reference map, notification, window texts are covered only by stubs).
- The fresh local-model reference (level 3) is tested with a stub only.
- Mask reference (level 1) tested on synthetic data and Eve's mask file only (no BiRefNet run on this GPU).
- Thresholds rest on one real generative map.

## Aligning a map that already exists ("Wyrównaj do obrazu", 2026-11-29)

For generative maps saved before the automatic check (Allen's), or accepted as they were. Free: no paid call, no
download, no model run unless the configured browser model is already cached/loaded (reference level 3).

- Window: the depth window shows a box with "Wyrównaj do obrazu" whenever the current image's ACTIVE map (depth index)
  is generative (sidecar `engine`, else the W6-R file name). The box says whether the map was checked at generation.
- API: `api.depth.realign({path, depthPath?, typeKey?})` → result with `align` (before/after numbers, `summary`) and
  `realign` {of, from, candidatePath, saved}; `api.depth.activeGenerative(path)` tells whether there is one.
- Code: `run.mjs` `realignDepth` / `activeGenerativeMap` / `candidateFor`. Tests: `dev/test-depth-realign.mjs` (9).
- Source: the kept paid picture in `_candidates/depth/` (sidecar `candidate`, else found by the run name) → same path
  as "save again": align the raw map, then the original run's `post` settings. Without the picture: the saved 16-bit
  map (decoded at full precision with parallax-core `decodePng`), warped only (it is post-processed already). A map
  that was already warped at generation uses the saved map as the source (re-warping the raw picture only repeats it).
  Figure mask of the original run (rg16 channel B or the `_mask.png` file) is used as the reference when present.
- Result: warped → NEW run name (`generative-<new run>`; the original's name is excluded even when the listing misses
  it), sidecar = original fields + `align` + `realign: {of, from, at}`, recorded in the index (active on every client).
  Not warped → nothing written, active map stays: `realignSame` (already lines up), `realignNoRef` (no browser/ComfyUI
  map of the picture: make one first), `realignNoGain` (+ the permanent warning, owner rule: warn, never reject).

Allen (Node, real files read-only, uploads redirected to a scratch folder): from the kept picture IoU 0.939 / 20.7 px →
0.985 / 10.6 px (`aligned`, identical to the proof above); from the saved map only: 0.945 / 16.0 px → 0.988 / 7.0 px
(p95 96 → 13 px). ~1.3-2 s in Node at 1024×1536.
Not verified live in Foundry (button, window render, index write, parallax refresh): the lane was taken.

## When a warp is refused (2026-12-14, the "pokój" scene map)

A 3072x3072 top-down room map was stretched 24% vertically, shifted 12% and lost its bottom 22%: reference = a local
Depth Anything run, IoU 0.262 → 0.563 but edge 8.8% → 10.5%, and the score (IoU − 10 × edge) still rose. Now:
`minIoU` 0.5 (no figure in common = nothing is registered, reason `noCommonFigure`), `maxScale` 0.15 / `maxShift` 0.08
(global fit, reason `implausible`; Allen needed 0.022 / 0.007), and the edge distance must not get worse (`worseEdges`).
A refused warp saves the model's map unchanged with the usual warning and the map's own numbers (`after` = null).
The three limits rest on one good case (Allen) and one bad one (pokój).
