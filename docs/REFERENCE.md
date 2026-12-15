# Moinens AI Gen: reference (Foundry VTT v14)

The detailed reference: API for other modules, every map tool step by step, privacy notes, the rename and development.
The overview with screenshots is the [README](../README.md).

Formerly **AI Image Gen** (module id `ai-image-gen`); the id is now `moinens-ai-gen`. See "Rename from ai-image-gen" below.

Generate images for actors, items and macros with OpenAI, Gemini or OpenRouter, in "Now" (sync) or batch mode (up to 24 h, about half price).
Per image type (system + document + subtype) you configure the model, size, quality, prompt template and
reference images. The plan and status live in [PLAN.md](../PLAN.md).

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
- `estimateGeneration({ typeKey, count?, refsCount?, width?, height?, aspectRatio?, provider?, model?, quality?, mode?, description? })`:
  estimated cost (`description`: the text the call will send, priced as text input with the template), model, size, whether a key is set, whether the type needs a reference, and `canBatch` /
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
- `submitImageBatch({ typeKey, apply, items, provider?, model?, quality?, pick?, caller? })` → the batch record. Batch for other
  modules (half price; OpenAI gpt-image-2.5 and Gemini, not gpt-image-2.6). Each item is
  `{ id, description, name?, refs?, editImage?, width?, height?, aspectRatio?, quality?, saveTo: { dir, name }, payload?, secret? }`;
  `pick: true` = the items are versions of one picture: they wait for the GM's pick (batches window) and only the chosen one
  reaches the handler (with `picked: true`); a handler returning `{ park: "changed" }` applied nothing (its target changed
  since sending): the result waits for that pick too. Otherwise nothing is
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

1. Lay the map out on the scene with Foundry's own tools (or let the **sketch agent** below do it): **walls** (plain,
   doors, secret doors, windows; invisible / terrain walls count as low walls, fences, railings; the agent also makes
   **bars** = see-through walls that block movement, and wide **gates** = Foundry doors), **lights** (where lamps,
   torches, fireplaces go) and **placeholders**: any Drawing (rectangle, ellipse, polygon; rotation kept) with a text
   label in ENGLISH (the painter model reads it): "table", "bed", "fireplace", "pond"… Roughly the size and shape the
   thing should have. Drawings without text are your notes and are
   ignored. A Tile flagged `flags.moinens-ai-gen.sketchObject.label` is a placeholder too. Only documents of the viewed
   level count (no levels = every level).
2. The window shows the ONE picture that is sent (the schematic, at the model's size), drawn like an architect's plan in
   neutral greys so no marker colour leaks into the painting (v3; the coloured v2 marks came back as orange plank doors,
   flat blue window strips and flat black line walls): white floor, walls as outlined grey bands (~a fifth of a square
   thick: dark faces, light core), a door or gate as a light hatched slab between two jambs in a cut of the band (a seam
   splits a double door, a gate shows its leaves), a window as three thin lines in such a cut, secret doors as plain wall
   (only the agent's view shows their purple dashes), low walls and fences as a thin double line, dark bars with cross
   ticks, pale beige **ground areas** with a dashed green outline (roads, plazas, gardens, water, rugs), grey objects with a thin blue outline,
   dashed teal outlines of things **overhead** (cranes, balconies, catwalks: drawn over the walls, no fill), yellow light
   dots, a thin magenta grid as a ruler, plain grey padding around. Things standing on each other get a deeper shade per
   level (plaza -> well -> bucket; rug -> table -> cups; deterministic, from containment), so stacked shapes read
   apart; the painter is told the shades are only a reading aid. Every word is laid out so it fits its shape: wrapped
   onto up to four lines first, smaller only when wrapping is not enough, never over another word, a wall or a light
   dot; a room's name stands at the most inside point of its outline (also L-shaped or round rooms), clear of the
   furniture. The description sent with the picture ends with the exact list of doors, gates and windows (grid corners,
   "closed, flush in the wall, the same thickness, no swing arcs, nothing else is an opening"). Write a description, choose the grid ruler / light dots, the number of versions and what
   happens to the shapes afterwards; the price line is shown before anything is sent.
   **Style** (art style, the look only): *Realistic (default)* paints exactly as before (no style text is sent); *Painted*
   (hand-painted battle-map art), *Ink* (pen, hatching and faded washes on parchment, old-school) and *Comic* (bold ink
   outlines, flat cel shading). Saved on the scene at once (`flags.moinens-ai-gen.sketchStyle`, "" = none; `api.sketch.paint(scene,
   {style})` saves a given one there too); a scene without it uses its last painting's. The style text goes into the
   `{description}` field first, in a fixed frame (the layout, view, walls, doors, windows and lights stay; what a thing is made of
   still comes from the plan's words, the named walls and the description, which follow it). The palette button opens **Map
   styles**: rewrite a built-in text (Reset = the default; a text equal to the default is not stored, so a better default
   reaches every world) or add / remove own styles (name + text, at most 12): world setting `sketchStyles` `{texts, own}`.
   Code: `sketch-styles.mjs` (pure), `sketch-styles-app.mjs` (the window); tests `dev/test-sketch-styles.mjs`.
3. **Paint**: the type **Map from sketch** (default model Nano Banana 3, Gemini, size tier automatic: 2K for typical maps;
   settings window, group Upscale: provider, model, size, quality, prompt,
   STYLE references; its prompt explains the legend and what each mark BECOMES: real walls of a material fitting the place,
   real doors / windows / gates of the setting, every fence painted, open sides left open; a strict view from directly
   above for every thing (hearths, wells, stairs, cranes, machines and figures named as the usual offenders); underground
   places in solid rock; no rugs or furniture the plan does not name; every mark and word removed) edits the schematic. **Model** and **Mode** in the window (2026-12-09): any model the module
   lists (default: the type's), **Now** (the picker opens: versions, again) or **Batch** (the provider's Batch API, about
   half price, within 24 h; off with the reason for a model without one, e.g. GPT Image 2.6 or OpenRouter); the price
   shows the chosen mode's rate. A batch painting (`api.sketch.paint(scene, {mode: "batch", provider, model})`, item handler
   `moinens-ai-gen.sketch`) is applied on arrival by whichever GM page receives it (also after a reload) through the same
   steps as Now; more versions wait for a pick in the batches window. A result whose sketch (walls, words, objects, lights)
   or level map changed since it was sent is not applied: it waits for the GM's pick there (applied over the current
   sketch, with a warning); a deleted scene fails for good (the picture stays saved). The chosen picture is cropped back to the scene,
   checked and set as the level's map:
   - **one uniform scale**: the scene rectangle is fitted into the model's size (the type's size reshaped to the scene's
     proportions by the model's rules) at one scale and centred; the result is cropped back with the same numbers, so a
     wall at a scene point is at the same place in the picture. A result with other proportions than asked is fitted and
     the GM is warned ("walls may be off");
   - **drift** (v2): models sometimes shift or slightly rescale the whole drawing; the painting's edges (blurred gradient)
     are correlated with the walls' FOOTPRINTS (in perspective with the projected tops too, lighter) over every shift up
     to 2.5 squares and scales 0.90-1.12 (coarse at ~5 px per square, then half-px / quarter-% steps) and drawn back
     (shift + scale about the centre) only when the fit is confident (best peak above a minimum, a margin over any peak
     more than 0.75 square away, not on the window's edge) and clearly better (gain >= 0.05). When it cannot be
     measured confidently the GM gets a lasting warning ("check the walls"); a used correction is reported in squares;
   - **transparency**: a result with alpha (multi-image edits can return a transparent background) is flattened onto its
     own average colour; above 1% transparent the GM is told;
   - the **walls, doors and lights are never touched** (they are the layout), the grid stays as it was: no separate
     scale check is needed. The scene is recorded as a top-down map (`sceneMode`), the map's depth is made when the Scene
     map type has depth on (free, never a download), and below 100 px per square the GM is pointed at **Upscale**
     (tiles, blending, colour lock: one coherent painting first, sharpness afterwards).
   - **object walls** (on by default, a checkbox in the window): placeholders that block get walls along their outline
     (ellipses and polygons as segments): `solid` (pillar, statue, wagon, large shelf…) = normal walls, blocking
     movement and sight; `low` (table, crates, bed, counter…) = movement-only walls (see over them); `none` (rugs,
     ground areas, things overhead, small items) = nothing. The class is the placeholder's `block` (the agent sets it;
     default from the English label). These walls are flagged `flags.moinens-ai-gen.sketchObjectWall = {of, block}`:
     painting again replaces them (never doubled), restore removes them, the layout reader and the check ignore them.
   - the lights stay as they are; the painter prompt asks for interiors lit only by the yellow dots (warm pools there,
     darker between) and open ground by soft daylight, so the painting agrees with the AmbientLights.
   - the placeholders are **removed** (their data kept in the scene flag), **hidden** or **kept**; **Restore sketch** in the
     same window puts the earlier map and the shapes back. Painting again keeps the ORIGINAL earlier map for the restore
     and reuses the stored shapes.
   - **view** (in the window): **flat** (default, straight from above) or **central perspective**: a camera above a
     centre point (default the scene's middle; `strength` = how far a full wall's top leans outward, share of its
     distance, 0.02-0.3, default 0.1). The perspective comes from the LINES of the schematic: every wall and thing is
     extruded to its height (pinhole projection `p' = C + (p - C) * Hc / (Hc - z)`), its footprint stays where the sketch
     has it, the faces toward the centre are drawn in mid greys (door leaves and window panes in the wall faces), units
     (wall pieces of at most a square, things, mounds) drawn far to near so nothing shows through a wall; the prompt gets a
     CENTRAL PERSPECTIVE note. Heights (squares) come from the kind (walls 2, low walls 0.6, bars 1.2; solid things 1.6,
     low 0.6, none 0.4, rugs 0.05, trees / towers / mechs / statues 3, overhead 1.8) unless the document has its own:
     **Sketch height** in the Wall / Drawing / Tile settings window (`flags.moinens-ai-gen.sketchWall.height` /
     `sketchObject.height`; empty = the default). The view is the scene flag `flags.moinens-ai-gen.sketchView = {mode,
     strength, cx, cy}`; the painting stores `{...view, wallHeight}` in the sketch flag's `state.view` (for map-parallax
     later). No geometry depth map is made from the sketch: the painted map differs from it (drift, painter's own
     additions); the depth engine runs on the painted map as before.
   - **terrain** (both views): a ground area may be raised or sunken: its outline is the foot of its bank, the bank runs
     `slope` squares inward to a level top at `elevation` squares (absolute; negative = a ditch, moat, pit); an area inside
     another rises from the outer one's level. Defaults by word (motte 2.5; mound, hill, plateau 2; hillock, rampart,
     terrace 1; platform 0.5; ditch, moat, trench -1; pit -1.5). A **ramp / bridge** (ramp, bridge, causeway, stairs,
     steps… or its own switch) runs straight from the ground at one end to the ground at the other. Everything inside
     stands on the ground (walls piece by piece, a thing at the ground under its centre, lights on what they stand on).
     Banks are light grey with dark hachures; the level follows the area's word ("motte +2.5"); flat paints show the top's
     edge dashed and an arrow up a climbing ramp, perspective lifts and draws the mound as one unit (sunken areas seen
     through their rim). By hand: **Sketch elevation**, **Sketch bank width** (ground areas) and **Sketch ramp / bridge**
     in the Drawing / Tile settings (`sketchObject.elevation / slope / ramp`). The prompt gets a TERRAIN note.
   Files: `ai-image-gen/sketch/<scene>/` (`-raw` = the model's picture, `-map` = the cropped map; Polish letters
   transliterated, "Mała" -> "mala", the 48-character cut made before the suffix).

Not solved by construction: the model may still leave a faint word or colour mark (the prompt lists the words so it can
drop them) and may draw a wall slightly beside its line where the drift is not uniform (only a whole-picture shift is
corrected). Large maps are painted in one call (one style, one layout) and then upscaled; painting in chunks is not done.

### Layout API (for a tool layer, e.g. an agent that builds the sketch)

`api.sketch` (GM only; `version: 1`; the agent: `api.sketch.agent.open({scene})` / `get()`). The sketch is plain Foundry documents, so a tool layer may also create / edit them
itself; these helpers make the same data. Coordinates are canvas px (the scene's own), or grid squares from the scene
rectangle's top-left corner where `units: "squares"` is given.

- `readLayout(scene?, { levelId? })` → `{ v, rect: {x,y,w,h}, grid: {size, distance, units, type}, walls: [{id, kind:
  "wall"|"door"|"secret"|"window"|"low"|"bars"|"gate", a: [x,y], b: [x,y]}], lights: [{id, x, y, bright, dim, color}]
  (radii in px), objects: [{id, source: "Drawing"|"Tile", label, shape: "rect"|"ellipse"|"polygon", x, y, w, h,
  rotation, points?, layer: "object"|"floor"|"overhead", block: "solid"|"low"|"none", hidden, stored?}], rooms: [{id,
  label, shape, x, y, w, h, points?, open}] }`. Bars and gates are told apart by `flags.moinens-ai-gen.sketchWall`.
- `summary(scene?)` → the same as text, one line per document, in squares (for a model to read back).
- `apply(scene?, { walls: [{a, b, kind}], lights: [{x, y, bright?, dim?, color?}], objects: [{label, shape?, x, y, w, h,
  rotation?} | {label, shape: "polygon", points: [[x,y],…]}] }, { units: "px"|"squares", levelId? })` → new ids per
  document class (`Wall`, `AmbientLight`, `Drawing`). Light radii: squares with `units: "squares"` (default bright 2,
  dim 4), else the scene's distance units.
- `renderSchematic(scene?, { width?, height?, grid?, lights? })` → `{ blob (PNG), frame, layout, square }` (no call). `grid`:
  `"ruler"` (default: what the painter gets, short ticks along the edges), `true` (lines across the plan) or `false`.
- `estimate(scene?, { count?, description? })` → `estimateGeneration` of one painting (price, size, key). No call.
- `paint(scene?, { description, count, grid, lights, placeholders: "remove"|"hide"|"keep" })` → PAID, opens the picker;
  `{ path, raw, cost, drift, transparent, stretched, state }`. `restore(scene?)`, `state(scene?)`, `open({ scene })`.
- `view(scene?)` / `setView(scene?, {mode, strength?, cx?, cy?})` the paint view; `setHeight(doc, height|null)` a
  wall's / placeholder's own height.
- `lib()` → the pure helpers (`sketch-layout.mjs`: `wallKind`, `readLayout`, `specToData`, `wallData`, `lightData`,
  `placeholderData`, `squaresToPx`, …; `sketch-frame.mjs`: `planFrame`, `toImage`, `toScene`, `cropRect`, `measureDrift`;
  `sketch-render.mjs`: `schematicOps`, `paintOps`, `SKETCH_PROMPT`, `COLORS`; `sketch-persp.mjs`: `perspCamera`,
  `wallHeight`, `objectHeight`, `terrainModel`, `elevationOf`, `isRamp`).

Scene flag `flags.moinens-ai-gen.sketch`: `{ painted, raw, previous, levelId, removed: [{documentName, data}], hidden:
[{documentName, id}], drift: {dx, dy, scale, used, measured, gain, margin}, transparent, stretched, pxPerSquare, objectWalls,
view, style: {id, name, text} | null, at }`. Tests: `dev/test-sketch.mjs`, `dev/test-sketch-v2.mjs`, `dev/test-sketch-persp.mjs` (perspective, heights,
terrain, drift v2, file names).

### Sketch agent (builds the sketch from a description)

GM only. **From sketch** → **Agent** opens a chat per scene: the GM describes the place (in Polish or any language), the
agent answers in the GM's language and builds the sketch with tools (one tool call at a time, every change undoable):

- `resize_scene` (first, on a new scene), `add_room` (rect / ellipse / polygon rooms with openings by side or by absolute
  point; `walls: false` = a name only; an opening of kind `gap` over a side = an open-fronted building), `add_walls`
  (polylines, smooth curves, arcs), `add_openings` (doors, secret doors, windows, gaps, gates, bars into existing walls,
  also curved ones and low walls: a gate in a fence), `add_objects` (layer object / overhead, blocking class: the default
  comes from fixed word lists, `BLOCK_WORDS` in sketch-layout.mjs, listed in the tool description, and every result says
  each object's class), `add_areas` (ground areas: roads as paths with a width, plazas, gardens, water), `add_lights`,
  `edit_elements`, `remove_elements`, `read_sketch`, `view_sketch` (the schematic as the agent sees it, words at least
  12 px, in the scene's paint view), `check_sketch`, `auto_fix`, `set_paint_mode` (flat / central perspective, lean,
  centre: the scene flag the window reads), `set_heights` (an element's own height or back to its default),
  `set_terrain` (a ground area's elevation / bank width, a ramp switch, or back to the defaults of its words). All three
  write the same document flags the GM edits by hand; `read_sketch` lists the paint mode, the own heights and the
  terrain. Tools v4, rules v5.
- Rules it follows: every label and room name in ENGLISH (the painter reads them; the check warns otherwise); organic
  layouts (round towers, polygons, curved walls and roads, rotation, varied sizes, no identical copies: the check flags
  three or more identical closed shapes); furniture density per 100 squares by room kind; lighting: interiors only by
  their own light sources, open ground by daylight; an ambiguous wish gets one interpretation, named in the answer.
- `check_sketch` (free, deterministic): rooms (closed areas, size, doors, reachability, entrance), free wall ends, doors
  not in a wall or too wide (a gate is never "too wide"; a gate in a fence is set in a wall), objects across walls, poking
  into a wall line, in doorways or overlapping (ground areas and things overhead never count; a thing standing on another
  is stacking, not overlap), lights on walls, pockets (only those holding something), non-English labels, identical
  copies; a *hint* (no warning) when the sketch fills under 30 % of a big scene. A light on a table, a tree over a
  sidewalk or a path ending short of a road are never flagged (owner's ruling: a check must not curb the model). Every
  tool result ends with the totals and the text of the first problems (those about the new elements, then up to 3 more).
- Gaps (open passages) are wall documents that block nothing (`flags.moinens-ai-gen.sketchWall.kind = "gap"`): the room
  behind an open front or an archway still counts as closed; the painter's schematic shows open floor there, the agent's
  view a dotted grey line. Round rooms and arcs use half-square chords; a door on a curve spans whole chords and counts
  (and is listed for the painter) as one door. The scale is the scene grid's (the sketch block's header line).
- The GM's canvas draws ground areas and things overhead with the schematic's dashed outline (`sketch-canvas.mjs`, a
  `refreshDrawing` hook). A saved "Map from sketch" prompt template equal to an earlier default is replaced by the current
  default at start (`LEGACY_SKETCH_PROMPTS`); a GM's own template is kept.
- `auto_fix` (free, deterministic): straightens near-axis walls, welds ends closer than 0.25 squares, seats loose doors
  into the nearest wall, gives a doorless room a door and the building an entrance (`entrance: false` keeps a vault
  sealed). Every step is checked and reverted when it makes the check worse (errors, then unreachable rooms, then
  warnings).
- After a painting with "Remove (restorable)" the placeholders and room names it put away (kept in the scene's sketch flag)
  are still in the agent's sketch block, with stable ids (`stored.mjs`): the next painting uses them, so the agent sees and
  edits them too. An edit brings one back as a live placeholder with the same id (shown over the painted map until the next
  painting), a removal drops it from the flag; Undo puts either back. Words of the schematic keep clear of the labelled
  shapes inside their own shape (a scene-wide lawn's word lands on open ground, not in a room; a gantry crane's word off the
  mech under it), and an avoid shape holding a word's whole shape (the lawn under a room) no longer pushes room names onto
  the furniture (`sketch-labels.mjs`). Tests: `dev/test-sketch-realrun.mjs`.
- Cost: each message shows its price and, after more than one, the average; the estimate before sending uses ~900
  output tokens per request and ~5 requests per message (measured on real conversations), replaced by the scene's own
  averages once it has some. The model and effort are its own settings; the caps and spending limits are the
  character builder's. Tests: `dev/test-sketch-agent.mjs`, `dev/test-sketch-v2.mjs`, `dev/test-sketch-fixes.mjs` (a scripted fake model, never a
  paid call).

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
- **API keys are GM-only** (`scripts/key-store.mjs`): one file in a private, randomly named folder of the world
  (`worlds/<world>/moinens-ai-gen-keys-<random>/`), so a GM does not type them again in every browser; never written to
  the log, never sent to players. They are base64, not encrypted: anyone with file access to the server, the world
  folder or a world backup can read them. Older copies in a browser's client settings are copied into that store once
  and never deleted. They are entered in the settings window, **Start** tab (GM only, masked inputs).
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
