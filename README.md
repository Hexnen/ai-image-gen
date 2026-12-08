# Moinens AI Gen (Foundry VTT v14)

Formerly **AI Image Gen** (module id `ai-image-gen`); the id is now `moinens-ai-gen`. See "Rename from ai-image-gen" below.

Generate images for actors, items and macros with OpenAI, Gemini or OpenRouter, in "Now" (sync) or batch mode (up to 24 h, about half price).
Per image type (system + document + subtype) you configure the model, size, quality, prompt template and
reference images. The plan and status live in [PLAN.md](PLAN.md).

## API for other modules

`game.modules.get("moinens-ai-gen").api` (GM only for anything that spends money; `apiVersion: 1`). Modules that start
earlier than this one can wait for the `aiImageGen.ready` hook (it passes the API; the hook names `aiImageGen.*` were kept
on purpose). `api.build` (AI builder) is attached later, after that hook: wait for `moinensAiGen.harnessReady` (passes
`api.build`) or `moinensAiGen.packReady`. A module with its own system pack registers it from the
`moinensAiGen.registerPacks` hook (GM only, fired once right before the bundled pack loads; it passes
`{ registerSystemPack, contractVersion }`); a pack registered later only fills a system that has no bundled pack.
Modules that should also work with the old id look it up as
`game.modules.get("moinens-ai-gen") ?? game.modules.get("ai-image-gen")` (take the one that is active and has an `api`).

- `registerImageType({ key, label, group, owner, requiresRef?, defaults? })`: adds an image type of your own
  (key `<your-module-id>.<name>`; it must not look like a document type). It appears in the config window under its own
  group with the usual provider, model, size, quality, prompt and reference settings. `defaults` is the starting
  configuration: `promptTemplate`, `width`, `height`, `refs`, `quality`, `provider`, `model` and
  `output: { maxEdge, format, quality }`. Registrations live in memory: register again at every start.
  `unregisterImageType(key)` removes it, `listImageTypes()` lists everything.
- `estimateGeneration({ typeKey, count?, refsCount?, width?, height?, aspectRatio?, provider?, model?, quality?, mode? })`:
  estimated cost, model, size, whether a key is set, whether the type needs a reference, and `canBatch` /
  `noBatchReason` for that model. `mode: "batch"` estimates at batch rates. No network call.
- `generateImage({ typeKey, description?, name?, refs?, editImage?, width?, height?, aspectRatio?, provider?, model?, quality?, count?, pick?, saveTo?, output?, caller?, signal?, title? })`
  → `{ paths, path, cost, candidates, failed, prompt, picked }`. It uses the same core as "Now" mode (budget
  reservation and limits, the call log with a `caller` column, optimization on save, `optimized: true` uploads) and
  never touches a document. `refs` are extra reference images for this call (Blobs or Data paths) on top of the type's own.
  `saveTo: { dir, name }` chooses the folder inside Data and the file name stem; `output: { maxEdge, quality, format }`
  overrides the saved-file settings. With `pick: true` the picker window opens and the promise resolves with the chosen
  version (rejects with `Error("cancelled")` if the window is closed without choosing).
  Lossless saves for modules that post-process the picture (Talking Heads expressions): `saveTo.exactName: true` names the
  file exactly `<name>.<ext>` (no time/random suffix; letters, digits, `. _ -`; an existing file of that name is an error,
  since Foundry would overwrite it; only with `count` 1 and no `pick`), and `output.passthrough: true` saves the
  provider's bytes untouched (OpenAI returns PNG: no resize, no WebP re-encode; still uploaded `optimized: true`).
  `provider` / `model` / `quality` override the type's own for this call. `editImage` (Blob or Data path) is the picture
  to edit: sent first and at full size (`refs` are shrunk to save tokens).
- `submitImageBatch({ typeKey, apply, items, provider?, model?, quality?, caller? })` → the batch record. Batch for other
  modules (half price; OpenAI gpt-image-2.5 and Gemini, not gpt-image-2.6). Each item is
  `{ id, description, name?, refs?, editImage?, width?, height?, quality?, saveTo: { dir, name }, payload? }`; nothing is
  applied to a document: each result is saved losslessly under `saveTo` (exact name, provider bytes) and handed to the
  handler registered with `registerBatchApply(apply, fn)` as `{ path, payload, cost, item, batch }`. Register the
  handler at every start (`aiImageGen.ready`). A handler that throws (or is missing because its module is off) keeps the
  saved file and the item is retried at the next checks, then listed as "retry available"; an error with
  `permanent: true` is not retried. `payload` is kept in the batch record (a world setting): small JSON, no secrets.
  Results are collected by the batch poller (every 5 min; `api.batch.checkBatches({ force: true })` checks at once).

## AI Tile (change a part of the map)

GM only. Left toolbar → **Moinens AI Gen** → **AI Tile** (square icon).

1. Drag a rectangle on the map (right-drag pans, the wheel zooms). Drag a corner or the whole rectangle to adjust,
   Esc cancels, Enter or **Next** opens the window.
2. The window shows the ONE picture that is sent: the map around the rectangle (by default twice as wide and twice as
   high around the same centre, **Surroundings** 1.5× / 2× / 3×; cut at the canvas edge, so there the rectangle is not
   in the middle), fitted to a size the model returns, with a red frame drawn just outside the rectangle. No mask and
   no second picture are sent. Write what should change, pick the number of versions, Now or Batch, the soft edge (px,
   fades the tile's border inwards). The picture shows ONLY the map: the scene background, the map layers of
   moinen-maps (painted water, roads, ruins) and the tiles in the area (hidden ones too, at their own opacity; not the
   overhead ones). Tokens, weather, fire and smoke, VFX, zone marks, pins, drawings, light glows, grid, walls and the
   interface are never in it, so the model cannot copy them into the tile. The window shows the sent size, the
   estimated input tokens (OpenAI) and the estimated cost.
3. The model is asked to edit only inside the red frame, keep everything else and the framing, and remove the frame.
   From the whole returned picture exactly the rectangle is cut out (its position in the picture is known), scaled to
   the tile and given the soft edge. **Now**: the versions appear in a window and the selected one is previewed on the
   map in place of the rectangle; **Accept and paste** saves it to `ai-image-gen/tiles/<scene>/` and creates a Tile
   exactly over the rectangle (rotation 0, elevation 0, above the other tiles of that elevation, below tokens).
   The new tile is HIDDEN from the players: only the GM sees it (half transparent) and it fades in over ~5 s. The window
   then says so and offers **Show to players** (or later: Tiles layer, the tile's HUD, the eye toggle); on reveal it
   fades in on every player's screen. The fade time is the world setting *AI Tile: fade-in (seconds)* (0 = at once);
   only the picture on screen fades, the tile document is never changed by it.
   **Again** asks for more versions with the same picture, **Discard** drops them (nothing saved). **Batch** sends the
   same single picture; the tile is pasted on the same scene when the result arrives (several versions: the usual
   "ready to pick" notification opens the versions window).

Objects across the red frame: the prompt tells the model the frame is a hard border (change only the part inside,
leave everything outside as it is, debris and pixel-art style included). Models still sometimes repaint such an object
as a whole, also outside the frame. With **Expand tile to cover changes outside the outline** (on by default, Now
only) the returned picture is compared with the sent one outside the frame (downscaled, the frame itself and the
model's slight overall noise ignored); changes that continue from the rectangle make the tile larger (still a
rectangle, at most the sent area and the scene), with the soft edge on the new border, so no seam is left. Unrelated
changes far from the frame are ignored. The versions window marks such a version "Expanded: W×H px" and previews it at
its real size. Batch results are not expanded (the sent picture is not kept until the result arrives). The size limit of the type
caps the sent picture: with the default 2048 px and 2× surroundings, a rectangle wider than about 1000 scene px is sent
slightly below its native resolution (raise the limit in the type for more pixels, at a higher cost).

Model, quality, size limit (the longer side of the request), the prompt template (fields `{description}`, `{grid}`,
`{distance}`, `{units}`, `{scene}`, `{pos}`) and output are set in the settings window under the type **AI Tile**. A
saved template equal to an earlier default (two pictures, or the first single-picture text) is replaced by the new default on load; edited templates
are kept. Lighting, fog, weather and overhead tiles never go into the picture. Only rectangles for now. The
single-picture method was checked by the owner with gpt-image-2.6-flare (medium): framing and scale kept, edit only
inside the frame, frame removed; Gemini / OpenRouter and Batch have not been checked with real calls.

## Map from a sketch (paint a map over walls you drew)

GM only. Scenes tab → **From sketch** (works on the viewed scene, top-down maps only).

1. Lay the map out on the scene with Foundry's own tools: **walls** (plain, doors, secret doors, windows; invisible /
   terrain walls count as low walls, fences, railings), **lights** (where lamps, torches, fireplaces go) and
   **placeholders**: any Drawing (rectangle, ellipse, polygon; rotation kept) with a text label: "stół", "łóżko",
   "kominek", "woda"… Roughly the size and shape the thing should have. Drawings without text are your notes and are
   ignored. A Tile flagged `flags.moinens-ai-gen.sketchObject.label` is a placeholder too. Only documents of the viewed
   level count (no levels = every level).
2. The window shows the ONE picture that is sent (the schematic, at the model's size): white floor, thick black walls
   (~7% of a square), orange door bars, light-blue window bars, purple dashes over secret doors (painted as plain wall),
   thin grey low walls, blue outlined shapes with their word, yellow light dots, a thin magenta grid as a ruler, plain
   grey padding around. Write a description, choose the grid ruler / light dots, the number of versions and what
   happens to the shapes afterwards; the price line is shown before anything is sent.
3. **Paint**: the type **Map from sketch** (settings window, group Upscale: provider, model, size, quality, prompt,
   STYLE references; its prompt explains the legend and asks for a strict 90° top-down painting with every mark and word
   removed) edits the schematic. The picker opens (versions, again). The chosen picture is cropped back to the scene,
   checked and set as the level's map:
   - **one uniform scale**: the scene rectangle is fitted into the model's size (the type's size reshaped to the scene's
     proportions by the model's rules) at one scale and centred; the result is cropped back with the same numbers, so a
     wall at a scene point is at the same place in the picture. A result with other proportions than asked is fitted and
     the GM is warned ("walls may be off");
   - **drift**: models sometimes shift the whole drawing by a few px; the painting is compared with the walls (the
     upscale's frame-shift search, normalised grey levels) and moved back when the fit is clearly better;
   - **transparency**: a result with alpha (multi-image edits can return a transparent background) is flattened onto its
     own average colour; above 1% transparent the GM is told;
   - the **walls, doors and lights are never touched** (they are the layout), the grid stays as it was: no separate
     scale check is needed. The scene is recorded as a top-down map (`sceneMode`), the map's depth is made when the Scene
     map type has depth on (free, never a download), and below 100 px per square the GM is pointed at **Upscale**
     (tiles, blending, colour lock: one coherent painting first, sharpness afterwards).
   - the placeholders are **removed** (their data kept in the scene flag), **hidden** or **kept**; **Restore sketch** in the
     same window puts the earlier map and the shapes back. Painting again keeps the ORIGINAL earlier map for the restore
     and reuses the stored shapes.
   Files: `ai-image-gen/sketch/<scene>/` (`-raw` = the model's picture, `-map` = the cropped map).

Not solved by construction: the model may still leave a faint word or colour mark (the prompt lists the words so it can
drop them) and may draw a wall slightly beside its line where the drift is not uniform (only a whole-picture shift is
corrected). Large maps are painted in one call (one style, one layout) and then upscaled; painting in chunks is not done.

### Layout API (for a tool layer, e.g. an agent that builds the sketch)

`api.sketch` (GM only; `version: 1`). The sketch is plain Foundry documents, so a tool layer may also create / edit them
itself; these helpers make the same data. Coordinates are canvas px (the scene's own), or grid squares from the scene
rectangle's top-left corner where `units: "squares"` is given.

- `readLayout(scene?, { levelId? })` → `{ v, rect: {x,y,w,h}, grid: {size, distance, units, type}, walls: [{id, kind:
  "wall"|"door"|"secret"|"window"|"low", a: [x,y], b: [x,y]}], lights: [{id, x, y, bright, dim, color}] (radii in px),
  objects: [{id, source: "Drawing"|"Tile", label, shape: "rect"|"ellipse"|"polygon", x, y, w, h, rotation, points?, hidden, stored?}] }`.
- `summary(scene?)` → the same as text, one line per document, in squares (for a model to read back).
- `apply(scene?, { walls: [{a, b, kind}], lights: [{x, y, bright?, dim?, color?}], objects: [{label, shape?, x, y, w, h,
  rotation?} | {label, shape: "polygon", points: [[x,y],…]}] }, { units: "px"|"squares", levelId? })` → new ids per
  document class (`Wall`, `AmbientLight`, `Drawing`). Light radii: squares with `units: "squares"` (default bright 2,
  dim 4), else the scene's distance units.
- `renderSchematic(scene?, { width?, height?, grid?, lights? })` → `{ blob (PNG), frame, layout, square }` (no call).
- `estimate(scene?, { count? })` → `estimateGeneration` of one painting (price, size, key). No call.
- `paint(scene?, { description, count, grid, lights, placeholders: "remove"|"hide"|"keep" })` → PAID, opens the picker;
  `{ path, raw, cost, drift, transparent, stretched, state }`. `restore(scene?)`, `state(scene?)`, `open({ scene })`.
- `lib()` → the pure helpers (`sketch-layout.mjs`: `wallKind`, `readLayout`, `specToData`, `wallData`, `lightData`,
  `placeholderData`, `squaresToPx`, …; `sketch-frame.mjs`: `planFrame`, `toImage`, `toScene`, `cropRect`, `measureDrift`;
  `sketch-render.mjs`: `schematicOps`, `paintOps`, `SKETCH_PROMPT`, `COLORS`).

Scene flag `flags.moinens-ai-gen.sketch`: `{ painted, raw, previous, levelId, removed: [{documentName, data}], hidden:
[{documentName, id}], drift, transparent, stretched, pxPerSquare, at }`. Tests: `dev/test-sketch.mjs`.

## Privacy & limits

These are properties of Foundry itself, not something the module can work around:

- **Files under `Data/` are public to anyone who knows the URL.** Foundry serves the user Data folder
  without a login. That includes `ai-image-gen/_log/*.json` (the data folder keeps its old name after the rename: document names,
  models and costs; prompts and descriptions are not in these files, only in the browser of the GM who made the call), `_refs/` (reference images), `_candidates/` (batch results waiting for a pick) and `_tests/`.
  Nobody can list them, but a guessed or leaked address works. Do not put anything in a prompt or reference
  that must stay secret from people who can reach your server.
- **World settings are readable by every player.** `game.settings.get` returns them to all clients. The
  module keeps image-type configuration (prompt templates, reference paths), the usage counters, the limits
  and the batch records (including prompt-related metadata and error texts) in world settings. Only GMs
  can change them through the module, but players can read them. Error texts are masked for keys and tokens.
- **API keys are per-client** (client settings): stored in the browser that typed them, never synced, never
  written to the log, never sent to players. Anyone with access to that browser profile can read them.
  They are entered in Configure Settings -> Moinens AI Gen -> **API keys (this browser)** (GM only, masked inputs);
  they are not plain fields of the settings window, because Foundry v14 shows client settings to players too.
- **Foundry has no API to delete files.** Unused batch candidates, replaced references and test examples stay
  on disk until you delete them in the file browser or on the server.
- **Budget limits are best-effort.** A limit of `0` means *no limit*. The daily/monthly counters add the
  real cost after a result arrives; batches that are still running are only estimated.
- **Provider side:** OpenAI batch input and result files are deleted after a finished batch (best effort).
  Gemini result files expire on their own. Check the provider's own retention policy for prompts and
  reference images you send.

## Transparent background
OpenAI `gpt-image-2.6-flare` / `-sunburst` and `gpt-image-2.5-flare` / `-sunburst` get a "Transparent background"
switch (for 2.6 not yet checked against the live API) in the type's settings and a one-off checkbox in the generate dialog. The request carries `background: "transparent"`
with PNG output; the saved file is WebP or PNG (JPEG has no alpha, so it is switched to WebP). Gemini and OpenRouter models have
no switch because no native alpha is documented.

## Pipeline on an existing portrait
The portrait menu of an actor (GM, a portrait image type) has **"Run the pipeline on the current portrait"**: the
character pipeline (cut, depth, background, token, Talking Heads bust; the type's Potok switches) on the picture the
actor already has, without generating a new one. A composite is never cut again (its stored figure is used), an existing
cutout or depth map of the picture is reused, a picture on a key colour is cut by chroma, a plain one by ToonOut (free).
Paid steps (e.g. an OpenAI cut or a generative depth map) are shown with their price first and run only when approved.
Greyed out when the actor has no portrait. API: `api.pipeline.current(actor, {approved, ask})` and
`api.pipeline.currentPlan(actor)` (what it would do, nothing runs). Details: `dev/ux-character-flow.md` §14.

## Cutout model (ToonOut) on a server
The "Wytnij tło" / cutout tab and the pipeline's ToonOut fallback run ToonOut in the browser (WebGPU). The model files are
**not** in this repo and are **not** downloaded automatically: every Foundry server that should cut needs them once in
its user data folder. Without them the key-colour cut still works; only the ToonOut fallback and the manual ToonOut cut
are unavailable (the cutout window says the ToonOut model is not on this server).

Files needed, about 455 MB in all, in `<Foundry user data>/Data/ai-image-gen/_models/toonout/`:
- `toonout.segments.json`
- `toonout.weights.bin`
- `toonout.s00.onnx` … `toonout.s150.onnx` (151 small files)

`toonout.onnx` (the uncut export, ~470 MB) is **not** used by the browser; do not copy it.

**Copy from a machine that has them** (the usual way). Copy the whole folder above to the same path on the other server,
for example over SFTP/scp, or with Foundry's own file browser (upload into `ai-image-gen/_models/toonout`; behind
Cloudflare's free plan a single upload is limited to 100 MB, so `toonout.weights.bin` must go over SFTP/scp or the
host's file manager). Then reload the clients. Check: open a portrait's cutout window; the ToonOut option no longer says
the model is missing.

**Checked copy with the node tool** (2026-12-01, moinen-assets): `assets.json` in this module lists every ToonOut file with
its size and sha256 (the weights also per ≤ 95 MB chunk). On a machine with the Foundry data folder:
- `node dev-shared/moinen-assets/assets.mjs verify modules/moinens-ai-gen [--data <Data>]` checks the copy on disk;
- `node dev-shared/moinen-assets/assets.mjs install modules/moinens-ai-gen --from <export folder> [--data <Data>]` copies
  an export into place (each file checked, written as `.part`, then renamed; correct files are skipped).
After a new export run `node dev-shared/moinen-assets/assets.mjs manifest modules/moinens-ai-gen --id toonout --from
<Data>/ai-image-gen/_models/toonout --exclude toonout.onnx` and bump the asset's `version`.

**How the browser loads it** (moinen-assets loader, only in the GM's browser): page memory (2 minutes after a run) → this
browser's persistent Cache Storage `moinen-assets` (per ≤ 95 MB chunk, keyed by sha256, checked on every read) → the
source in `assets.json` (today the folder above on the Foundry server). So a cutout downloads the 455 MB once per browser,
not on every run. Two tabs never download it together and never run a heavy model together. When the model moves to a
Hugging Face repo, only the asset's `source` in `assets.json` changes (`{"type": "url", "url":
"https://huggingface.co/<repo>/resolve/{revision}/{name}", "revision": "<commit>"}`); the GM is then asked before the
one-time download. The "Zasoby (modele)" button in the settings hub shows what this browser holds.

**Build them from scratch** (only if no machine has them; Python with torch, onnx and onnxruntime; nothing is
downloaded by the scripts themselves):
1. Get the weights `birefnet_finetuned_toonout.pth` from Hugging Face `joelseytre/toonout` (MIT; trained on a CC-BY 4.0
   dataset) and the model code `birefnet.py`, `BiRefNet_config.py` from `ZhengPeng7/BiRefNet` (MIT).
2. Put them in `%USERPROFILE%/.cache/birefnet-test/` as `toonout/birefnet_finetuned_toonout.pth` and `code/birefnet.py`,
   `code/BiRefNet_config.py` (or pass another folder with `--models`).
3. `python -I tools/export-toonout-onnx.py toonout.onnx --fp16`
4. `python -I tools/split-onnx.py toonout.onnx <Data>/ai-image-gen/_models/toonout --budget 512`
   (512 MB per segment = 151 segments, about 2 GB GPU peak; do not use the uncut model in the browser, it needs ~6 GB of
   GPU memory and makes Foundry reload).

## Models
OpenAI is limited to `gpt-image-2.6-flare` (default), `gpt-image-2.6-sunburst`, `gpt-image-2.5-flare` and `-sunburst`; older
GPT Image models (1, 1-mini, 1.5, 2) are no longer offered, also on OpenRouter (where `openai/gpt-image-2.6-*` are listed too).
The default only applies to types with no saved settings: a type you saved keeps the model you chose. GPT Image 2.6 has **no
Batch API** (OpenAI model pages), so Batch is off for it; 2.5 keeps Batch at half price and is about 4× cheaper at low/medium.
A type saved with an old model keeps all its other settings: it runs on the default Flare (size and quality are fitted) and the
editor says so until you save the type again. Old entries in the call log keep their model names.

## Enhance a description with Claude (wand)
The magic-wand button next to the description (the "Generate image" dialog and the test drawer's sample description)
sends what you typed to Anthropic's Messages API and replaces the text with a richer appearance description in the same
language (e.g. "młody superbohater" becomes a paragraph about build, costume, pose, light and background). The arrow
button (or Ctrl+Z) restores the text from before; Ctrl+Enter in the field runs the wand. It needs its own **Anthropic API
key** (client setting, like the other keys). The model (`claude-sonnet-5-5` by default) and the reasoning effort
(`medium` by default) are world settings. The call goes straight from the GM's browser (`anthropic-dangerous-direct-browser-access`);
it is not written to the call log and does not count towards the image budget limits. The system prompt lives in
`scripts/enhance/anthropic.mjs`; tests with a mocked fetch: `node dev/test-enhance.mjs`. Open choices: `dev/enhance-notes.md`.

## Rename from ai-image-gen
The module id changed from `ai-image-gen` to `moinens-ai-gen` (title "Moinens AI Gen"). Foundry requires the module
folder to carry the id, so the folder is `Data/modules/moinens-ai-gen`.

- **Settings are copied once, old values are never deleted.** On its first start without the old module, each GM browser
  copies its own API keys (OpenAI, Gemini, OpenRouter, Anthropic) from `localStorage` to `localStorage` (they never leave
  that browser), plus the generate-dialog preferences and the test-drawer samples. The first GM in a world copies the
  world settings: limits, optimization switch, Claude model/effort, usage counters, image-type configuration, schema and
  every batch slot. A value is copied only while the new setting has never been stored in the new namespace, so a later
  re-run never overwrites newer values and never brings back a batch that was already collected and removed.
  Code: `scripts/migrate-id.mjs`, tests: `node dev/test-migrate-id.mjs`.
- **Going back to the old module is not a clean undo.** Re-enabling `ai-image-gen` brings back its old *settings*, but it
  does not know what Moinens AI Gen did in the meantime. Batches that were still running at the copy are still "pending"
  there: the old module would collect them a second time (the document image replaced again, duplicate files, usage and
  log counted twice) as soon as it starts; nothing guards against that. Switch back only if no batch was running when
  Moinens AI Gen first started (its batch window lists the copied ones), or check those documents' images afterwards.
- **Server started before the rename:** if the running Foundry server still knows the package as `ai-image-gen`, the
  module stays idle and tells the GM to restart Foundry (it does not ask to disable "the old module", which would be itself).
- **Images stay where they are.** The data folder is still `Data/ai-image-gen/` (`DATA_ROOT` in `scripts/constants.mjs`),
  so existing actor/item images, the call log, references, test samples and batch candidates keep working.
- **Hooks keep their names** (`aiImageGen.ready`, `aiImageGen.batchUpdate`, `aiImageGen.logUpdate`).
- **Both enabled at once:** if the old `ai-image-gen` is still active, Moinens AI Gen stays idle (no API, no batch poller,
  no buttons, no copy) and shows one GM warning, so a batch is never collected twice.

## Development

Node tests (mocks only: no Foundry, no network, no paid calls), from the module folder:
`node dev/run-tests.mjs` runs every `dev/test-*.mjs` in its own node process and prints ok/FAIL per file plus a summary;
the exit code is 1 when any file fails. `node dev/run-tests.mjs depth` runs only the files whose name contains `depth`.
A single file still runs on its own, e.g. `node dev/test-ui-kit.mjs`.
